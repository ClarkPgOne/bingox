import { serverSnapshot } from './lifecycle.js'
import { transitionRootError, transitionSource } from './transition.js'
import { createRoot, For, scopeContext, untrack } from './index.js'
import { boundaryAttribute, boundaryEnd, checkBoundaryId } from './boundary.js'
import { listStart, listEnd, rowStart, rowEnd, rowKey } from './row-key.js'
import { reportRenderError, type RenderErrorHandler } from './error-context.js'
export { signal, computed } from './index.js'
export type { RenderErrorContext, RenderErrorHandler } from './error-context.js'

export interface RenderOptions {
  /** Write public row keys into HTML comments for matching during hydration. */
  keyed?: boolean
  /** Observe rendering and cleanup failures without changing the thrown error. */
  onError?: RenderErrorHandler
}

export type StreamPipeEvent =
  | { type: 'write'; index: number; length: number }
  | { type: 'close' }
  | { type: 'abort'; error: unknown }

/** Options for piping ordered server chunks through a WHATWG WritableStream. */
export interface StreamPipeOptions {
  /** Abort the producer and destination when the request is cancelled. */
  signal?: AbortSignal
  /** Close the destination after the final chunk. Defaults to true. */
  close?: boolean
  /** Observe pipe progress without changing backpressure or error behavior. */
  onEvent?: (event: StreamPipeEvent) => void
}

let keyed = false

type Attributes = Record<string, unknown>
type Source = { readonly value: unknown }
type Rows<T, Item = () => T, Index = () => number> = {
  each: readonly T[]
  by: (item: T) => PropertyKey
  children: (item: Item, index: Index) => unknown
}

// Only compiler helpers can produce markup. Objects supplied by a view cannot opt out of escaping.
type Selection = { value: string; matched: boolean } | Set<string>
// An option is compiled before its select. Defer only the selected attribute,
// carrying it through fragments and lists without replaying user expressions.
type Snapshot = string | ((selection?: Selection) => string)
type Body = Snapshot | PendingBody
type Request = {
  keyed: boolean
  signal?: AbortSignal
  onError?: RenderErrorHandler
  reported?: boolean
  cleanupFailed?: boolean
}

// Delay only the affected subtree. The synchronous renderer never starts a loader.
class PendingBody {
  constructor(readonly resolve: (request: Request) => Promise<Snapshot>) {}
}
function output(body: Body, selection?: Selection) {
  if (body instanceof PendingBody)
    throw new TypeError(
      'BingoX: renderToString is synchronous. Use renderToStringAsync or renderToStream',
    )
  return typeof body === 'string' ? body : body(selection)
}

function join(parts: Body[]): Body {
  if (parts.some((part) => part instanceof PendingBody))
    return new PendingBody(async (request) => {
      const result: Snapshot[] = []
      for (const part of parts) {
        request.signal?.throwIfAborted()
        result.push(part instanceof PendingBody ? await part.resolve(request) : part)
      }
      return concatenate(result)
    })
  return concatenate(parts as Snapshot[])
}

function concatenate(parts: Snapshot[]): Snapshot {
  if (parts.every((part) => typeof part === 'string')) return parts.join('')
  return (selection) => {
    let result = ''
    for (const part of parts) result += output(part, selection)
    return result
  }
}

const markup = new WeakMap<object, Body>()
// Attribute markup to the JSX node that created it. A fragment containing
// one element still has no element of its own for an enter or leave hook.
class ElementMarkup {}
function html(value: Body, token = {}) {
  markup.set(token, value)
  return token
}

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
function escape(value: string) {
  return value.replace(/[&<>"']/g, (ch) => entities[ch])
}

function scalar(value: unknown) {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    typeof value === 'boolean'
  )
    return String(value)
  // Report an accidental async view as a rendering error, even if its work rejects later.
  if (value instanceof Promise) value.catch(() => {})
  throw new TypeError('BingoX: server rendering requires synchronous, primitive values or JSX')
}

function render(child: unknown): Body {
  if (child == null || typeof child === 'boolean') return ''
  if (typeof child === 'function') return render(child())
  if (Array.isArray(child)) {
    let result = ''
    let deferred: Body[] | undefined
    for (const item of child) {
      const part = render(item)
      if (typeof part === 'string') result += part
      else {
        deferred ??= []
        deferred.push(result, part)
        result = ''
      }
    }
    return deferred ? join([...deferred, result]) : result
  }
  if (child instanceof DeferredSection) {
    return new PendingBody(async (request) => {
      const view = await child.resolve(request.signal)
      return renderSection(view, request)
    })
  }
  if (typeof child === 'object' && markup.has(child)) return markup.get(child)!
  return escape(scalar(child))
}

// Never keep request-local settings or a reactive owner installed across an await.
function snapshot(view: View, includeKeys: boolean) {
  const previous = keyed
  keyed = includeKeys
  try {
    return serverSnapshot(() => render(view()))
  } finally {
    keyed = previous
  }
}

/** Render one synchronous snapshot. Dispose computations and cleanup handlers even on failure. */
export function renderToString(view: () => unknown, options?: RenderOptions): string {
  // Leave setup before disposing. Otherwise a cleanup can register another
  // task on the closing root and throw outside the render error guard.
  const task = createRoot((release) => {
    try {
      return { release, html: output(snapshot(view, options?.keyed === true)) }
    } catch (error) {
      return { release, error }
    }
  }, true)
  try {
    if ('error' in task) {
      reportRenderError(options?.onError, { phase: 'server', kind: 'render', error: task.error })
      throw task.error
    }
    return task.html
  } finally {
    try {
      task.release()
    } catch (error) {
      if (!('error' in task)) {
        reportRenderError(options?.onError, { phase: 'server', kind: 'cleanup', error })
        throw error
      }
    }
  }
}

async function renderSection(view: View, request: Request): Promise<Snapshot> {
  request.signal?.throwIfAborted()
  const task = createRoot((release) => {
    try {
      return { release, body: snapshot(view, request.keyed) }
    } catch (error) {
      // Defer cleanup even for a synchronous failure so the original error wins.
      return { release, error }
    }
  }, true)
  // Keep the parent scope alive through all nested loads and views. Cleanup can
  // reject an otherwise successful render, never a previously failed one.
  let completed = false
  const report = (kind: 'render' | 'cleanup', error: unknown) => {
    // Nested sections share the request. Keep the innermost error and its kind.
    if (request.reported) return
    request.reported = true
    reportRenderError(request.onError, { phase: 'server', kind, error })
  }
  try {
    if ('error' in task) {
      report('render', task.error)
      throw task.error
    }
    request.signal?.throwIfAborted()
    const result = task.body instanceof PendingBody ? await task.body.resolve(request) : task.body
    request.signal?.throwIfAborted()
    completed = true
    return result
  } catch (error) {
    report('render', error)
    throw error
  } finally {
    try {
      task.release()
    } catch (error) {
      request.cleanupFailed = true
      if (completed) {
        report('cleanup', error)
        throw error
      }
    }
  }
}

/** Render a single ordered snapshot that can include nested asynchronous components. */
export async function renderToStringAsync(
  view: View,
  options?: RenderOptions & { signal?: AbortSignal },
): Promise<string> {
  return renderRequest(view, {
    keyed: options?.keyed === true,
    signal: options?.signal,
    onError: options?.onError,
  })
}

async function renderRequest(view: View, request: Request) {
  const body = await renderSection(view, request)
  request.signal?.throwIfAborted()
  try {
    return output(body)
  } catch (error) {
    reportRenderError(request.onError, { phase: 'server', kind: 'render', error })
    throw error
  }
}

type View = () => unknown

class DeferredSection {
  constructor(readonly resolve: (signal?: AbortSignal) => Promise<View>) {}
}

// Keep the public 1.7 StreamSection union intact. The outer stream recognizes
// the wrapper and its deferred view uses the normal ordered pull path.
class Boundary extends DeferredSection {
  constructor(
    readonly id: string,
    view: View,
    readonly fallback?: View,
  ) {
    super(async () => view)
  }
}

export type StreamSection = View | PromiseLike<View> | DeferredSection

/** Opt into independent hydration for one complete, ordered stream section. */
export function streamBoundary(id: string, view: View, fallback?: View): StreamSection {
  checkBoundaryId(id)
  return Object.freeze(new Boundary(id, view, fallback))
}

/** Create a server JSX component. Data loading and reactive view setup run in separate phases. */
export function asyncComponent<P extends object, T>(
  load: (props: P, signal?: AbortSignal) => PromiseLike<T>,
  view: (data: T, props: P) => unknown,
): (props: P) => JSX.Element {
  // Server JSX is an opaque rendering token, just like element and fragment.
  return (props) =>
    defer(
      (signal) => load(props, signal),
      (data) => view(data, props),
    ) as unknown as JSX.Element
}

/** Start a data load only when the consumer requests this section. */
export function defer<T>(
  load: (signal?: AbortSignal) => PromiseLike<T>,
  view: (data: T) => unknown,
): DeferredSection {
  const frame = scopeContext()
  return new DeferredSection(async (signal) => {
    // Stop waiting inside the deferred closure. Racing only its caller would
    // leave the view and captured scope attached to a stalled producer.
    const data = await waitFor(signal, () => load(signal))
    // Wait outside the reactive scope. The synchronous view runs only after
    // the stream checks cancellation and establishes this request's key mode.
    return () => {
      if (frame) scopeContext(frame)
      return view(data)
    }
  })
}

// Detach after every operation. A late rejection must remain handled even
// when the caller has already stopped waiting for the underlying I/O.
function waitFor<T>(signal: AbortSignal | undefined, start: () => T | PromiseLike<T>) {
  if (!signal) return start()
  signal.throwIfAborted()
  let cancel!: () => void
  return new Promise<T>((resolve, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    Promise.resolve(start()).then(resolve, reject)
  }).finally(() => signal.removeEventListener('abort', cancel))
}

// AsyncGenerator.return() queues behind an outstanding next(). A pipe needs
// to interrupt that pull as well, without changing standalone loader signals.
type StreamRequest = { signal?: AbortSignal }
const renderers = new WeakMap<AsyncIterator<string>, StreamRequest>()

/** Yield one escaped snapshot per pull, resolving deferred sections in order. */
export function renderToStream(
  views: Iterable<StreamSection> | AsyncIterable<StreamSection>,
  signal?: AbortSignal,
  options?: RenderOptions,
): AsyncGenerator<string, void, void> {
  const request = { signal }
  const iterator = renderSections(views, request, options)
  renderers.set(iterator, request)
  return iterator
}

async function* renderSections(
  views: Iterable<StreamSection> | AsyncIterable<StreamSection>,
  request: StreamRequest,
  options?: RenderOptions,
): AsyncGenerator<string, void, void> {
  request.signal?.throwIfAborted()
  const source =
    Symbol.asyncIterator in views ? views[Symbol.asyncIterator]() : views[Symbol.iterator]()
  let boundaries: Set<string> | undefined
  let done = false
  let failed = false
  try {
    while (true) {
      const { signal } = request
      let boundary: { id: string; fallback?: View } | undefined
      let reported: 'render' | 'cleanup' | 'mismatch' | undefined
      const onError: RenderErrorHandler = (context) => {
        reported = context.kind
        reportRenderError(
          options?.onError,
          boundary ? { ...context, boundary: boundary.id } : context,
        )
      }
      try {
        const step = await waitFor(signal, () => source.next())
        signal?.throwIfAborted()
        if (step.done) {
          done = true
          return
        }
        const section = step.value
        if (section instanceof Boundary) {
          const { id, fallback } = section
          checkBoundaryId(id)
          boundary = { id, fallback }
          boundaries ??= new Set()
          if (boundaries.has(id)) throw new Error('BingoX: duplicate stream boundary ' + id)
          boundaries.add(id)
        }
        const view =
          typeof section === 'function'
            ? section
            : section instanceof DeferredSection
              ? await section.resolve(signal)
              : await waitFor(signal, () => section)
        signal?.throwIfAborted()
        if (typeof view !== 'function')
          throw new TypeError('BingoX: a stream section must resolve to a synchronous view')
        const settings: Request = { keyed: options?.keyed === true, signal, onError }
        let chunk: string
        try {
          chunk = await renderRequest(view, settings)
        } catch (error) {
          // An explicit fallback handles only a failed render, never cancellation
          // or a failed cleanup. Its view gets a fresh owner and the same key mode.
          if (
            !boundary?.fallback ||
            signal?.aborted ||
            settings.cleanupFailed ||
            reported !== 'render'
          )
            throw error
          chunk = await renderToStringAsync(boundary.fallback, settings)
        }
        signal?.throwIfAborted()
        yield boundary
          ? '<div ' +
            boundaryAttribute +
            '="' +
            boundary.id +
            '">' +
            chunk +
            '</div><!--' +
            boundaryEnd +
            '-->'
          : chunk
      } catch (error) {
        if (!reported) onError({ phase: 'server', kind: 'render', error })
        throw error
      }
    }
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (!done) {
      const { signal } = request
      // An async generator queues return() behind its pending next(). Never
      // delay or replace the abort reason while waiting for it to unwind.
      if (signal?.aborted)
        void Promise.resolve()
          .then(() => source.return?.())
          .catch(() => {})
      else {
        try {
          await waitFor(signal, () => source.return?.())
        } catch (error) {
          // An explicit early return reports cleanup failures. A failed
          // section keeps its original error even when closing also fails.
          if (!failed) throw error
        }
      }
    }
  }
}

/**
 * Consume a server stream with writer backpressure.
 *
 * The source is pulled one section at a time. The writer is awaited before
 * each write, so a slow response never causes an unbounded chunk queue. A
 * cancelled request closes the source and aborts the destination.
 */
export async function pipeToWritable(
  source: AsyncIterable<string>,
  destination: WritableStream<string>,
  options: StreamPipeOptions = {},
): Promise<void> {
  const { signal: request, close = true, onEvent } = options
  const failure = new AbortController()
  // AbortController replaces undefined with an AbortError. A sink can reject
  // with any value, so keep its original reason separate from the wake-up.
  let sinkError: unknown
  const signal = request ? AbortSignal.any([request, failure.signal]) : failure.signal
  let iterator: AsyncIterator<string> | undefined
  let writer: WritableStreamDefaultWriter<string> | undefined
  let index = 0
  const emit = (event: StreamPipeEvent) => {
    try {
      const pending: unknown = onEvent?.(event)
      if (pending) void Promise.resolve(pending).catch(() => {})
    } catch {
      // Observability must never change streaming semantics.
    }
  }
  try {
    writer = destination.getWriter()
    // Subscribe only once. Racing every pull against writer.closed would retain
    // one promise per section until the response ends.
    void writer.closed.then(
      () => {
        if (iterator) {
          sinkError = new TypeError('BingoX: the destination is already closed')
          failure.abort(sinkError)
        }
      },
      (error) => {
        if (iterator) {
          sinkError = error
          failure.abort(error)
        }
      },
    )
    signal.throwIfAborted()
    iterator = source[Symbol.asyncIterator]()
    const renderer = renderers.get(iterator)
    if (renderer)
      renderer.signal =
        renderer.signal && renderer.signal !== request
          ? AbortSignal.any([renderer.signal, signal])
          : signal
    while (true) {
      // An adapter may have filled the queue before handing us the writer.
      await waitFor(signal, () => writer!.ready)
      const step = await waitFor(signal, () => iterator!.next())
      signal.throwIfAborted()
      if (step.done) {
        iterator = undefined
        break
      }
      const chunk = step.value
      await waitFor(signal, () => writer!.write(chunk))
      signal.throwIfAborted()
      emit({ type: 'write', index: index++, length: chunk.length })
    }
    if (close) {
      await waitFor(signal, () => writer!.close())
      signal.throwIfAborted()
      emit({ type: 'close' })
    }
  } catch (reason) {
    const error = failure.signal.aborted && reason === failure.signal.reason ? sinkError : reason
    emit({ type: 'abort', error })
    // Neither a synchronous return() failure nor an outstanding sink operation
    // may mask the original failure or delay cancellation.
    void Promise.resolve()
      .then(() => iterator?.return?.())
      .catch(() => {})
    void writer?.abort(error).catch(() => {})
    throw error
  } finally {
    writer?.releaseLock()
  }
}

export function fragment(children: readonly unknown[]) {
  return html(render(children))
}

export function component<P>(view: (props: P) => unknown, props: P): unknown {
  const rows = transitionSource(view, props)
  if (rows) {
    const { each, by, children } = rows
    return listBlock({
      each,
      by,
      children(item, index) {
        const child = children(item, index)
        if (!(child instanceof ElementMarkup)) throw transitionRootError()
        return child
      },
    })
  }
  return view === For ? listBlock(props as Rows<unknown>) : untrack(view, props)
}

export function listBlock<T>(props: Rows<T>): object
export function listBlock<T>(
  props: Rows<T, T, number>,
  tag: string,
  attrs?: Attributes | null,
  indexed?: boolean,
): object
export function listBlock<T>(
  props: Rows<T> | Rows<T, T, number>,
  tag?: string,
  attrs: Attributes | null = null,
  _indexed = false,
) {
  const { children, each, by } = props
  const keys = new Set<PropertyKey>()
  const markers: string[] | undefined = keyed ? [] : undefined
  for (const item of each) {
    const key = by(item)
    if (keys.has(key)) throw new Error('BingoX: duplicate key in <For>')
    keys.add(key)
    markers?.push(rowKey(key))
  }
  const result: Body[] = []
  if (markers) result.push('<!--' + listStart + '-->')
  for (let i = 0; i < each.length; i++) {
    const item = each[i]
    const row =
      tag === undefined
        ? (children as Rows<T>['children'])(
            () => item,
            () => i,
          )
        : element(tag, attrs, [(children as Rows<T, T, number>['children'])(item, i)])
    if (markers) result.push('<!--' + rowStart + markers[i] + '-->')
    result.push(render(row))
    if (markers) result.push('<!--' + rowEnd + '-->')
  }
  if (markers) result.push('<!--' + listEnd + '-->')
  return html(join(result))
}

const unsupported =
  /^(script|style|iframe|object|embed|noscript|noembed|noframes|plaintext|xmp|template|svg|math|base|frameset|frame)$/i
const voidTag = /^(area|br|col|hr|img|input|link|meta|param|source|track|wbr)$/i

// CSS comes from the application. Escape the resulting declaration list as an HTML attribute.
function styleText(style: object) {
  if ('then' in style) throw new TypeError('BingoX: expected synchronous styles')
  const declarations: string[] = []
  for (const [name, value] of Object.entries(style)) {
    if (value == null) continue
    if (!/^[a-zA-Z_-][\w-]*$/.test(name)) throw new Error('BingoX: invalid CSS property name')
    const property = name.startsWith('--')
      ? name
      : name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
    declarations.push(property + ':' + scalar(value))
  }
  return declarations.join(';')
}

export function element(
  tag: string,
  data: Attributes | Source | null,
  children: unknown,
  svg = false,
) {
  if (svg || typeof tag !== 'string' || !/^[a-z][a-z0-9-]*$/i.test(tag) || unsupported.test(tag))
    throw new Error('BingoX: unsupported or unsafe server tag: ' + tag)
  const name = tag.toLowerCase()
  const props = children === null ? null : (data as Attributes | null)
  let content = render(children === null ? data?.value : children)
  let start = '<' + tag
  let choice: string | Set<string> | undefined
  let optionValue: string | undefined
  let selected = false
  let multiple = false
  const keys = Object.keys(props ?? {})
  // A password must never be serialized as a default value. Resolve the
  // type once even when a value binding precedes a dynamic type attribute.
  const typeKey = name === 'input' ? keys.find((key) => /^type$/i.test(key)) : undefined
  let type = typeKey && props![typeKey]
  if (typeof type === 'function') type = type()
  const password = typeof type === 'string' && type.toLowerCase() === 'password'
  for (const raw of keys) {
    if (!/^[a-z_:][\w:.-]*$/i.test(raw) || /^srcdoc$/i.test(raw))
      throw new Error('BingoX: unsafe server attribute: ' + raw)
    if (/^(on|ref$)/i.test(raw)) continue
    let key = raw === 'className' ? 'class' : raw === 'htmlFor' ? 'for' : raw
    if (password && /^(value|bind:value|bind:committed)$/i.test(key)) continue
    let value = raw === typeKey ? type : props![raw]
    if (
      key === 'bind:value' ||
      key === 'bind:checked' ||
      key === 'bind:committed' ||
      key === 'bind:values'
    ) {
      value = Array.isArray(value) ? value[0]() : (value as Source).value
      if (key === 'bind:values') {
        if (name !== 'select' || !Array.isArray(value) || value.some((v) => typeof v !== 'string'))
          throw new TypeError(
            'BingoX: bind:values expects an array of strings on a multiple select',
          )
        choice = new Set(value.map(escape))
        continue
      }
      if (key === 'bind:committed' && typeof value !== 'string')
        throw new TypeError('BingoX: bind:committed expects a string')
      key = key === 'bind:committed' ? 'value' : key.slice(5)
    } else if (raw !== typeKey && typeof value === 'function') value = value()
    if (value == null) continue
    if (key === 'style' && typeof value === 'object' && value) value = styleText(value)
    const text = scalar(value)
    if (key === 'value' && name === 'select') {
      choice = escape(text)
      continue
    }
    if (name === 'select' && key === 'multiple') multiple = value !== false
    if (name === 'option' && key === 'value') optionValue = escape(text)
    if (name === 'option' && key === 'selected') {
      selected = Boolean(value)
      continue
    }
    if (key === 'value' && name === 'textarea') {
      content = escape(text)
      continue
    }
    const literal = /^(aria-|data-|contenteditable$|draggable$|value$)/i.test(key)
    if (key === 'checked' || key === 'selected' || (typeof value === 'boolean' && !literal)) {
      if (value) start += ' ' + key
      continue
    }
    if (
      /^(href|src|action|formaction|poster|cite|xlink:href)$/i.test(key) &&
      /^(javascript|vbscript|data):/i.test(text.replace(/[\u0000-\u0020]/g, ''))
    )
      throw new Error('BingoX: unsafe server URL in ' + key)
    start += ' ' + key + '="' + escape(text) + '"'
  }
  if (choice instanceof Set) {
    if (!multiple) throw new TypeError('BingoX: bind:values requires a multiple select')
  } else if (choice !== undefined && multiple)
    throw new TypeError(
      'BingoX: use bind:values or selected on individual options for multiple selects',
    )
  const end = '</' + tag + '>'
  // Selection must be resolved in document order, including asynchronous
  // option labels. Only escaped, fully rendered children enter these wrappers.
  const complete = (content: Snapshot): Snapshot => {
    if (name === 'optgroup') return (selection) => start + '>' + output(content, selection) + end
    // A deferred select can be reused across siblings and concurrent requests.
    // Only the selected value is shared. Each completed select gets its own cursor.
    const selection = typeof choice === 'string' ? { value: choice, matched: false } : choice
    let body = output(content, selection)
    if (name === 'option') {
      if (body.includes('<')) throw new TypeError('BingoX: option children must be text')
      // A missing value uses the label with HTML spaces collapsed and trimmed.
      const value = optionValue ?? body.replace(/[\t\n\f\r ]+/g, ' ').replace(/^ | $/g, '')
      return (selection) => {
        const active =
          selection instanceof Set
            ? selection.has(value)
            : selection
              ? !selection.matched && selection.value === value
              : selected
        if (active && selection && !(selection instanceof Set)) selection.matched = true
        return start + (active ? ' selected>' : '>') + body + end
      }
    }
    if (name === 'textarea') {
      if (body.includes('<')) throw new TypeError('BingoX: textarea children must be text')
      body = body.replace(/\r\n?/g, '\n')
    }
    if (voidTag.test(tag)) {
      if (body) throw new Error('BingoX: void elements cannot contain children')
      return start + '>'
    }
    // The HTML parser consumes the first newline immediately after these opening tags.
    if ((name === 'pre' || name === 'textarea') && body.startsWith('\n')) body = '\n' + body
    return start + '>' + body + end
  }
  const pending = content
  return html(
    pending instanceof PendingBody
      ? new PendingBody(async (request) => complete(await pending.resolve(request)))
      : complete(pending),
    new ElementMarkup(),
  )
}
