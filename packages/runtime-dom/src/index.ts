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
export { fragment, type Child } from './children.js'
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
  if (!host) throw new Error('BingoX: missing target ' + target)
  mounts.get(host)?.()
  return createRoot((dispose) => {
    const result = view()
    // A view or its nested readers can dispose the parent during construction.
    const node = result === host || result instanceof Node ? result : fragment([result])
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

function attribute(node: Element, key: string, value: unknown) {
  if (key === 'className') key = 'class'
  if (key === 'htmlFor') key = 'for'
  if (key === 'style' && value && typeof value === 'object') {
    const style = (node as HTMLElement).style
    style.cssText = ''
    for (const [name, v] of Object.entries(value)) {
      if (/-/.test(name)) style.setProperty(name, String(v))
      else Reflect.set(style, name, v)
    }
    return
  }
  if ((key === 'value' || key === 'checked' || key === 'selected') && key in node) {
    return setControl(node, key, value)
  }
  if (typeof value === 'boolean' && !/^(aria-|data-|contenteditable$|draggable$)/.test(key))
    value = value ? '' : null
  if (value == null) node.removeAttribute(key)
  else node.setAttribute(key, String(value))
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

// One object owns observation, input dispatch and teardown. Member expressions can change
// their target, so the compiler keeps the getter/setter pair for those bindings.
class FieldBinding extends Reaction implements EventListenerObject {
  override slot = 0
  readonly #event: string
  readonly #node: HTMLInputElement
  readonly #key: 'value' | 'checked'
  readonly #source: FieldSource
  constructor(node: HTMLInputElement, key: 'value' | 'checked', source: FieldSource) {
    super()
    this.#node = node
    this.#key = key
    this.#source = source
    this.#event = key === 'checked' || node.localName === 'select' ? 'change' : 'input'
    this.start()
    // Commit before bubble handlers, independently of JSX attribute order.
    if (!this.stopped) node.addEventListener(this.#event, this, true)
  }

  protected execute() {
    const echo = this.#echo
    this.#echo = undefined
    const value = readField(this.#source)
    // Recheck empty values even after input. An empty select may have no selection.
    if (!echo || value !== echo) setControl(this.#node, this.#key, value)
  }
  // Recheck the committed model during the flush. A later notification
  // invalidates this shortcut, including edits from another control.
  #echo?: string | boolean

  override invalidate() {
    this.#echo = undefined
    super.invalidate()
  }
  handleEvent() {
    const src = this.#source
    const value = this.#node[this.#key]
    const next =
      typeof value === 'string' && typeof untrack(readField, src) === 'number' ? +value : value
    if (Array.isArray(src)) src[1](next)
    else {
      // Always use the public setter, including on wrapped signals.
      const pending = this.slot
      src.value = next
      // Never mask an earlier update or assume what a forwarding setter displayed.
      if (!pending && this.slot && (this.firstDep as unknown) === src) this.#echo = value
    }
  }
  override stop() {
    this.#node.removeEventListener(this.#event, this, true)
    super.stop()
  }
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
      new FieldBinding(
        node as HTMLInputElement,
        key.slice(5) as 'checked' | 'value',
        value as FieldSource,
      )
    } else if (/^on[A-Z]/.test(key)) {
      const event = key === 'onDoubleClick' ? 'dblclick' : key.slice(2).toLowerCase()
      const dispatch = (e: Event) => {
        const handler = (value as () => EventListener)()
        if (handler) handler.call(node, e)
      }
      node.addEventListener(event, dispatch)
      onCleanup(() => node.removeEventListener(event, dispatch))
    } else if (key === 'ref') {
      untrack((value as () => (el: Element) => void)(), node)
    } else if (typeof value === 'function') {
      effect(() => attribute(node, key, value()))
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
