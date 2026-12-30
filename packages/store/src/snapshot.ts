import { untrack } from 'bingox'
import { collectionSource } from './collections.js'
import { toRaw } from './deep.js'

/**
 * Copy form data without tracking reads. Supports plain records, arrays, maps, sets,
 * dates, regular expressions, ArrayBuffers and their views. Collection wrappers
 * become native maps and sets. Requires structuredClone and rejects unsupported data.
 */
export function snapshot<T>(value: T): T {
  const seen = new WeakMap<object, object>()

  function unwrap(input: unknown): unknown {
    if (input === null || typeof input !== 'object') return input
    // Key by the original, so a raw value and all its views share one copy.
    const source = collectionSource(toRaw(input))
    const previous = seen.get(source)
    if (previous) return previous

    const proto = Object.getPrototypeOf(source)
    if (Array.isArray(source) || proto === null || proto === Object.prototype) {
      const record = Array.isArray(source) ? new Array(source.length) : {}
      seen.set(source, record)
      for (const key of Object.keys(source)) {
        // A preceding getter can delete a later key. Define even "__proto__" as data.
        if (Object.hasOwn(source, key))
          Object.defineProperty(record, key, {
            enumerable: true,
            value: unwrap(Reflect.get(source, key)),
          })
      }
      return record
    }

    // The platform can return built-ins from a different realm.
    const tag = Object.prototype.toString.call(source)
    // A native collection can distinguish a raw object and its proxy. Do not
    // silently discard data if both would become the same key after unwrapping.
    if (tag === '[object Map]') {
      const map = new Map()
      seen.set(source, map)
      Map.prototype.forEach.call(source, (item, key) => {
        const copy = unwrap(key)
        if (map.has(copy))
          throw new DOMException('BingoX snapshot: duplicate unwrapped map key', 'DataCloneError')
        map.set(copy, unwrap(item))
      })
      return map
    }
    if (tag === '[object Set]') {
      const set = new Set()
      seen.set(source, set)
      Set.prototype.forEach.call(source, (item) => {
        const copy = unwrap(item)
        if (set.has(copy))
          throw new DOMException('BingoX snapshot: duplicate unwrapped set item', 'DataCloneError')
        set.add(copy)
      })
      return set
    }

    // Let one native clone preserve shared backing buffers across all views.
    // SharedArrayBuffer would still share mutable bytes with the source.
    if (
      tag === '[object Date]' ||
      tag === '[object RegExp]' ||
      tag === '[object ArrayBuffer]' ||
      (ArrayBuffer.isView(source) &&
        Object.prototype.toString.call(source.buffer) === '[object ArrayBuffer]')
    )
      return source
    throw new DOMException('BingoX snapshot: unsupported data type', 'DataCloneError')
  }

  return untrack(() => structuredClone(unwrap(value)) as T)
}
