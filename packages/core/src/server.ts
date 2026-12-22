import { createRoot, For, scopeContext, untrack } from './index.js'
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
  /** Leave the destination open after the final chunk. Defaults to true. */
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
type Request = { keyed: boolean; signal?: AbortSignal; onError?: RenderErrorHandler }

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
function html(value: Body) {
  const token = {}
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
      const view = await waitFor(request.signal, () => child.resolve(request.signal))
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
    return render(view())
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
  let reported = false
  const report = (kind: 'render' | 'cleanup', error: unknown) => {
    if (reported) return
    reported = true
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
  const request = {
    keyed: options?.keyed === true,
    signal: options?.signal,
    onError: options?.onError,
  }
  const body = await renderSection(view, request)
  request.signal?.throwIfAborted()
  try {
    return output(body)
  } catch (error) {
    reportRenderError(options?.onError, { phase: 'server', kind: 'render', error })
    throw error
  }
}

type View = () => unknown

class DeferredSection {
  constructor(readonly resolve: (signal?: AbortSignal) => Promise<View>) {}
}

export type StreamSection = View | PromiseLike<View> | DeferredSection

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
    const data = await load(signal)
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

/** Yield one escaped snapshot per pull, resolving deferred sections in order. */
export async function* renderToStream(
  views: Iterable<StreamSection> | AsyncIterable<StreamSection>,
  signal?: AbortSignal,
  options?: RenderOptions,
): AsyncGenerator<string, void, void> {
  signal?.throwIfAborted()
  const source =
    Symbol.asyncIterator in views ? views[Symbol.asyncIterator]() : views[Symbol.iterator]()
  let done = false
  let failed = false
  try {
    while (true) {
      let reported = false
      const onError = options?.onError
        ? (context: Parameters<RenderErrorHandler>[0]) => {
            reported = true
            reportRenderError(options.onError, context)
          }
        : undefined
      try {
        const step = await waitFor(signal, () => source.next())
        signal?.throwIfAborted()
        if (step.done) {
          done = true
          return
        }
        const section = step.value
        const view =
          typeof section === 'function'
            ? section
            : await waitFor(signal, () =>
                section instanceof DeferredSection ? section.resolve(signal) : section,
              )
        signal?.throwIfAborted()
        if (typeof view !== 'function')
          throw new TypeError('BingoX: a stream section must resolve to a synchronous view')
        const chunk = await renderToStringAsync(view, {
          keyed: options?.keyed,
          signal,
          onError,
        })
        signal?.throwIfAborted()
        yield chunk
      } catch (error) {
        if (!reported)
          reportRenderError(options?.onError, { phase: 'server', kind: 'render', error })
        throw error
      }
    }
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (!done) {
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
  const writer = destination.getWriter()
  const iterator = source[Symbol.asyncIterator]()
  let completed = false
  let index = 0
  const emit = (event: StreamPipeEvent) => {
    try {
      options.onEvent?.(event)
    } catch {
      // Observability must never change streaming semantics.
    }
  }
  try {
    while (true) {
      const step = await waitFor(options.signal, () => iterator.next())
      options.signal?.throwIfAborted()
      if (step.done) break
      const chunk = step.value
      await waitFor(options.signal, () => writer.ready)
      options.signal?.throwIfAborted()
      await waitFor(options.signal, () => writer.write(chunk))
      emit({ type: 'write', index: index++, length: chunk.length })
    }
    options.signal?.throwIfAborted()
    if (options.close !== false) await writer.close()
    if (options.close !== false) emit({ type: 'close' })
    completed = true
  } catch (error) {
    emit({ type: 'abort', error })
    if (!completed) {
      void Promise.resolve(iterator.return?.()).catch(() => {})
      // Do not wait for a blocked sink write. WritableStream.abort() is
      // allowed to settle after the request has already been rejected.
      void writer.abort(error).catch(() => {})
    }
    throw error
  } finally {
    writer.releaseLock()
  }
}

export function fragment(children: readonly unknown[]) {
  return html(render(children))
}

export function component<P>(view: (props: P) => unknown, props: P): unknown {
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
  )
}
