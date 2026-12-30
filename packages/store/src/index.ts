import { createDependency, signal, type Signal } from 'bingox'
import { reactive } from './deep.js'

export { reactive, readonly, toRaw } from './deep.js'
export { snapshot } from './snapshot.js'

/** A flat record with one dependency per field. Replace nested objects instead of mutating them. */
export function createStore<T extends Record<string, unknown>>(initial: T) {
  const state = {} as T
  const fields = new Map<keyof T, Signal<T[keyof T]>>()
  const defaults = { ...initial }
  for (const key of Object.keys(defaults) as (keyof T)[]) {
    const field = signal(defaults[key])
    fields.set(key, field)
    Object.defineProperty(state, key, { enumerable: true, get: () => field.value })
  }
  function patch(values: Partial<T>) {
    // Read and validate the complete patch before notifying any subscribers.
    // A later unknown key or throwing getter must not leave a partial edit.
    const updates = (Object.keys(values) as (keyof T)[]).map((key) => {
      const field = fields.get(key)
      if (!field) throw new Error('BingoX store: unknown field ' + String(key))
      return [field, values[key] as T[keyof T]] as const
    })
    for (const [field, value] of updates) field.value = value
  }
  return { state: Object.freeze(state), patch, reset: () => patch(defaults) }
}

// The compiler emits this helper only for replaceable object/array literals.
// Keep replacements observable and preserve the canonical proxy for aliases.
export function deepSignal<T>(initial: T): Signal<T> {
  const wrap = (value: T) => (value !== null && typeof value === 'object' ? reactive(value) : value)
  const state = signal<T>(wrap(initial))
  return {
    get value() {
      return state.value
    },
    set value(next: T) {
      state.value = wrap(next)
    },
  }
}

// Explicit record-level invalidation for dense tables and other fixed-granularity consumers.
// A failed callback may already have written part of the object, so always notify in finally.
class MutableRecord<T extends object> {
  private readonly dep = createDependency()
  constructor(private readonly data: T) {}
  get value(): T {
    this.dep.track()
    return this.data
  }
  mutate(write: (data: T) => void) {
    try {
      write(this.data)
    } finally {
      this.dep.notify()
    }
  }
}

/** Subscribe once per record. Use mutate for synchronous in-place writes at any depth. */
export function mutable<T extends object>(data: T) {
  return new MutableRecord(data)
}

export { reactiveMap, reactiveSet, type ReactiveMap, type ReactiveSet } from './collections.js'
