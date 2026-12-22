/** A route data producer used by the adapter-neutral cache. */
export type CacheLoader<T> = () => T | PromiseLike<T>

export type RouteCacheEvent =
  | { type: 'hit' | 'stale' | 'miss' | 'revalidate'; key: string }
  | { type: 'set' | 'error'; key: string; error?: unknown }
  | { type: 'invalidate' | 'evict'; key: string }
  | { type: 'clear'; key?: undefined }

export interface RouteCacheOptions {
  /** Clock used for expiry checks. Defaults to Date.now. */
  now?: () => number
  /** Fresh lifetime in milliseconds. Defaults to 30 seconds. */
  maxAge?: number
  /** Additional stale-while-revalidate lifetime in milliseconds. Defaults to 60 seconds. */
  staleWhileRevalidate?: number
  /** Maximum number of values retained by this cache. Defaults to unlimited. */
  maxEntries?: number
  /** Observe cache activity without changing cache behavior. */
  onEvent?: (event: RouteCacheEvent) => void
}

export interface RouteCacheReadOptions {
  maxAge?: number
  staleWhileRevalidate?: number
}

export interface RouteCache {
  /** Read a value, reusing fresh data and refreshing stale data in the background. */
  get<T>(key: string, load: CacheLoader<T>, options?: RouteCacheReadOptions): Promise<T>
  /** Force a refresh while retaining the previous value as a failure fallback. */
  revalidate<T>(key: string, load: CacheLoader<T>, options?: RouteCacheReadOptions): Promise<T>
  /** Read a cached value without starting a load. */
  peek<T = unknown>(key: string): T | undefined
  has(key: string): boolean
  invalidate(key: string): void
  clear(): void
  readonly size: number
}

type Entry = {
  value?: unknown
  hasValue: boolean
  expires: number
  staleUntil: number
  pending?: Promise<unknown>
  generation: number
}

const finiteDuration = (value: number | undefined, fallback: number, name: string) => {
  const result = value ?? fallback
  if (!Number.isFinite(result) || result < 0) throw new Error(`BingoX cache: invalid ${name}`)
  return result
}

const finiteEntries = (value: number | undefined) => {
  const result = value ?? Number.POSITIVE_INFINITY
  if (result !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(result) || result < 0))
    throw new Error('BingoX cache: invalid maxEntries')
  return result
}

/**
 * Create an in-memory cache for route data and incremental static regeneration.
 * Storage and deployment invalidation can wrap this small interface without
 * adding an adapter to the runtime or the core bundle.
 */
export function createRouteCache(options: RouteCacheOptions = {}): RouteCache {
  const now = options.now ?? Date.now
  const defaultMaxAge = finiteDuration(options.maxAge, 30_000, 'maxAge')
  const defaultStale = finiteDuration(options.staleWhileRevalidate, 60_000, 'staleWhileRevalidate')
  const maxEntries = finiteEntries(options.maxEntries)
  const entries = new Map<string, Entry>()
  const emit = (event: RouteCacheEvent) => {
    try {
      options.onEvent?.(event)
    } catch {
      // Observability must never change cache semantics.
    }
  }

  const touch = (key: string, entry: Entry) => {
    if (entries.get(key) === entry) {
      entries.delete(key)
      entries.set(key, entry)
    }
  }

  const trim = () => {
    while (entries.size > maxEntries) {
      const first = entries.entries().next().value as [string, Entry] | undefined
      if (!first) return
      const [key, entry] = first
      entry.generation++
      entries.delete(key)
      emit({ type: 'evict', key })
    }
  }

  const durations = (read?: RouteCacheReadOptions) => ({
    maxAge: finiteDuration(read?.maxAge, defaultMaxAge, 'maxAge'),
    stale: finiteDuration(read?.staleWhileRevalidate, defaultStale, 'staleWhileRevalidate'),
  })

  const start = <T>(
    key: string,
    load: CacheLoader<T>,
    entry: Entry,
    maxAge: number,
    stale: number,
  ): Promise<T> => {
    if (entry.pending) return entry.pending as Promise<T>
    const generation = entry.generation
    const request = Promise.resolve()
      .then(load)
      .then((value) => {
        if (entries.get(key) === entry && entry.generation === generation) {
          const expires = now() + maxAge
          entry.value = value
          entry.hasValue = true
          entry.expires = expires
          entry.staleUntil = expires + stale
          entry.pending = undefined
          touch(key, entry)
          emit({ type: 'set', key })
        }
        return value
      })
      .catch((error) => {
        if (entries.get(key) === entry && entry.generation === generation) {
          entry.pending = undefined
          if (!entry.hasValue) entries.delete(key)
          else {
            // Keep stale content available after a failed refresh. A positive
            // stale window also prevents a tight retry loop for ISR callers.
            const current = now()
            entry.expires = current
            entry.staleUntil = current + stale
          }
          emit({ type: 'error', key, error })
        }
        if (entry.hasValue) return entry.value as T
        throw error
      })
    entry.pending = request
    return request
  }

  function read<T>(
    key: string,
    load: CacheLoader<T>,
    readOptions: RouteCacheReadOptions | undefined,
    force: boolean,
  ) {
    const { maxAge, stale } = durations(readOptions)
    const current = now()
    let entry = entries.get(key)
    if (!entry) {
      entry = { hasValue: false, expires: 0, staleUntil: 0, generation: 0 }
      entries.set(key, entry)
      emit(force ? { type: 'revalidate', key } : { type: 'miss', key })
      trim()
    } else {
      touch(key, entry)
      if (force) emit({ type: 'revalidate', key })
    }
    if (!force && entry.hasValue && current < entry.expires) {
      emit({ type: 'hit', key })
      return Promise.resolve(entry.value as T)
    }
    if (!force && entry.hasValue && current < entry.staleUntil) {
      emit({ type: 'stale', key })
      void start(key, load, entry, maxAge, stale)
      return Promise.resolve(entry.value as T)
    }
    return start(key, load, entry, maxAge, stale)
  }

  return {
    get: (key, load, readOptions) => read(key, load, readOptions, false),
    revalidate: (key, load, readOptions) => read(key, load, readOptions, true),
    peek: <T>(key: string) => {
      const entry = entries.get(key)
      if (!entry?.hasValue) return undefined
      touch(key, entry)
      emit({ type: 'hit', key })
      return entry.value as T
    },
    has: (key) => {
      const entry = entries.get(key)
      if (!entry?.hasValue) return false
      touch(key, entry)
      return true
    },
    invalidate: (key) => {
      const entry = entries.get(key)
      if (entry) entry.generation++
      entries.delete(key)
      emit({ type: 'invalidate', key })
    },
    clear: () => {
      for (const entry of entries.values()) entry.generation++
      if (entries.size) emit({ type: 'clear' })
      entries.clear()
    },
    get size() {
      return entries.size
    },
  }
}
