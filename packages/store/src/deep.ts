import { Dependency, createDependency, isTracking, untrack } from 'bingox'

type Key = string | symbol
type Dep = ReturnType<typeof createDependency>

const proxies = new WeakMap<object, object>()
const proxyTargets = new WeakMap<object, object>()
const readonlyProxies = new WeakMap<object, object>()
const readonlyTargets = new WeakMap<object, object>()
// Only proxy traps know this key. Never write a marker to user data.
export const RAW = Symbol()

/** Return the original object behind a reactive or readonly proxy. */
export function toRaw<T>(value: T): T {
  let current = value
  while (current && (typeof current === 'object' || typeof current === 'function')) {
    const target = proxyTargets.get(current as object) ?? readonlyTargets.get(current as object)
    if (!target || target === current) break
    current = target as T
  }
  return current
}

function raw(value: object) {
  return toRaw(value)
}

function proxyable(value: object) {
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype || Array.isArray(value)
}

// Avoid subscribing a writer to implicit length/index reads made by native mutators.
const mutators = new Map<Function, Function>()
for (const method of [
  Array.prototype.push,
  Array.prototype.pop,
  Array.prototype.shift,
  Array.prototype.unshift,
  Array.prototype.splice,
]) {
  mutators.set(method, function (this: unknown, ...args: unknown[]) {
    return untrack(() => Reflect.apply(method, this, args))
  })
}

function indexFrom(key: Key, min: number, max: number) {
  if (typeof key !== 'string') return false
  const n = Number(key)
  return Number.isInteger(n) && n >= min && n < max && String(n) === key
}

// The first entry can act as its own lookup table. Promote it to a map only
// when two different keys need concurrent subscriptions of the same kind.
class Entry extends Dependency {
  // Set before publishing the entry in a table.
  protected override first: Dependency['first'] = undefined
  key!: Key
  get(key: Key) {
    return this.key === key ? this : undefined
  }
}

type Table = Map<Key, Dep> | Entry

// Allocate only for objects with several read keys, enumeration or membership subscriptions.
class Fields extends Entry {
  values?: Table
  present?: Table
  shape?: Dep
  private budget = 32
  declare private deleted?: Key[]

  // Unbounded, changing queries (even for missing properties) must not grow the maps forever.
  watch(kind: 'values' | 'present', key: Key) {
    let map = this[kind]
    if (!map) {
      // The secondary values slot lives on the fields table itself. Keep
      // membership independent, even if it was the first operation on this object.
      const entry = kind === 'values' ? this : new Entry()
      entry.key = key
      this[kind] = entry
      entry.track()
      return
    }
    if (map instanceof Entry) {
      if (map.key === key || map.empty) {
        map.key = key
        map.track()
        return
      }
      const first = map
      this[kind] = map = new Map<Key, Dep>()
      map.set(first.key, first)
    }
    let dep = map.get(key)
    if (!dep) {
      if (--this.budget === 0) {
        for (const fields of [this.values, this.present]) {
          if (!(fields instanceof Map)) continue
          for (const [name, slot] of fields) if (slot.empty) fields.delete(name)
        }
        this.budget = Math.max(32, this.size)
      }
      map.set(key, (dep = createDependency()))
    }
    dep.track()
  }

  get size() {
    return (
      (this.values instanceof Entry ? 1 : (this.values?.size ?? 0)) +
      (this.present instanceof Entry ? 1 : (this.present?.size ?? 0))
    )
  }

  forget(key: Key) {
    if (
      !(this.values instanceof Map && this.values.has(key)) &&
      !(this.present instanceof Map && this.present.has(key))
    )
      return
    if (!this.deleted) {
      this.deleted = []
      // Subscribers may still read a missing field, so wait for reconciliation.
      queueMicrotask(() => {
        for (const deleted of this.deleted!) {
          if (this.values instanceof Map && this.values.get(deleted)?.empty)
            this.values.delete(deleted)
          if (this.present instanceof Map && this.present.get(deleted)?.empty)
            this.present.delete(deleted)
        }
        this.deleted = undefined
      })
    }
    this.deleted.push(key)
  }
}

// The handler itself is the first subscription. Dirty computed values unlink
// immediately, so their old paths cannot pin a cached child through this slot.
export class Handler extends Dependency implements ProxyHandler<object> {
  // Reserve cache slots as part of the handler's initial shape. One class instance
  // owns the primary subscription and its most recently wrapped child.
  protected override first: Dependency['first'] = undefined
  private field?: Key
  declare private fields?: Fields
  private child?: object
  private wrapped?: object

  private watchOther(key: Key) {
    if (this.empty && !this.fields?.values?.get(key)) {
      if (this.child) this.child = this.wrapped = undefined
      this.field = key
      this.track()
    } else {
      const fields = (this.fields ??= new Fields())
      fields.watch('values', key)
    }
  }

  private trigger(key: Key) {
    if (this.field === key) {
      if (this.child) this.child = this.wrapped = undefined
      this.notify()
    } else this.fields?.values?.get(key)?.notify()
  }

  get(target: object, key: Key, receiver: object) {
    if (key === RAW)
      return receiver === proxies.get(target) ? target : receiver === proxies ? this : undefined
    // An accessor can read other fields. Check the cache only after it returns.
    const value = Reflect.get(target, key, receiver)
    if (this.child && this.field === key && this.child === value && Object.isExtensible(target)) {
      this.track()
      return this.wrapped
    }
    if (
      typeof value === 'function' &&
      Array.isArray(target) &&
      mutators.has(value) &&
      !Object.hasOwn(target, key)
    )
      return mutators.get(value)
    // A known primary field can let track() handle an absent observer directly.
    if (this.field === key) this.track()
    else if (isTracking()) {
      if (this.field === undefined) {
        this.field = key
        this.track()
      } else this.watchOther(key)
    }
    if (value === null || typeof value !== 'object') return value
    // A proxy must return the exact value of a non-configurable, read-only own property.
    const desc = Object.getOwnPropertyDescriptor(target, key)
    if (desc?.writable === false && !desc.configurable) return value
    const wrapped = reactive(value)
    // Seed the two reserved slots on the first tracked read. A subsequent
    // pass over the data can reuse them without a second descriptor query.
    if (this.field === key && desc?.configurable && desc.writable !== undefined) {
      this.child = value
      this.wrapped = wrapped
    }
    return wrapped
  }

  defineProperty(target: object, key: Key, desc: PropertyDescriptor) {
    if (this.field === key) this.child = this.wrapped = undefined
    return Reflect.defineProperty(target, key, desc)
  }

  has(target: object, key: Key) {
    if (key === RAW) return true
    if (isTracking()) {
      const fields = (this.fields ??= new Fields())
      fields.watch('present', key)
    }
    return Reflect.has(target, key)
  }

  ownKeys(target: object) {
    if (isTracking()) {
      const fields = (this.fields ??= new Fields())
      ;(fields.shape ??= createDependency()).track()
    }
    return Reflect.ownKeys(target)
  }

  set(target: object, key: Key, input: unknown, receiver: object) {
    const value = input !== null && typeof input === 'object' ? raw(input) : input
    if (receiver !== proxies.get(target)) return Reflect.set(target, key, value, receiver)
    const desc = Object.getOwnPropertyDescriptor(target, key)
    // No getter, setter, length growth or new key on this path.
    if (desc?.writable && key !== 'length') {
      const old = desc.value
      if (Object.is(old !== null && typeof old === 'object' ? raw(old) : old, value)) return true
      if (!Reflect.set(target, key, value)) return false
      this.trigger(key)
      return true
    }
    return this.writeOther(target, key, value, receiver, desc)
  }

  private writeOther(
    target: object,
    key: Key,
    value: unknown,
    receiver: object,
    desc?: PropertyDescriptor,
  ) {
    const length = Array.isArray(target) ? target.length : -1
    const ok = Reflect.set(target, key, value, receiver)
    if (length >= 0) {
      const next = (target as unknown[]).length
      if (next !== length) {
        this.trigger('length')
        if (next < length) this.truncate(next, length)
      }
      if (key === 'length') return ok
    }
    if (!ok) return false
    const added = !desc && Object.hasOwn(target, key)
    const old = desc?.value
    if (
      added ||
      desc?.set ||
      !Object.is(old !== null && typeof old === 'object' ? raw(old) : old, value)
    )
      this.trigger(key)
    if (added) {
      this.fields?.present?.get(key)?.notify()
      this.fields?.shape?.notify()
    }
    return true
  }

  deleteProperty(target: object, key: Key) {
    const had = Object.hasOwn(target, key)
    if (!Reflect.deleteProperty(target, key)) return false
    if (had) {
      this.trigger(key)
      const fields = this.fields
      fields?.present?.get(key)?.notify()
      fields?.shape?.notify()
      fields?.forget(key)
    }
    return true
  }

  private truncate(length: number, oldLength: number) {
    // Assigning array.length skips the proxy's deleteProperty trap. Visit only tracked indices.
    if (this.field !== undefined && indexFrom(this.field, length, oldLength))
      this.trigger(this.field)
    const fields = this.fields
    if (!fields) return
    fields.shape?.notify()
    // Repeated pop/splice must not rescan all the remaining indices on every call.
    if (oldLength - length < fields.size) {
      for (let i = length; i < oldLength; i++) {
        const key = String(i)
        fields.values?.get(key)?.notify()
        fields.present?.get(key)?.notify()
        fields.forget(key)
      }
      return
    }
    for (const map of [fields.values, fields.present]) {
      if (!map) continue
      if (map instanceof Entry) {
        if (indexFrom(map.key, length, oldLength)) map.notify()
        continue
      }
      for (const [key, dep] of map) {
        if (indexFrom(key, length, oldLength)) {
          dep.notify()
          fields.forget(key)
        }
      }
    }
  }
}

/** Lazily observe plain data. Native objects and class instances retain their original receivers. */
export function reactive<T extends object>(value: T): T {
  return (proxies.get(value) as T | undefined) ?? wrap(value)
}

function wrap<T extends object>(value: T): T {
  if (raw(value) !== value) return value
  if (!proxyable(value)) return value
  const proxy = new Proxy(value, new Handler()) as T
  proxies.set(value, proxy)
  proxyTargets.set(proxy, value)
  return proxy
}

// Internal access for the optional debug entry. No debug state or extra traps on hot paths.
export function handlerOf(value: unknown): Handler | undefined {
  if (!value || typeof value !== 'object' || raw(value) === value) return
  const handler = Reflect.get(value, RAW, proxies)
  if (handler instanceof Handler) return handler
}

class ReadonlyHandler implements ProxyHandler<object> {
  get(target: object, key: Key, receiver: object) {
    if (key === RAW) return receiver === readonlyProxies.get(target) ? target : undefined
    const value = Reflect.get(target, key, receiver)
    if (value === null || typeof value !== 'object') return value
    const desc = Object.getOwnPropertyDescriptor(target, key)
    // A proxy must return the exact value of a non-configurable read-only
    // property. Accessors without a getter have the same invariant.
    if (
      desc &&
      !desc.configurable &&
      ((desc.writable === false && 'value' in desc) || ('get' in desc && !desc.get))
    )
      return value
    return readonly(value)
  }

  set(target: object, key: Key, value: unknown) {
    const desc = Object.getOwnPropertyDescriptor(target, key)
    if (
      desc &&
      !desc.configurable &&
      ((desc.writable === false && !Object.is(desc.value, value)) || ('set' in desc && !desc.set))
    )
      return false
    return true
  }

  defineProperty(target: object, key: Key, desc: PropertyDescriptor) {
    const current = Object.getOwnPropertyDescriptor(target, key)
    if (current && !current.configurable) {
      if (desc.configurable || desc.enumerable !== current.enumerable) return false
      if ('get' in desc && desc.get !== current.get) return false
      if ('set' in desc && desc.set !== current.set) return false
      if ('value' in desc && !current.writable && !Object.is(desc.value, current.value))
        return false
      if ('writable' in desc && current.writable !== desc.writable) return false
    }
    return true
  }

  deleteProperty(target: object, key: Key) {
    return Object.getOwnPropertyDescriptor(target, key)?.configurable !== false
  }
}

/** Create a deeply readonly view without mutating the source object. */
export function readonly<T extends object>(value: T): Readonly<T> {
  // Preserve the tracking mode of an existing readonly view. Re-normalizing
  // through toRaw here would turn readonly(reactive(raw)) into a detached
  // readonly(raw) view on the second call.
  if (value && typeof value === 'object' && readonlyTargets.has(value as object))
    return value as Readonly<T>
  const source = toRaw(value)
  const target = proxies.get(source as object) === value ? value : source
  if (!target || typeof target !== 'object' || !proxyable(target as object)) return value
  const existing = readonlyProxies.get(target as object)
  if (existing) return existing as Readonly<T>
  const proxy = new Proxy(target as object, new ReadonlyHandler()) as Readonly<T>
  readonlyProxies.set(target as object, proxy)
  readonlyTargets.set(proxy, target as object)
  return proxy
}
