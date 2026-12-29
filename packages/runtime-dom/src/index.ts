import {
  createRoot,
  effect,
  onCleanup,
  ownerStopped,
  Reaction,
  untrack,
  type Signal,
} from '@bingox/reactivity'

import { append, Binding, fragment, type Child } from './children.js'
export { For, listBlock } from './list.js'
export { childReaders, fragment, type Child } from './children.js'
export type { ForProps } from './list.js'
export type { DOMAttributes } from './jsx.js'

export type Component<Props = object> = (props: Props) => Child

const mounts = new WeakMap<Element, () => void>()

/** @internal A renamed stream host already belongs to its successor. */
export function releaseMount(host: Element, dispose: () => void) {
  if (mounts.get(host) === dispose) mounts.delete(host)
  dispose()
}

/** @internal Let a stream inspect the outgoing DOM before mount clears it. */
export function beforeMountClear(host: Element, dispose: () => void, inspect: () => void) {
  if (mounts.get(host) !== dispose) return dispose
  function stop() {
    // A renamed host may already have been handed to a successor.
    if (mounts.get(host) !== stop) return dispose()
    mounts.set(host, dispose)
    try {
      inspect()
    } finally {
      dispose()
    }
  }
  mounts.set(host, stop)
  return stop
}

/** Mount owns the target's contents. Replacing a root disposes the old one first. */
export function mount(view: () => Child, target: string | Element) {
  const host = typeof target === 'string' ? document.querySelector(target) : target
  if (!host) throw Error('BingoX: missing target ' + target)
  mounts.get(host)?.()
  return createRoot((dispose) => {
    const result = view()
    // A view or its nested readers can dispose the parent during construction.
    const node = result instanceof Node ? result : fragment([result])
    if (ownerStopped()) return dispose
    mounts.set(host, dispose)
    onCleanup(() => {
      if (mounts.get(host) === dispose) {
        mounts.delete(host)
        host.replaceChildren()
      }
    })
    // The hydration entry returns the existing host after claiming its children.
    if (node !== host) host.replaceChildren(node)
    return dispose
  })
}

/** Component setup is isolated from the surrounding dynamic expression. */
export const component: <P extends object>(view: Component<P>, props: P) => Child = untrack

type Styles = Record<string, unknown>
function attribute(node: Element, key: string, value: unknown, previous?: Styles) {
  if (key === 'className') key = 'class'
  if (key === 'htmlFor') key = 'for'
  if (key === 'style') {
    const style = (node as HTMLElement).style
    const next: Styles = Object.create(null)
    if (typeof value === 'string') {
      node.setAttribute(key, value)
      // A later object or null can drop the raw declarations without touching new ones.
      for (const name of Array.from(style)) next[name] = style
    } else {
      // Snapshot mutable sources and treat both JS and CSS spellings as one declaration.
      for (const [name, v] of Object.entries(value ?? {}))
        next[/^--/.test(name) ? name : name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())] = v
      for (const name in { ...previous, ...next })
        if (next[name] !== previous?.[name]) style.setProperty(name, (next[name] ?? '') as string)
    }
    return next
  }
  if ((key === 'value' || key === 'checked' || key === 'selected') && key in node) {
    setControl(node, key, value)
    return
  }
  if (typeof value === 'boolean' && !/^(aria-|data-|contenteditable$|draggable$)/.test(key))
    value = value ? '' : null
  if (value == null) node.removeAttribute(key)
  else node.setAttribute(key, value as string)
}

function setControl(node: Element, key: string, value: unknown) {
  const next = key === 'value' ? String(value ?? '') : !!value
  // A select with no selection and a selected empty option both read as ''.
  // Only the latter contributes a field to FormData.
  if (
    (node as Element & Record<string, unknown>)[key] !== next ||
    (next === '' && (node as HTMLSelectElement).selectedIndex < 0)
  )
    Reflect.set(node, key, next)
}

type FieldSource = Signal<unknown> | [() => unknown, (value: unknown) => void]
type Props = Record<string, string | boolean | (() => unknown) | FieldSource>

function readField(src: FieldSource) {
  return Array.isArray(src) ? src[0]() : src.value
}

function listen(node: Element, event: string, handler: EventListener, capture?: boolean) {
  // Moving a focused node can fire blur inside a rendering reaction. Keep
  // synchronous event reads out of that reaction's dependencies.
  const dispatch = (e: Event) => untrack(handler, e)
  node.addEventListener(event, dispatch, capture)
  onCleanup(() => node.removeEventListener(event, dispatch, capture))
}

// A notification after an input edit invalidates its echo, including a
// write from another control before the first one has flushed.
/** @internal A native control can be bound to an optional keyed model. */
export class Field extends Reaction {
  declare stale?: () => boolean
  override slot = 0
  declare echo?: string | boolean
  declare execute: () => void
  override invalidate() {
    this.echo = undefined
    super.invalidate()
  }
}
function bindField(node: HTMLInputElement, key: 'value' | 'checked', src: FieldSource) {
  const field = new Field()
  field.execute = () => {
    field.stale = undefined
    const value = readField(src)
    // Empty selects and numeric inputs still need normalization.
    if (!value || value !== field.echo) setControl(node, key, value)
  }
  field.start()
  if (!field.stopped)
    listen(
      node,
      key === 'checked' || node.localName === 'select' ? 'change' : 'input',
      () => {
        if (field.stale?.()) return field.invalidate()
        const value = node[key]
        const next =
          typeof value === 'string' && typeof readField(src) === 'number' ? +value : value
        if (Array.isArray(src)) src[1](next)
        else {
          // Preserve outstanding writes and always honor a wrapped signal's public setter.
          const pending = field.slot
          src.value = next
          if (!pending && (field.firstDep as unknown) === src) field.echo = value
        }
      },
      true,
    )
}

/** @internal The guard already read a property on this non-null branch input. */
export function element<T extends NonNullable<unknown>>(
  tag: string | HTMLElement,
  input: T,
  children: null,
  readBranch: (input: T) => Child,
): HTMLElement
/** A node argument fills a dynamic host in a cloned template. Three arguments with null children read .value. */
export function element(
  tag: string | HTMLElement,
  source: { readonly value: Child },
  children: null,
): HTMLElement
export function element(
  tag: string | HTMLElement,
  props: Props | null,
  children: Child[] | (() => Child),
  svg?: boolean,
): Element
export function element(
  tag: string | HTMLElement,
  data: unknown,
  children: Child[] | (() => Child) | null,
  mode?: boolean | ((input: unknown) => Child),
) {
  const node =
    typeof tag !== 'string'
      ? tag
      : mode === true
        ? document.createElementNS('http://www.w3.org/2000/svg', tag)
        : document.createElement(tag)
  if (children === null)
    new Binding(typeof mode === 'function' ? mode : undefined, data).insert(node)
  else {
    append(node, children)
    if (data) bindProps(node, data as Props)
  }
  return node
}

function bindProps(node: Element, props: Props) {
  for (const [key, value] of Object.entries(props)) {
    if (/^bind:/.test(key)) {
      bindField(node as HTMLInputElement, key.slice(5) as 'checked' | 'value', value as FieldSource)
    } else if (/^on[A-Z]/.test(key)) {
      const event = key === 'onDoubleClick' ? 'dblclick' : key.slice(2).toLowerCase()
      const dispatch = (e: Event) => {
        const handler = (value as () => EventListener)()
        if (handler) handler.call(node, e)
      }
      listen(node, event, dispatch)
    } else if (key === 'ref') {
      untrack((value as () => (el: Element) => void)(), node)
    } else if (typeof value === 'function') {
      let previous: Styles | undefined
      effect(() => {
        previous = attribute(node, key, value(), previous)
      })
    } else {
      attribute(node, key, value)
    }
  }
}

/** Hoisted static subtrees are created lazily, then cloned without sharing DOM identity. */
export function template(make: () => Node): () => Node {
  let cached: Node | undefined
  return () => (cached ??= make()).cloneNode(true)
}
