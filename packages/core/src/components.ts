import { draftContext } from './draft-context.js'
import { onCleanup, scopeContext, untrack } from './index.js'
import { contextValue, type ContextValue, ProviderViews, proposal } from './readonly-context.js'
export type { ContextValue } from './readonly-context.js'
export { selectSource } from './mount-context.js'
export { branch, branchGuard, childSlots } from './branch.js'
export { createElementRef, onDOMUpdate, type ElementRef, type DOMScope } from './dom-effects.js'
export { onMounted } from './lifecycle.js'
export {
  Transition,
  TransitionGroup,
  type TransitionProps,
  type TransitionGroupProps,
  type TransitionHook,
} from './transition.js'

type Key = string | symbol
type Update<T> = (next: T) => void
interface Token<T> {
  readonly key: symbol
  readonly defaultValue: T
}

/** Share a token across roots. Values and write permissions belong to individual providers. */
export interface Context<T> extends Token<T> {
  provide(value: T, update?: Update<T>): void
  use(): ContextValue<T>
  useSetter(): Update<T>
}

export interface ContextTraceEvent {
  readonly kind: 'provide' | 'consume' | 'setter' | 'update'
  /** IDs belong to one trace. Zero denotes a default or a legacy low-level provider. */
  readonly token: number
  readonly provider: number
  readonly writable: boolean
}

const TRACE = Symbol()
type Trace = (kind: ContextTraceEvent['kind'], token: object, entry: unknown) => void

function observer() {
  return (scopeContext()?.values as Record<symbol, Trace> | undefined)?.[TRACE]
}

/** Trace token methods in the current subtree without recording values or retaining providers. */
export function traceContext(listener: (event: ContextTraceEvent) => void): () => void {
  const ids = new WeakMap<object, number>()
  let last = 0
  function id(key: object) {
    const existing = ids.get(key)
    if (existing) return existing
    ids.set(key, ++last)
    return last
  }
  let sink: typeof listener | undefined = listener
  let notifying = false
  const record: Trace = (kind, token, entry) => {
    if (!sink || notifying) return
    notifying = true
    try {
      untrack(sink, {
        kind,
        token: id(token),
        provider: entry instanceof Binding ? id(entry) : 0,
        writable: entry instanceof Binding && !!entry.update,
      })
    } finally {
      notifying = false
    }
  }
  provide(TRACE, record)
  const stop = () => {
    sink = undefined
  }
  onCleanup(stop)
  return stop
}

class Binding<T> {
  private views?: ProviderViews
  update?: Update<T>
  constructor(private readonly read: () => T) {}
  grant(update: Update<T>) {
    this.update = (next) => {
      const value =
        this.views && next !== null && typeof next === 'object'
          ? untrack(() => proposal(next, this.views!))
          : next
      update(value)
    }
  }
  get value() {
    const value = this.read()
    if (this.update && value !== null && typeof value === 'object')
      this.views ??= new ProviderViews()
    return contextValue(value, this.views)
  }
}

function lookup<T>(token: Key | Token<T>, fallback?: T) {
  const key = typeof token === 'object' ? token.key : token
  const values = scopeContext()?.values as Record<Key, T | Binding<T>> | undefined
  if (values && key in values) return values[key]
  return typeof token === 'object' ? token.defaultValue : fallback
}

class ContextToken<T> implements Context<T> {
  readonly key = Symbol()
  constructor(readonly defaultValue: T) {}

  provide(value: T, update?: Update<T>) {
    if (update !== undefined && typeof update !== 'function')
      throw new TypeError('BingoX: the context update handler must be a function')
    const entry = value instanceof Binding ? value : new Binding(() => value)
    if (update) entry.grant(update)
    provide(this.key, entry)
    observer()?.('provide', this, entry)
  }

  use(): ContextValue<T> {
    const entry = lookup(this)
    observer()?.('consume', this, entry)
    return entry instanceof Binding ? entry.value : contextValue(entry as T)
  }

  useSetter(): Update<T> {
    const entry = lookup(this)
    const notify = observer()
    notify?.('setter', this, entry)
    if (!(entry instanceof Binding) || !entry.update)
      throw new Error('BingoX: this context is read-only. Pass an update callback to provide().')
    const update = entry.update
    if (!notify) return update
    return (next) => {
      notify('update', this, entry)
      update(next)
    }
  }

  // Compiler protocol. Capture the nearest binding during setup. A later event
  // reads that binding directly, without walking the currently active tree.
  __bingoxRead() {
    const entry = lookup(this)
    observer()?.('consume', this, entry)
    return entry instanceof Binding ? entry : { value: contextValue(entry) }
  }

  __bingoxLive(read: () => T) {
    return new Binding(read)
  }
}

export function createContext<T>(): Context<T | undefined>
export function createContext<T>(fallback: T): Context<T>
export function createContext<T>(fallback?: T): Context<T | undefined> {
  return new ContextToken(fallback)
}

// Two independently bundled component entries can have the same version but
// different owners. Keep only weak identity evidence in the development page.
// Independent apps may legitimately coexist, so diagnose only a failed provider.
declare const __BINGOX_DEV_CONTEXTS__: boolean
type ContextRef = WeakRef<typeof scopeContext>
let contexts: ContextRef[] | undefined
if (
  typeof __BINGOX_DEV_CONTEXTS__ !== 'undefined' &&
  __BINGOX_DEV_CONTEXTS__ &&
  typeof window !== 'undefined'
) {
  const key = Symbol.for('bingox.dev.contexts')
  const page = window as Window & { [key]?: ContextRef[] }
  try {
    const entries = (page[key] ??= [])
    for (let i = entries.length; i--;) if (!entries[i].deref()) entries.splice(i, 1)
    if (!entries.some((entry) => entry.deref() === scopeContext))
      entries.push(new WeakRef(scopeContext))
    contexts = entries
  } catch {
    // A frozen host or an unavailable WeakRef must not prevent setup.
  }
}

export function provide<T>(token: Token<T>, value: NoInfer<T>): void
export function provide<T>(token: Key, value: T): void
export function provide<T>(token: Key | Token<T>, value: T) {
  const key = typeof token === 'object' ? token.key : token
  // A null prototype also makes string keys such as "__proto__" ordinary entries.
  const parent = draftContext()
  const values = Object.create(parent?.values ?? null)
  values[key] = value
  const frame = {
    values,
    capture,
    onError: parent?.onError,
    remember: parent?.remember,
  }
  if (scopeContext(frame) !== frame) {
    const duplicate = contexts?.some((ref) => {
      const other = ref.deref()
      return other && other !== scopeContext
    })
    throw new Error(
      'BingoX: provide needs a root or component' +
        (duplicate
          ? '. [BINGO_DUPLICATE_RUNTIME] Multiple BingoX runtimes detected. Share one bingox peer, exclude the UI package from Vite optimization and restart Vite with --force after upgrading.'
          : '. Check the mount owner and duplicate bingox runtimes. After an upgrade, restart Vite with --force.'),
    )
  }
}

type Frame = NonNullable<ReturnType<typeof scopeContext>>
// Restore the parent even if a child throws. Keep tracking enabled in the reader.
function capture<T>(this: Frame, value: T): T {
  if (Array.isArray(value)) return value.map((child) => this.capture(child)) as T
  if (typeof value !== 'function') return value
  const frame = this
  return function (this: unknown, ...args: unknown[]) {
    const parent = scopeContext()
    try {
      scopeContext(frame)
      return frame.capture(value.apply(this, args))
    } finally {
      scopeContext(parent ?? null)
    }
  } as T
}

export function inject<T>(token: Token<T>): T
export function inject<T>(token: Key): T | undefined
export function inject<T>(token: Key, fallback: T): T
export function inject<T>(token: Key | Token<T>, fallback?: T): T | undefined {
  const entry = lookup(token, fallback)
  return entry instanceof Binding ? (entry.value as T) : entry
}

// Bundlers can keep events, refs and slots in a lazy route when the shell only uses context.
export {
  createRef,
  emit,
  expose,
  Slot,
  type ModelProps,
  type EventProps,
  type Ref,
  type ComponentRef,
  type WithRef,
  type Slots,
} from './component-bindings.js'
