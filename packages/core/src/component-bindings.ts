import { effect, onCleanup, untrack, type Child } from './index.js'

/** Prop pairs understood by JSX bind:name and emit('update:name', value). */
export type ModelProps<K extends string, T> = { readonly [P in K]: T } & {
  [P in K as `onUpdate${Capitalize<P>}`]: (next: T) => void
}

/** Event payload tuples become listener props, including events with no arguments. */
export type EventProps<Events extends { [K in keyof Events]: unknown[] }> = {
  [
    K in keyof Events & string as K extends `update:${infer Model}`
      ? `onUpdate${Capitalize<Model>}`
      : `on${Capitalize<K>}`
  ]?: (...args: Events[K]) => void
}

export interface Ref<T> {
  current: T | null
}
export type ComponentRef<T> = Ref<T> | ((instance: T | null) => void)
export type WithRef<T> = { ref?: ComponentRef<T> }

export function createRef<T>(): Ref<T> {
  return { current: null }
}

// The compiler supplies the component's original props as a hidden first argument.
// Event handlers keep a lexical reference and read the latest listener at dispatch.
type EventArgs<Events extends { [K in keyof Events]: unknown[] }> = {
  [K in keyof Events & string]: [name: K, ...args: Events[K]]
}[keyof Events & string]

export function emit<Events extends { [K in keyof Events]: unknown[] } = Record<string, unknown[]>>(
  ...event: EventArgs<Events>
): void
export function emit(props: unknown, ...args: unknown[]) {
  if (typeof props === 'string') throw new Error('BingoX: compile emit() inside a component')
  const event = args.shift()
  if (typeof event !== 'string' || !/^(?:update:)?[a-zA-Z][\w$]*$/.test(event))
    throw new TypeError('BingoX: invalid component event')
  const model = event.startsWith('update:')
  const key = model ? event.slice(7) : event
  const name = (model ? 'onUpdate' : 'on') + key.charAt(0).toUpperCase() + key.slice(1)
  untrack(() => {
    const listener = (props as Record<string, unknown> | undefined)?.[name]
    if (listener != null) {
      if (typeof listener !== 'function')
        throw new TypeError('BingoX: expected a listener for ' + name)
      listener(...args)
    }
  })
}

// A keyed successor can expose its handle before the previous owner leaves.
// Track live assignments, even if two owners expose the same handle.
interface RefOwner {
  handle: object
  previous?: RefOwner
  next?: RefOwner
}
const refOwners = new WeakMap<ComponentRef<object>, RefOwner>()

/** Compile-time call. Only the supplied public handle is assigned to the parent's ref. */
export function expose<T extends object>(handle: T): void
export function expose(props: WithRef<object> | undefined, handle?: object) {
  if (arguments.length < 2) throw new Error('BingoX: compile expose() inside a component')
  if (!props || !Object.hasOwn(props, 'ref')) return
  if (!handle || typeof handle !== 'object')
    throw new TypeError('BingoX: expected an exposed object')
  effect(() => {
    const ref = props.ref
    if (ref == null) return
    const owner: RefOwner = { handle, previous: refOwners.get(ref) }
    if (owner.previous) owner.previous.next = owner
    refOwners.set(ref, owner)
    onCleanup(() => {
      const { previous, next } = owner
      // Unlink even on out-of-order disposal. Only the latest owner can publish.
      if (previous) previous.next = next
      if (next) {
        next.previous = previous
        return
      }
      // A failed replacement leaves its predecessor mounted. Restore the
      // previous assignment before invoking user code, which may reenter.
      if (previous) refOwners.set(ref, previous)
      else refOwners.delete(ref)
      const value = previous?.handle ?? null
      if (typeof ref === 'function') ref(value)
      else if (ref.current === handle) ref.current = value
    })
    if (typeof ref === 'function') untrack(ref, handle)
    else ref.current = handle
  })
}

export type Slots<Name extends string, Data = void> = {
  [K in Name]?: (data: Data) => Child
}
type SlotProps<Name extends string, Data> = {
  name: Name
  slots?: Slots<Name, Data> | undefined
  children?: Child
} & ([Data] extends [void] ? { data?: Data } : { data: Data })

/** Resolve a named render function when the outlet is read. Only a missing slot uses fallback. */
export function Slot<Name extends string, Data = void>(props: SlotProps<Name, Data>): Child {
  return () => {
    const slots = props.slots
    const name = props.name
    const render = slots && Object.hasOwn(slots, name) ? slots[name] : undefined
    return render ? render(props.data as Data) : props.children
  }
}
