import {
  component as renderComponent,
  computed,
  createRoot,
  effect,
  element as bind,
  For,
  fragment as build,
  listBlock as buildList,
  mount,
  onCleanup,
  scopeContext,
  signal,
  untrack,
  type Child,
  type Component,
  type ForProps,
  type Signal,
} from './index.js'
import {
  transitionList,
  transitionRootError,
  transitionSource,
  type TransitionGroupProps,
} from './transition.js'
import { beforeMountClear, childReaders, releaseMount } from './mount-context.js'
import { inject, provide } from './components.js'
import { boundaryAttribute, boundaryEnd, checkBoundaryId } from './boundary.js'
import { claimPreedits, observePreedits, preedit } from './preedit.js'
import { formElement } from './forms.js'
import { listStart, listEnd, rowStart, rowEnd, rowKey } from './row-key.js'
import { reportRenderError, type RenderErrorHandler } from './error-context.js'

export { signal, computed } from './index.js'
export type { RenderErrorContext, RenderErrorHandler } from './error-context.js'

export interface HydrationMismatch {
  kind: 'element' | 'text' | 'extra' | 'list'
  parent: Node
  actual: Node | null
  expected?: string
}

export interface HydrationOptions {
  onMismatch?: (difference: HydrationMismatch) => void
  /** Observe hydration and cleanup failures without replacing the thrown error. */
  onError?: RenderErrorHandler
  /** Require row markers. If missing, never adopt fields by row position. */
  keyed?: boolean
}

type Binding = Signal<unknown> | [() => unknown, (value: unknown) => void]
type Props = Record<string, string | boolean | (() => unknown) | Binding>
type Source = { readonly value: unknown }

// Compiled child expressions run before their parent. Defer DOM work until the
// enclosing element can give each child its own position in the existing markup.
class Claim {
  constructor(
    readonly run: (position: Position) => void,
    readonly tag?: string,
  ) {
    // Claiming a node can happen after the providing component has returned.
    const frame = scopeContext()
    if (frame) this.run = frame.capture(run)
  }
}
// Fragments can borrow the first row's tag for table placement. Only an
// element claim can attach a transition to an actual node.
class ElementClaim extends Claim {
  attach?: (node: Element) => void
}

// Keep the original list identities available if a later claim throws.
type Claims = {
  commit: (() => void)[]
  inserted: Bounds[]
  acceptField?: (field: Element) => boolean
}
let collecting: Claims | undefined

// A live branch can create new fields long after stream observation stops.
// Keep just the region ID and its weak ownership table in the render scope.
const streamFields = Symbol()
type StreamFields = { id: string; owners: WeakMap<Element, string> }

function streamOwner(tag: string) {
  if (tag === 'input' || tag === 'textarea' || tag === 'select')
    return inject<StreamFields>(streamFields)
}

function streamField(tag: string, owner = streamOwner(tag)) {
  if (!owner) return
  // Register before binding. A ref can move this field and retry a sibling.
  const field = document.createElement(tag)
  owner.owners.set(field, owner.id)
  return field
}

const fieldKeys = ['id', 'name', 'type'] as const
type Identity = Record<(typeof fieldKeys)[number], string>

// Match against the same values the DOM bindings will use. Keep a dynamic
// getter live without executing it once per candidate or mutating shared props.
function fieldProps(tag: string, data: Props | null) {
  if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return { data }
  const identity = {} as Identity
  let props = data
  for (const key of fieldKeys) {
    let value: unknown = data?.[key]
    if (typeof value === 'function') {
      const source = computed(value as () => unknown)
      value = source.value
      if (props === data) props = { ...data }
      props![key] = () => source.value
    }
    identity[key] = value == null || typeof value === 'boolean' ? '' : String(value)
  }
  if (tag === 'input' && identity.type.toLowerCase() === 'file' && data?.['bind:value'])
    throw new TypeError('BingoX: file inputs cannot use bind:value')
  if (tag === 'select' && data && ('value' in data || 'bind:value' in data)) {
    let multiple: unknown = data.multiple
    if (typeof multiple === 'function') {
      const source = computed(multiple as () => unknown)
      multiple = source.value
      props = { ...props, multiple: () => source.value }
    }
    if (multiple != null && multiple !== false)
      throw new TypeError(
        'BingoX: use bind:values or selected on individual options for multiple selects',
      )
  }
  return { data: props, identity }
}

class Position {
  private body?: Position
  constructor(
    readonly parent: Node,
    readonly report?: HydrationOptions['onMismatch'],
    readonly keyed = false,
    public next: ChildNode | null = parent.firstChild,
    readonly end: ChildNode | null = null,
  ) {}
  // HTML inserts a tbody around direct tr children. Keep the wrapper and
  // claim its rows in place, then resume at the next explicit table section.
  rows(): Position {
    if (this.body) return this.body
    const body = this.next
    if (!(this.parent instanceof HTMLTableElement) || body?.nodeName !== 'TBODY') return this
    this.next = body.nextSibling
    return (this.body = new Position(body, this.report, this.keyed))
  }
  list(): Position {
    if (this.body) return this.body
    const start = this.next
    if (!(this.parent instanceof HTMLTableElement) || !isComment(start) || start.data !== listStart)
      return this
    // The parser leaves opening comments on the table, but puts the first
    // row's closing comment in the implicit body. Move only those comments.
    let body = start.nextSibling
    while (isComment(body) && body !== this.end && body.data !== listEnd) body = body.nextSibling
    if (body?.nodeName !== 'TBODY' || body.firstChild?.nodeName !== 'TR') return this
    let boundary: ChildNode | null = body.firstChild
    while (boundary?.nodeName === 'TR') boundary = boundary.nextSibling
    if (!isComment(boundary) || boundary.data !== rowEnd) return this
    const anchor = body.firstChild
    while (this.next && this.next !== body) {
      const comment: ChildNode = this.next
      this.next = comment.nextSibling
      body.insertBefore(comment, anchor)
    }
    return this.rows()
  }
  finishRows() {
    this.body?.finish()
    this.body = undefined
  }
  marker() {
    return this.parent.insertBefore(document.createComment(''), this.next)
  }
  discard() {
    const actual = this.next!
    this.report?.({ kind: 'extra', parent: this.parent, actual })
    this.next = actual.nextSibling
    actual.remove()
  }
  finish() {
    this.finishRows()
    while (this.next && this.next !== this.end) this.discard()
  }
  text(value: string) {
    if (this.parent instanceof HTMLTextAreaElement) value = normalizeLines(value)
    const current = this.next
    if (current instanceof Text) {
      // HTML parsers merge adjacent literal and dynamic text nodes.
      if (current.data.startsWith(value) && current.length > value.length) {
        this.next = current.splitText(value.length)
      } else {
        this.next = current.nextSibling
        if (current.data !== value) {
          this.report?.({ kind: 'text', parent: this.parent, actual: current, expected: value })
          current.data = value
        }
      }
      return current
    }
    if (value)
      this.report?.({ kind: 'text', parent: this.parent, actual: current, expected: value })
    return this.parent.insertBefore(document.createTextNode(value), current)
  }
  tag(name: string, svg: boolean, identity?: Identity) {
    const ns = svg ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml'
    const matches = (candidate: Node | null): candidate is Element => {
      if (
        !(candidate instanceof Element) ||
        candidate.localName !== name ||
        candidate.namespaceURI !== ns
      )
        return false
      // Never seed a new control from a different named field or input type.
      if (identity) {
        if (collecting?.acceptField?.(candidate) === false) return false
        for (const key of fieldKeys) {
          const desired = identity[key]
          const actual = candidate.getAttribute(key) ?? ''
          if (
            desired !== actual &&
            !(
              key === 'type' &&
              name === 'input' &&
              (actual || 'text').toLowerCase() === (desired || 'text').toLowerCase()
            )
          )
            return false
        }
      }
      return true
    }
    if (
      !matches(this.next) &&
      this.next &&
      this.next !== this.end &&
      matches(this.next.nextSibling)
    )
      this.discard()
    const node = this.next
    if (matches(node)) {
      this.next = node.nextSibling
      return node
    }
    this.report?.({ kind: 'element', parent: this.parent, actual: node, expected: name })
    const fresh = svg
      ? document.createElementNS(ns, name)
      : (streamField(name) ?? document.createElement(name))
    return this.parent.insertBefore(fresh, node)
  }
}

function scalar(value: unknown): value is number | string | bigint {
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint'
}

function consume(pos: Position, value: unknown) {
  if (value == null || typeof value === 'boolean') return
  if (value instanceof Claim) value.run(pos)
  else if (Array.isArray(value))
    for (const item of childReaders.get(value)?.() ?? value) consume(pos, item)
  else if (typeof value === 'function') dynamic(pos, value as () => unknown)
  else if (scalar(value)) pos.text(String(value))
  else if (value instanceof Node) {
    if (value === pos.next) pos.next = value.nextSibling
    else pos.parent.insertBefore(value, pos.next)
  } else throw new TypeError('BingoX: unsupported hydration child')
}

// Single text bindings never need markers. A structural expression needs a range
// so a later conditional can remove its old content without disturbing siblings.
function dynamic(initial: Position, read: () => unknown) {
  let pos: Position | undefined = initial
  let text: Text | undefined
  let first: Comment, last: Comment
  effect(() => {
    const value = read()
    if (pos) {
      const cursor = value instanceof Claim && value.tag === 'tr' ? pos.rows() : pos
      pos = undefined
      if (scalar(value)) text = cursor.text(String(value))
      else {
        first = cursor.marker()
        untrack(() => consume(cursor, value))
        last = cursor.marker()
      }
      return
    }
    if (text) {
      if (scalar(value)) {
        const next =
          text.parentNode instanceof HTMLTextAreaElement
            ? normalizeLines(String(value))
            : String(value)
        if (next !== text.data) text.data = next
        return
      }
      first = document.createComment('')
      last = document.createComment('')
      text.replaceWith(first, last)
      text = undefined
    }
    while (first.nextSibling && first.nextSibling !== last) first.nextSibling.remove()
    const result = document.createDocumentFragment()
    untrack(() => consume(new Position(result), value))
    last.before(result)
  })
}

function adopt(binding: Binding, value: string | boolean) {
  const current = Array.isArray(binding) ? binding[0]() : binding.value
  const next = typeof value === 'string' && typeof current === 'number' ? Number(value) : value
  if (Array.isArray(binding)) binding[1](next)
  else binding.value = next
}

function normalizeLines(value: string) {
  return value.replace(/\r\n?/g, '\n')
}

function enabled(option: HTMLOptionElement) {
  return (
    !option.disabled &&
    !(option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled)
  )
}

// Capture the parsed default before repairing options, which can change the
// browser's live selection. A dropdown defaults to its first enabled option.
function selectState(node: HTMLSelectElement) {
  const options = Array.from(node.options)
  let initial: HTMLOptionElement | undefined
  for (const option of options) if (option.defaultSelected) initial = option
  const baseline = initial ?? (node.size <= 1 ? options.find(enabled) : undefined)
  const draft =
    !node.multiple && node.selectedIndex >= 0 && options[node.selectedIndex] !== baseline
      ? node.value
      : undefined
  return { initial, value: initial?.value, draft }
}

function prepare(node: Element, props: Props | null) {
  const keys = new Set<string>()
  for (const key of Object.keys(props ?? {})) {
    if (/^on[A-Z]/.test(key) || key === 'ref') continue
    if (key === 'bind:smart') {
      keys.add('value')
      continue
    }
    keys.add(
      (key === 'className'
        ? 'class'
        : key === 'htmlFor'
          ? 'for'
          : key === 'bind:committed'
            ? 'value'
            : key.replace(/^bind:/, '')
      ).toLowerCase(),
    )
  }
  if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) {
    const value = (props?.['bind:value'] ?? props?.['bind:committed']) as Binding | undefined
    const initial =
      node instanceof HTMLTextAreaElement ? normalizeLines(node.defaultValue) : node.defaultValue
    if (value && node.value !== initial && !(props?.['bind:committed'] && preedit(node)))
      adopt(value, node.value)
    const checked = props?.['bind:checked'] as Binding | undefined
    if (checked && node instanceof HTMLInputElement && node.checked !== node.defaultChecked)
      adopt(checked, node.checked)
  }
  // The initial style diff has no previous declarations. Start from a clean
  // claim so omitted server styles do not survive the first client render.
  for (const attr of node.getAttributeNames())
    if (attr === 'style' || !keys.has(attr)) node.removeAttribute(attr)
}

export function element(
  tag: string,
  props: Props | Source | null,
  children: unknown,
  svg = false,
): Element | Claim {
  if (!collecting) {
    const target = svg ? tag : (streamField(tag) ?? tag)
    if (
      children !== null &&
      props &&
      ('bind:committed' in props ||
        'bind:smart' in props ||
        'bind:values' in props ||
        (tag === 'select' && 'bind:value' in props))
    )
      return formElement(target, props as Props, children as Child[])
    return children === null
      ? bind(target, props as { value: Child }, null)
      : bind(target, props as Props | null, children as Child[], svg)
  }
  const claim = new ElementClaim((pos) => {
    if (tag === 'tr') pos = pos.rows()
    else pos.finishRows()
    const { data, identity } = fieldProps(tag, children === null ? null : (props as Props | null))
    const node = pos.tag(tag, svg, identity)
    const selection =
      node instanceof HTMLSelectElement &&
      (data?.['bind:value'] || Object.hasOwn(data ?? {}, 'value'))
        ? selectState(node)
        : undefined
    // Capture option values before any child repairs. A user's empty draft is
    // different from a pristine server selection.
    const multi =
      node instanceof HTMLSelectElement && node.multiple && data?.['bind:values']
        ? Array.from(node.options)
        : undefined
    const defaults = multi && new Set(multi.filter((o) => o.defaultSelected).map((o) => o.value))
    const draft = multi?.some((o) => o.selected !== o.defaultSelected)
      ? new Set(multi.filter((o) => o.selected).map((o) => o.value))
      : undefined
    if (data || node.hasAttributes()) prepare(node, data)
    // A textarea's server child is its defaultValue. Clearing it also mutates
    // the live value in an untouched control.
    if (
      tag !== 'textarea' ||
      (!data?.['bind:value'] &&
        !data?.['bind:committed'] &&
        !data?.['bind:smart'] &&
        !Object.hasOwn(data ?? {}, 'value'))
    ) {
      const inner = new Position(node, pos.report, pos.keyed)
      consume(inner, children === null ? () => props!.value : children)
      inner.finish()
    }
    if (selection && node instanceof HTMLSelectElement) {
      const { initial, value, draft } = selection
      if (initial && node.contains(initial) && initial.value === value)
        initial.defaultSelected = true
      const binding = data?.['bind:value'] as Binding | undefined
      if (
        binding &&
        draft !== undefined &&
        Array.from(node.options).some((option) => enabled(option) && option.value === draft)
      )
        adopt(binding, draft)
    }
    if (
      data?.['bind:values'] ||
      data?.['bind:smart'] ||
      data?.['bind:committed'] ||
      (node instanceof HTMLSelectElement && data?.['bind:value'])
    ) {
      if (defaults && node instanceof HTMLSelectElement)
        for (const option of node.options) option.defaultSelected = defaults.has(option.value)
      formElement(node as HTMLElement, data, [], draft)
    } else if (data) bind(node as HTMLElement, data, [])
    claim.attach?.(node)
  }, tag)
  return claim
}

export function fragment(children: Child[]) {
  return collecting
    ? new Claim(
        (pos) => consume(pos, children),
        children[0] instanceof Claim ? children[0].tag : undefined,
      )
    : build(children)
}

export function component<P extends object>(view: Component<P>, props: P): unknown {
  if (collecting) {
    if (view === For) return listBlock(props as ForProps<unknown>)
    const source = transitionSource(view, props)
    if (source)
      return renderComponent(
        () =>
          transitionList(
            source,
            props as TransitionGroupProps<unknown>,
            (rows) => listBlock(rows as ForProps<unknown>) as Child,
            (child, attach) => {
              if (!(child instanceof ElementClaim)) throw transitionRootError()
              child.attach = attach
            },
          ),
        props,
      )
  }
  return renderComponent(view, props)
}

type Bounds = { first: Comment; last: Comment }
type Row = Bounds & {
  item: Signal<unknown>
  index: Signal<number>
  dispose: () => void
}

function release(rows: Iterable<Row>) {
  const errors: unknown[] = []
  for (const row of rows) {
    try {
      row.dispose()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length) throw new AggregateError(errors, 'BingoX: hydrated list cleanup failed')
}

function remove(row: Bounds) {
  let current: ChildNode | null = row.first
  while (current) {
    const next: ChildNode | null = current.nextSibling
    current.remove()
    if (current === row.last) break
    current = next
  }
}

function isComment(node: ChildNode | null): node is Comment {
  return node?.nodeType === Node.COMMENT_NODE
}

// Walk direct siblings only. A nested list inside a fragment has its own row
// markers at this same DOM level, so ignore them until its closing boundary.
function claimList(pos: Position, keys: PropertyKey[]) {
  const start = pos.next
  const marked = isComment(start) && start !== pos.end && start.data === listStart
  if (!marked && !pos.keyed && !(isComment(start) && start.data.startsWith('b:'))) return
  const rows = new Map<string | symbol, Bounds>()
  let first: Comment | undefined
  let last: Comment | undefined
  let depth = 0
  let invalid = false
  if (marked) {
    for (let node = start.nextSibling; node && node !== pos.end; node = node.nextSibling) {
      const data = isComment(node) ? node.data : undefined
      if (data === listStart) {
        if (!first) invalid = true
        depth++
      } else if (data === listEnd) {
        if (!depth) {
          last = node as Comment
          break
        }
        depth--
      } else if (!depth) {
        if (data?.startsWith(rowStart)) {
          if (first) invalid = true
          first = node as Comment
        } else if (data === rowEnd && first) {
          const token = first.data.slice(rowStart.length)
          if (token !== 'x' && (!/^[sn](?:[0-9a-f]{4})*$/.test(token) || rows.has(token)))
            invalid = true
          // Symbols have no portable identity. Each such row must mount fresh.
          rows.set(token === 'x' ? Symbol() : token, { first, last: node as Comment })
          first = undefined
        } else if (!first) invalid = true
      }
    }
  }
  const report = () => pos.report?.({ kind: 'list', parent: pos.parent, actual: start })
  if (!marked || !last || first || invalid) {
    report()
    if (marked && last) {
      pos.next = last.nextSibling
      remove({ first: start, last })
    } else {
      // Without a reliable boundary, a later control could accidentally adopt
      // another row's draft. Rebuild the remaining siblings in this scope.
      pos.finish()
    }
    return { tail: pos.marker(), matches: [] }
  }
  const matches = keys.map((id) => {
    const token = rowKey(id)
    const row = rows.get(token)
    rows.delete(token)
    return row
  })
  if (
    rows.size ||
    matches.some(
      (row, i) => !row || row.first.previousSibling !== (i ? matches[i - 1]?.last : start),
    )
  )
    report()
  pos.next = last.nextSibling
  const tail = last
  const commit = () => {
    for (const row of rows.values()) remove(row)
    start.remove()
    tail.data = ''
    for (const match of matches) if (match) match.first.data = match.last.data = ''
  }
  if (collecting) collecting.commit.push(commit)
  else commit()
  return { tail, matches }
}

function rowsAt(
  initial: Position,
  props: Pick<ForProps<unknown>, 'each' | 'by'>,
  render: (item: () => unknown, index: () => number) => unknown,
) {
  let rows = new Map<PropertyKey, Row>()
  let cursor: Position | undefined = initial.list()
  let tail: Comment
  let stopped = false
  onCleanup(() => {
    stopped = true
    try {
      release(rows.values())
    } finally {
      rows.clear()
    }
  })
  effect(() => {
    const items = props.each
    const key = props.by
    const keys = items.map((item) => key(item))
    if (new Set(keys).size !== keys.length) throw new Error('BingoX: duplicate key in <For>')
    untrack(() => {
      const next = new Map<PropertyKey, Row>()
      const created: Row[] = []
      const deleted: Row[] = []
      try {
        const marked = cursor && claimList(cursor, keys)
        for (let i = 0; i < items.length && !stopped; i++) {
          const id = keys[i]
          const old = rows.get(id)
          if (old) {
            next.set(id, old)
            continue
          }
          const match = marked?.matches[i]
          let position = match
            ? new Position(
                cursor!.parent,
                cursor!.report,
                true,
                match.first.nextSibling,
                match.last,
              )
            : cursor && !marked
              ? cursor
              : new Position(document.createDocumentFragment())
          const row = createRoot((dispose) => {
            const item = signal(items[i]),
              index = signal(i)
            const child = render(
              () => item.value,
              () => index.value,
            )
            if (cursor && !marked && child instanceof Claim && child.tag === 'tr')
              position = cursor = cursor.rows()
            const first = match?.first ?? position.marker()
            consume(position, child)
            if (match) position.finish()
            return { first, last: match?.last ?? position.marker(), dispose, item, index }
          }, true)
          created.push(row)
          // New client-only rows have no server key. Discard them on failure
          // so a retry can parse the original keyed range without ambiguity.
          if (marked && !match) collecting?.inserted.push(row)
          next.set(id, row)
        }
        // A row ref may synchronously unmount the entire list during setup.
        if (stopped) return
        if (cursor && !marked) {
          tail = cursor.marker()
          cursor = undefined
        } else {
          if (marked) {
            tail = marked.tail
            cursor = undefined
          }
          for (const [id, row] of rows) if (!next.has(id)) deleted.push(row)
          for (const row of deleted) remove(row)
          // Move siblings around the active row. Extracting it, even briefly,
          // blurs a focused editor and can interrupt composition.
          const active = tail.ownerDocument.activeElement
          const focus = active && active !== tail.parentNode && tail.parentNode?.contains(active)
          let anchor = tail
          for (let i = keys.length - 1; i >= 0 && !stopped; i--) {
            const row = next.get(keys[i])!
            if (row.last.nextSibling !== anchor) {
              const range = document.createRange()
              range.setStartBefore(row.first)
              range.setEndAfter(row.last)
              if (!focus || !range.intersectsNode(active)) anchor.before(range.extractContents())
            }
            row.item.value = items[i]
            row.index.value = i
            anchor = row.first
          }
        }
        if (stopped) return
        rows = next
      } finally {
        // Detached row scopes belong to the list only after a successful commit.
        if (rows !== next) release(created)
      }
      release(deleted)
    })
  })
}

type AccessorRow = ForProps<unknown>['children']
type TextRow = (item: unknown, index: number) => Child

export function listBlock(
  props: Pick<ForProps<unknown>, 'each' | 'by'> & { children: AccessorRow | TextRow },
  tag?: string,
  attrs: Record<string, string | boolean> | null = null,
  indexed = false,
): unknown {
  if (!collecting) {
    const owner = tag && streamOwner(tag)
    if (!owner) return buildList(props, tag, attrs, indexed)
    // Projected rows normally create their own DOM. Use an ordinary row for
    // stream controls so even later insertions are registered before binding.
    const read = props.children as TextRow
    return buildList({
      get each() {
        return props.each
      },
      get by() {
        return props.by
      },
      children: (item: () => unknown, index: () => number) =>
        bind(streamField(tag, owner)!, attrs, [() => read(item(), index())]),
    })
  }
  const read = props.children
  return new Claim((pos) =>
    rowsAt(
      pos,
      props,
      tag
        ? (item, index) => element(tag, attrs, [() => (read as TextRow)(item(), index())])
        : (read as AccessorRow),
    ),
  )
}

/** Attach a hydration-compiled view to an existing HTML container. */
export function hydrate(
  view: () => unknown,
  target: string | Element,
  options: HydrationOptions = {},
) {
  const host = typeof target === 'string' ? document.querySelector(target) : target
  if (!host) {
    const error = new Error('BingoX: hydration target not found: ' + target)
    reportRenderError(options.onError, { phase: 'hydrate', kind: 'render', error })
    throw error
  }
  return hydrateView(view, host, options)
}

// A synchronous callback can hand the host to another region. Unwind the
// pending repair without reporting a render failure or clearing its successor.
const staleClaim = Symbol()

function hydrateView(
  view: () => unknown,
  host: Element,
  options: HydrationOptions,
  acceptField?: Claims['acceptField'],
  checkOwner?: () => void,
  abandon?: () => void,
) {
  return mount(() => {
    const previous = collecting
    const claims: Claims = { commit: [], inserted: [], acceptField }
    collecting = claims
    try {
      const report = options.onMismatch
      const position = new Position(
        host,
        report || options.onError
          ? (diff) => {
              if (options.onError)
                reportRenderError(options.onError, {
                  phase: 'hydrate',
                  kind: 'mismatch',
                  target: host,
                  difference: diff,
                })
              checkOwner?.()
              if (report) {
                untrack(report, diff)
                checkOwner?.()
              }
            }
          : undefined,
        options.keyed,
      )
      const result = view()
      checkOwner?.()
      consume(position, result)
      checkOwner?.()
      position.finish()
      for (const commit of claims.commit) commit()
      checkOwner?.()
      return host
    } catch (error) {
      // Stop setup before mount can register this stale root over a successor.
      if (error === staleClaim) {
        collecting = previous
        abandon?.()
        return host
      }
      for (const row of claims.inserted) remove(row)
      reportRenderError(options.onError, { phase: 'hydrate', kind: 'render', target: host, error })
      throw error
    } finally {
      collecting = previous
    }
  }, host)
}

export interface StreamHydration {
  /** Retry a failed complete region. A region already active is left alone. */
  retry(id: string): boolean
  /**
   * Drain pending markers, stop observing and return unresolved IDs in registration order.
   * A nested call during the drain returns a provisional snapshot without restarting it.
   */
  finish(): string[]
  /** Stop observing and release all successfully activated regions. */
  dispose(): void
}

type Region = {
  view: () => unknown
  host?: Element
  busy?: boolean
  stop?: () => void
}

type FinalDrain = {
  seen: Map<Region, WeakSet<Element>>
  blocked?: Map<Region, Set<Node>>
  remaining: number
}

const streams = new WeakSet<Element>()

/** Activate complete, explicitly registered children without claiming the stream container. */
export function hydrateStream(
  root: Element,
  views: Readonly<Record<string, () => unknown>>,
  options: HydrationOptions = {},
): StreamHydration {
  if (streams.has(root)) throw new Error('BingoX: stream already attached')
  const regions = new Map<string, Region>()
  for (const [id, view] of Object.entries(views)) {
    checkBoundaryId(id)
    if (typeof view !== 'function') throw new TypeError('BingoX: expected a stream view for ' + id)
    regions.set(id, { view })
  }
  // Initial claims, observer deliveries and synchronous retries share the
  // controller's providers. A sibling may be activated from a private scope.
  let frame = scopeContext() ?? null
  const owners = new WeakMap<Node, string>()
  const fieldOwners = new WeakMap<Element, string>()
  const controls = 'input, textarea, select'
  let edits = observePreedits(root, reportCleanup)
  let disposed = false
  let phase: 'open' | 'finishing' | 'finished' = 'open'
  let paused: FinalDrain | undefined
  let pendingEdits: Set<string> | undefined
  let trackingFields = true
  let failedDisconnects: MutationObserver[] | undefined
  const report = (
    id: string,
    kind: 'render' | 'cleanup',
    error: unknown,
    target = regions.get(id)?.host,
  ) =>
    reportRenderError(options.onError, {
      phase: 'hydrate',
      kind,
      boundary: id,
      target,
      error,
    })

  function owned(id: string, host: Element) {
    return host.parentNode === root && host.getAttribute(boundaryAttribute) === id
  }

  function reportCleanup(error: unknown) {
    reportRenderError(options.onError, { phase: 'hydrate', kind: 'cleanup', target: root, error })
  }

  function disconnect(observer: MutationObserver) {
    try {
      observer.disconnect()
    } catch (error) {
      // Stop accepting deliveries now, but retry a failed detach on disposal.
      if (!disposed) (failedDisconnects ??= []).push(observer)
      reportCleanup(error)
    }
  }

  function stopFieldTracking() {
    if (!trackingFields) return
    trackingFields = false
    // A repeated finish or last retry can beat mutation delivery. A field
    // may already be detached and still be reused by a later mount.
    if (!disposed) recordFields(insertions.takeRecords())
    // A cleanup diagnostic can synchronously invalidate another mount.
    const previous = edits
    disconnect(insertions)
    previous.dispose()
  }

  function cleanup(id: string, host: Element, stop: () => void) {
    try {
      // A single delivery can rename a host and replace its contents. Keep
      // the successor connected (including focus and ongoing composition).
      if (host.getAttribute(boundaryAttribute) !== id) releaseMount(host, stop)
      else stop()
    } catch (error) {
      report(id, 'cleanup', error, host)
    }
  }

  function releaseRegion(id: string, region: Region) {
    const { stop, host } = region
    if (!host) return
    region.stop = undefined
    region.host = undefined
    owners.delete(host)
    if (stop) cleanup(id, host, stop)
  }

  function rememberFields(host: Element, id: string) {
    for (const field of host.querySelectorAll(controls))
      if (!fieldOwners.has(field)) fieldOwners.set(field, id)
  }

  function trackPending(id: string) {
    // A different mount can release this region while a sibling waits or
    // after the last successful retry. Marker discovery stays closed.
    pendingEdits?.add(id)
    if (trackingFields) return
    edits = observePreedits(root, reportCleanup)
    trackingFields = true
    watchInsertions()
    // Include fields added by plain DOM operations while tracking was idle.
    for (const [key, region] of regions)
      if (region.host && owned(key, region.host)) rememberFields(region.host, key)
  }

  function retry(id: string) {
    const region = regions.get(id)
    const host = region?.host
    if (disposed || !region || region.busy || !host || !owned(id, host)) return false
    if (region.stop) return true
    region.busy = true
    let reported = false
    try {
      // A synchronous retry or a previous sibling's callback can run before
      // mutation delivery. Leave marker discovery on its own schedule.
      rememberInsertions(insertions.takeRecords())
      const checkOwner = () => {
        if (disposed || region.host !== host || !owned(id, host)) throw staleClaim
      }
      // Never adopt a different boundary's draft, even when the field
      // names match. A replacement control has its own DOM identity.
      for (const field of host.querySelectorAll(controls)) {
        const owner = fieldOwners.get(field)
        if (owner && owner !== id) {
          field.remove()
          if (disposed || !owned(id, host)) return false
        } else if (!owner) fieldOwners.set(field, id)
      }
      // A view, mismatch handler or blur listener can move another field
      // after the scan. Check its first owner before reading any live state.
      function acceptField(field: Element) {
        let owner = fieldOwners.get(field)
        if (!owner) {
          checkOwner()
          rememberInsertions(insertions.takeRecords())
          owner = fieldOwners.get(field)
          if (!owner) fieldOwners.set(field, id)
        }
        return !owner || owner === id
      }
      // A view or diagnostic can retry a sibling synchronously. Its mount
      // belongs to this controller, never to the initiating view's scope.
      const view = region.view
      let stop: (() => void) | undefined
      let abandoned = false
      const setup = () => {
        provide(streamFields, { id, owners: fieldOwners })
        onCleanup(() => {
          if (!stop || region.stop !== stop) return
          region.stop = undefined
          if (disposed || phase !== 'finished') return
          if (owned(id, host)) trackPending(id)
          else releaseRegion(id, region)
        })
        checkOwner()
        return view()
      }
      const diagnostics: HydrationOptions = {
        ...options,
        onError(context) {
          if (context.kind !== 'mismatch') reported = true
          reportRenderError(options.onError, { ...context, boundary: id })
        },
      }
      stop = createRoot((cancel) => {
        scopeContext(frame)
        function abandon() {
          abandoned = true
          try {
            cancel()
          } catch (error) {
            report(id, 'cleanup', error, host)
          }
        }
        return claimPreedits(edits.fields, () =>
          hydrateView(setup, host, diagnostics, acceptField, checkOwner, abandon),
        )
      }, true)
      if (abandoned) return false
      stop = beforeMountClear(host, stop, () => {
        // A source-first takeover clears these controls before onCleanup
        // restarts observation and scans the other live regions.
        if (!disposed && !trackingFields && owned(id, host)) rememberFields(host, id)
      })
      region.stop = stop
      if (pendingEdits?.delete(id) && !pendingEdits.size) stopFieldTracking()
      return true
    } catch (error) {
      // A failed view stays local. Its siblings can still activate in this batch.
      if (!reported) report(id, 'render', error)
      return false
    } finally {
      region.busy = false
      // Include both server controls left by a failed view and those
      // created during mismatch repair. Weak keys do not retain old DOM.
      if (owned(id, host)) {
        rememberInsertions(insertions.takeRecords())
        rememberFields(host, id)
      }
      // An error handler may have finished while replacing its own host.
      // Wait for rollback, then resume the same bounded drain synchronously.
      if (paused?.blocked?.has(region) && !disposed) finish(paused)
    }
  }

  function accept(marker: Node, drain?: FinalDrain) {
    if (
      disposed ||
      marker.nodeType !== 8 ||
      marker.nodeValue !== boundaryEnd ||
      marker.parentNode !== root
    )
      return
    const host = marker.previousSibling
    if (!(host instanceof HTMLDivElement)) return
    const id = host.getAttribute(boundaryAttribute)
    if (!id) return
    const region = regions.get(id)
    if (!region || region.host === host) return
    if (region.host || owners.has(host)) {
      // An earlier marker's callback may have renamed this host or replaced
      // the destination's host. Release stale mounts before they can clear
      // new contents, then recheck the marker in case cleanup moved it.
      releaseStale(host)
      if (region.host && !owned(id, region.host)) releaseRegion(id, region)
      if (
        disposed ||
        !owned(id, host) ||
        host.nextSibling !== marker ||
        marker.nodeValue !== boundaryEnd
      )
        return
      if (region.host) {
        report(id, 'render', new Error('BingoX: duplicate stream boundary ' + id))
        return
      }
    }
    if (drain) {
      if (region.busy && drain.remaining > 0) {
        // Preserve marker order and duplicate-host diagnostics across rollback.
        const blocked = (drain.blocked ??= new Map())
        const markers = blocked.get(region)
        if (markers) markers.add(marker)
        else blocked.set(region, new Set([marker]))
        return
      }
      // A new host for the same ID is progress. Returning to the same
      // host and ID during this drain would repeat a cyclic handoff.
      const seen = drain.seen.get(region)
      if (seen?.has(host)) return
      if (seen) seen.add(host)
      else drain.seen.set(region, new WeakSet([host]))
    }
    region.host = host
    owners.set(host, id)
    if (!drain || drain.remaining > 0) retry(id)
  }
  function releaseStale(node: Node) {
    const id = owners.get(node)
    if (!id) return
    const region = regions.get(id)
    if (region?.host && !owned(id, region.host)) releaseRegion(id, region)
  }

  // A named control can shadow a form's own children, parentElement,
  // matches or querySelectorAll. Read the actual DOM links from the prototypes.
  function childrenOf(node: Element): HTMLCollection {
    return Reflect.get(Element.prototype, 'children', node)
  }

  function retirePending(node: Node) {
    const id = owners.get(node)
    if (!id || !pendingEdits?.has(id)) return
    const region = regions.get(id)
    if (region?.host && !region.stop && !owned(id, region.host)) {
      pendingEdits.delete(id)
      releaseRegion(id, region)
    }
  }

  function rememberInsertions(records: MutationRecord[]) {
    if (!trackingFields) return
    recordFields(records)
    if (pendingEdits && !pendingEdits.size) stopFieldTracking()
  }

  function recordFields(records: MutationRecord[]) {
    if (!records.length) return
    // Walk the batch backwards. A node may have left the stream by delivery,
    // or arrived from a static sibling without any previous boundary ID.
    const parents = new Map<Element, Element | null>()
    const restored = new Map<Element, Set<Element>>()
    const ids = new Map<Element, string>()
    const candidates = new Map<Element, string>()
    function parentOf(node: Element): Element | null {
      return parents.has(node)
        ? parents.get(node)!
        : Reflect.get(Node.prototype, 'parentElement', node)
    }
    function owner(node: Element): string {
      let moves = 0
      for (;;) {
        const parent = parentOf(node)
        if (!parent) return ''
        if (parent === root)
          return node instanceof HTMLDivElement
            ? (ids.get(node) ?? node.getAttribute(boundaryAttribute) ?? '')
            : ''
        // Detached subtrees can be rearranged outside observation.
        if (parents.has(node) && ++moves > parents.size) return ''
        node = parent
      }
    }
    function remember(tree: Element) {
      const id = owner(tree)
      if (!id) return
      const stack = [tree]
      // Detached rearrangements may be missing from a partial mutation log.
      // Visit each subtree at most once even if a restored edge forms a loop.
      const seen = restored.size ? new Set<Element>() : undefined
      while (stack.length) {
        const node = stack.pop()!
        if (seen?.has(node)) continue
        seen?.add(node)
        if (
          node instanceof HTMLInputElement ||
          node instanceof HTMLTextAreaElement ||
          node instanceof HTMLSelectElement
        ) {
          if (!fieldOwners.has(node)) candidates.set(node, id)
        }
        // Unchanged links still come from the DOM. Follow only the recorded
        // parent for a moved child, without copying all of its siblings.
        for (const child of childrenOf(node)) if (!parents.has(child)) stack.push(child)
        const moved = restored.get(node)
        if (moved) for (const child of moved) if (parents.get(child) === node) stack.push(child)
      }
    }
    for (let i = records.length - 1; i >= 0; i--) {
      const { type, target, oldValue, addedNodes, removedNodes } = records[i]
      if (!(target instanceof Element)) continue
      if (type === 'attributes') {
        if (pendingEdits) retirePending(target)
        if (!oldValue) remember(target)
        ids.set(target, oldValue ?? '')
        continue
      }
      // Rewind both directions of a move so that a wrapper includes exactly
      // the fields it brought. The stream root itself is never a candidate.
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue
        remember(node)
        parents.set(node, null)
        restored.get(target)?.delete(node)
      }
      for (const node of removedNodes) {
        if (!(node instanceof Element)) continue
        parents.set(node, target)
        if (target === root) {
          if (pendingEdits) retirePending(node)
          continue
        }
        let moved = restored.get(target)
        if (!moved) {
          moved = new Set()
          restored.set(target, moved)
        }
        moved.add(node)
      }
    }
    // Earlier named arrivals overwrite later ones only within this batch.
    for (const [field, id] of candidates) fieldOwners.set(field, id)
  }

  function collect(records: MutationRecord[]) {
    // Release stale owners before claiming any replacements. A host can
    // move within this root or be replaced without changing its marker.
    const stale = new Set<Node>()
    const markers = new Set<Node>()
    for (const record of records) {
      const { target } = record
      if (record.type === 'attributes') {
        if (target.parentNode !== root) continue
        stale.add(target)
        if (target.nextSibling) markers.add(target.nextSibling)
      } else if (target === root) {
        for (const node of record.removedNodes) stale.add(node)
        // Removing a gap can complete an existing host without inserting anything.
        if (record.removedNodes.length && record.nextSibling) markers.add(record.nextSibling)
        for (const node of record.addedNodes) {
          if (node.nodeType === 8) markers.add(node)
          else if (node instanceof HTMLDivElement && node.nextSibling) markers.add(node.nextSibling)
        }
      }
    }
    return { stale: stale.values(), markers: markers.values() }
  }
  // A callback may finish the stream in the middle of this delivery. Share
  // both cursors so finish can consume the tail once, before disconnecting.
  type Delivery = ReturnType<typeof collect>
  let delivery: Delivery | undefined
  function deliver(batch: Delivery, drain?: FinalDrain) {
    for (const node of batch.stale) releaseStale(node)
    for (const marker of batch.markers) accept(marker, drain)
  }
  const insertions = new MutationObserver(rememberInsertions)
  function watchInsertions() {
    insertions.observe(root, {
      childList: true,
      subtree: true,
      attributeFilter: [boundaryAttribute],
      attributeOldValue: true,
    })
  }
  watchInsertions()
  const observer = new MutationObserver((records) => {
    if (disposed || phase !== 'open') return
    delivery = collect(records)
    try {
      deliver(delivery)
    } finally {
      delivery = undefined
    }
  })
  observer.observe(root, { childList: true, subtree: true, attributeFilter: [boundaryAttribute] })
  streams.add(root)
  // Include incomplete sections. A view or diagnostic callback can rename
  // any parsed host before we get to its marker.
  for (const host of childrenOf(root)) {
    if (!(host instanceof HTMLDivElement)) continue
    const id = host.getAttribute(boundaryAttribute)
    if (id) rememberFields(host, id)
  }
  const nodes: NodeListOf<ChildNode> = Reflect.get(Node.prototype, 'childNodes', root)
  for (const node of Array.from(nodes)) accept(node)
  function finish(resume?: FinalDrain) {
    // A retry can finish before the observer has delivered any records.
    return untrack(() => {
      scopeContext(frame)
      return finalize(resume)
    })
  }
  function finalize(resume?: FinalDrain) {
    if (phase === 'open' || resume) {
      phase = 'finishing'
      paused = undefined
      // Even distinct hosts can be generated forever. Leave one final
      // discovery pass without activation so the last host can be retried.
      const drain: FinalDrain = resume ?? {
        seen: new Map(),
        remaining: Math.max(1024, regions.size + 1),
      }
      try {
        if (resume?.blocked) {
          const blocked = resume.blocked
          resume.blocked = undefined
          // Revalidate the live host and marker after the old view's cleanup.
          for (const markers of blocked.values())
            for (const marker of markers) accept(marker, drain)
        }
        for (; drain.remaining >= 0 && !disposed; drain.remaining--) {
          rememberInsertions(insertions.takeRecords())
          if (delivery) {
            deliver(delivery, drain)
            delivery = undefined
            continue
          }
          const pending = observer.takeRecords()
          if (!pending.length) break
          deliver(collect(pending), drain)
        }
      } finally {
        if (drain.blocked && !disposed) paused = drain
        else {
          phase = 'finished'
          if (!disposed) disconnect(observer)
        }
      }
    }
    const unresolved: string[] = []
    for (const [id, region] of regions) {
      if (region.host && !owned(id, region.host)) releaseRegion(id, region)
      if (!region.stop) unresolved.push(id)
    }
    // Marker discovery is over. While a complete host can still retry,
    // remember the first region of DOM children created outside render scope
    // (including event handlers and fragments) alongside active compositions.
    if (phase === 'finished' && trackingFields) {
      pendingEdits = new Set(unresolved.filter((id) => regions.get(id)?.host))
      if (!pendingEdits.size) stopFieldTracking()
    }
    return unresolved
  }
  return {
    retry,
    finish: () => finish(),
    dispose() {
      if (disposed) return
      disposed = true
      try {
        if (phase !== 'finished') disconnect(observer)
        stopFieldTracking()
        failedDisconnects?.forEach(disconnect)
        for (const [id, region] of regions) releaseRegion(id, region)
      } finally {
        regions.clear()
        frame = null
        paused = undefined
        failedDisconnects = undefined
        pendingEdits = undefined
        streams.delete(root)
      }
    },
  }
}
