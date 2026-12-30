import { createDependency, isTracking } from 'bingox'
import { reactive, toRaw } from './deep.js'

type Dependency = ReturnType<typeof createDependency>
type ObjectLike = object

const wrappers = new WeakMap<object, object>()

function unwrap<T>(value: T): T {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
    ? toRaw(value)
    : value
}

function wrap<T>(value: T): T {
  return value !== null && typeof value === 'object' ? (reactive(value as ObjectLike) as T) : value
}

function track(dep: Dependency) {
  if (isTracking()) dep.track()
}

interface CollectionRead {
  iterate: Dependency
}

/** A Map wrapper with opt-in key and iteration dependencies. */
export interface ReactiveMap<K, V> {
  readonly size: number
  get(key: K): V | undefined
  has(key: K): boolean
  set(key: K, value: V): this
  delete(key: K): boolean
  clear(): void
  keys(): IterableIterator<K>
  values(): IterableIterator<V>
  entries(): IterableIterator<[K, V]>
  [Symbol.iterator](): IterableIterator<[K, V]>
  forEach(callback: (value: V, key: K, map: ReactiveMap<K, V>) => void, thisArg?: unknown): void
}

class MapImpl<K, V> implements ReactiveMap<K, V>, CollectionRead {
  readonly source: Map<K, V>
  readonly keyDeps = new Map<K, Dependency>()
  readonly iterate = createDependency()

  constructor(source: Map<K, V>) {
    this.source = source
  }

  private key(key: K) {
    let dep = this.keyDeps.get(key)
    if (!dep) this.keyDeps.set(key, (dep = createDependency()))
    return dep
  }

  private readKey(key: K) {
    if (isTracking()) this.key(key).track()
  }

  private notifyKey(key: K) {
    const dep = this.keyDeps.get(key)
    if (!dep) return
    dep.notify()
    if (dep.empty) this.keyDeps.delete(key)
  }

  get size() {
    track(this.iterate)
    return this.source.size
  }

  get(key: K) {
    const rawKey = unwrap(key)
    this.readKey(rawKey)
    return wrap(this.source.get(rawKey))
  }

  has(key: K) {
    const rawKey = unwrap(key)
    this.readKey(rawKey)
    return this.source.has(rawKey)
  }

  set(key: K, value: V) {
    const rawKey = unwrap(key)
    const rawValue = unwrap(value)
    const had = this.source.has(rawKey)
    const previous = this.source.get(rawKey)
    if (Object.is(previous, rawValue) && had) return this
    this.source.set(rawKey, rawValue)
    this.notifyKey(rawKey)
    this.iterate.notify()
    return this
  }

  delete(key: K) {
    const rawKey = unwrap(key)
    if (!this.source.delete(rawKey)) return false
    this.notifyKey(rawKey)
    this.iterate.notify()
    return true
  }

  clear() {
    if (!this.source.size) return
    const keys = [...this.source.keys()]
    this.source.clear()
    for (const key of keys) this.notifyKey(key)
    this.iterate.notify()
  }

  keysIterator() {
    track(this.iterate)
    return this.source.keys()
  }

  valuesIterator() {
    track(this.iterate)
    const iterator = this.source.values()
    return {
      next: () => {
        const step = iterator.next()
        return step.done ? step : { done: false as const, value: wrap(step.value) }
      },
      [Symbol.iterator]() {
        return this
      },
    }
  }

  entriesIterator() {
    track(this.iterate)
    const iterator = this.source.entries()
    return {
      next: () => {
        const step = iterator.next()
        return step.done
          ? step
          : { done: false as const, value: [step.value[0], wrap(step.value[1])] as [K, V] }
      },
      [Symbol.iterator]() {
        return this
      },
    }
  }

  keys() {
    return this.keysIterator()
  }

  values() {
    return this.valuesIterator()
  }

  entries() {
    return this.entriesIterator()
  }

  [Symbol.iterator]() {
    return this.entriesIterator()
  }

  forEach(callback: (value: V, key: K, map: ReactiveMap<K, V>) => void, thisArg?: unknown) {
    track(this.iterate)
    this.source.forEach((value, key) => callback.call(thisArg, wrap(value), key, this))
  }
}

/** A Set wrapper with opt-in membership and iteration dependencies. */
export interface ReactiveSet<T> {
  readonly size: number
  has(value: T): boolean
  add(value: T): this
  delete(value: T): boolean
  clear(): void
  keys(): IterableIterator<T>
  values(): IterableIterator<T>
  entries(): IterableIterator<[T, T]>
  [Symbol.iterator](): IterableIterator<T>
  forEach(callback: (value: T, key: T, set: ReactiveSet<T>) => void, thisArg?: unknown): void
}

class SetImpl<T> implements ReactiveSet<T>, CollectionRead {
  readonly source: Set<T>
  readonly keyDeps = new Map<T, Dependency>()
  readonly iterate = createDependency()

  constructor(source: Set<T>) {
    this.source = source
  }

  private key(key: T) {
    let dep = this.keyDeps.get(key)
    if (!dep) this.keyDeps.set(key, (dep = createDependency()))
    return dep
  }

  private readKey(key: T) {
    if (isTracking()) this.key(key).track()
  }

  private notifyKey(key: T) {
    const dep = this.keyDeps.get(key)
    if (!dep) return
    dep.notify()
    if (dep.empty) this.keyDeps.delete(key)
  }

  get size() {
    track(this.iterate)
    return this.source.size
  }

  has(value: T) {
    const raw = unwrap(value)
    this.readKey(raw)
    return this.source.has(raw)
  }

  add(value: T) {
    const raw = unwrap(value)
    if (this.source.has(raw)) return this
    this.source.add(raw)
    this.notifyKey(raw)
    this.iterate.notify()
    return this
  }

  delete(value: T) {
    const raw = unwrap(value)
    if (!this.source.delete(raw)) return false
    this.notifyKey(raw)
    this.iterate.notify()
    return true
  }

  clear() {
    if (!this.source.size) return
    const values = [...this.source.keys()]
    this.source.clear()
    for (const value of values) this.notifyKey(value)
    this.iterate.notify()
  }

  values() {
    track(this.iterate)
    const iterator = this.source.values()
    return {
      next: () => {
        const step = iterator.next()
        return step.done ? step : { done: false as const, value: wrap(step.value) }
      },
      [Symbol.iterator]() {
        return this
      },
    }
  }

  keys() {
    return this.values()
  }

  entries() {
    track(this.iterate)
    const iterator = this.source.values()
    return {
      next: () => {
        const step = iterator.next()
        return step.done
          ? step
          : { done: false as const, value: [wrap(step.value), wrap(step.value)] as [T, T] }
      },
      [Symbol.iterator]() {
        return this
      },
    }
  }

  [Symbol.iterator]() {
    return this.values()
  }

  forEach(callback: (value: T, key: T, set: ReactiveSet<T>) => void, thisArg?: unknown) {
    track(this.iterate)
    this.source.forEach((value) => {
      const wrapped = wrap(value)
      callback.call(thisArg, wrapped, wrapped, this)
    })
  }
}

/** Wrap a Map in an opt-in reactive collection. The default deep proxy leaves Maps untouched. */
export function reactiveMap<K, V>(source = new Map<K, V>()): ReactiveMap<K, V> {
  const existing = wrappers.get(source)
  if (existing) return existing as ReactiveMap<K, V>
  const wrapper = new MapImpl(source)
  wrappers.set(source, wrapper)
  return wrapper
}

/** Wrap a Set in an opt-in reactive collection. The default deep proxy leaves Sets untouched. */
export function reactiveSet<T>(source = new Set<T>()): ReactiveSet<T> {
  const existing = wrappers.get(source)
  if (existing) return existing as ReactiveSet<T>
  const wrapper = new SetImpl(source)
  wrappers.set(source, wrapper)
  return wrapper
}

// Use the wrapper cache so a snapshot-only bundle can omit the adapter classes.
// Reading a descriptor avoids invoking an unrelated record's "source" getter.
export function collectionSource(value: object): object {
  const source = Object.getOwnPropertyDescriptor(value, 'source')?.value
  return wrappers.get(source) === value ? source : value
}
