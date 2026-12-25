/** The built-in cache supplies a signal shared by this load, independent of its readers. */
export type CacheLoader<T> = (signal?: AbortSignal) => T | PromiseLike<T>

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
  /** Stop waiting for this read. A shared load stops only when its last reader cancels. */
  signal?: AbortSignal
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
  pending?: Pending
}

type Outcome = { value: unknown } | { error: unknown }
type Completion = { complete?: (outcome: Outcome) => void }
type Pending = {
  controller: AbortController
  readers: Set<(outcome: Outcome) => void>
  shared?: Promise<unknown>
  background?: boolean
  sink: Completion
}

// A pending transport may outlive the cache. Its continuation must own only
// the detachable sink. Even the abort reason can retain the caller's stack.
function observe(work: Promise<unknown>, sink: Completion) {
  void work.then(
    (value) => sink.complete?.({ value }),
    (error) => sink.complete?.({ error }),
  )
}

function launch(load: CacheLoader<unknown>, pending: Pending) {
  const signal = pending.controller.signal
  const work = Promise.resolve().then(() => {
    signal.throwIfAborted()
    return load(signal)
  })
  observe(work, pending.sink)
}

// A transport can keep its signal indefinitely. An implicit stack on a
// router-owned reason can retain the caller's records even after settlement.
export function abortReason(message: string) {
  const reason = new DOMException(message, 'AbortError')
  Reflect.set(reason, 'stack', String(reason))
  return reason
}

// An evicted refresh has no background owner. Existing foreground readers
// still own their result and can cancel independently of a replacement entry.
function release(entry?: Entry) {
  const pending = entry?.pending
  if (!pending?.background) return
  pending.background = false
  if (pending.readers.size) return
  pending.sink.complete = undefined
  entry!.pending = undefined
  pending.controller.abort(abortReason('Route refresh discarded'))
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
      const result: unknown = options.onEvent?.(event)
      if (result) void Promise.resolve(result).catch(() => {})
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
      entries.delete(key)
      release(entry)
      emit({ type: 'evict', key })
    }
  }

  const durations = (read?: RouteCacheReadOptions) => ({
    maxAge: finiteDuration(read?.maxAge, defaultMaxAge, 'maxAge'),
    stale: finiteDuration(read?.staleWhileRevalidate, defaultStale, 'staleWhileRevalidate'),
  })

  function start(
    key: string,
    load: CacheLoader<unknown>,
    entry: Entry,
    maxAge: number,
    stale: number,
  ) {
    const pending: Pending = { controller: new AbortController(), readers: new Set(), sink: {} }
    entry.pending = pending
    pending.sink.complete = (outcome) => {
      pending.sink.complete = undefined
      entry.pending = undefined
      let event: RouteCacheEvent | undefined
      if (entries.get(key) === entry) {
        try {
          const current = now()
          if ('value' in outcome) {
            entry.value = outcome.value
            entry.hasValue = true
            entry.expires = current + maxAge
            entry.staleUntil = entry.expires + stale
            touch(key, entry)
          } else if (entry.hasValue) {
            // A failed forced refresh must not shorten an existing fresh lifetime.
            entry.staleUntil = Math.max(entry.staleUntil, current + stale)
          }
        } catch (error) {
          outcome = { error }
        }
        if (!entry.hasValue) entries.delete(key)
        event =
          'value' in outcome ? { type: 'set', key } : { type: 'error', key, error: outcome.error }
      }
      const result = 'error' in outcome && entry.hasValue ? { value: entry.value } : outcome
      for (const done of pending.readers) done(result)
      pending.readers.clear()
      if (event) emit(event)
    }
    launch(load, pending)
    return pending
  }

  function join<T>(key: string, entry: Entry, pending: Pending, signal?: AbortSignal) {
    if (!signal && pending.shared) return pending.shared as Promise<T>
    const result = new Promise<T>((resolve, reject) => {
      const done = (outcome: Outcome) => {
        signal?.removeEventListener('abort', cancel)
        if ('value' in outcome) resolve(outcome.value as T)
        else reject(outcome.error)
      }
      const cancel = () => {
        pending.readers.delete(done)
        reject(signal!.reason)
        if (pending.readers.size || pending.background) return
        // Detach before aborting. A loader's abort handler can immediately retry.
        pending.sink.complete = undefined
        entry.pending = undefined
        if (!entry.hasValue && entries.get(key) === entry) entries.delete(key)
        pending.controller.abort(signal!.reason)
      }
      pending.readers.add(done)
      signal?.addEventListener('abort', cancel, { once: true })
      if (signal?.aborted) cancel()
    })
    if (!signal) pending.shared = result
    return result
  }

  function read<T>(
    key: string,
    load: CacheLoader<T>,
    readOptions: RouteCacheReadOptions | undefined,
    force: boolean,
  ) {
    const { maxAge, stale } = durations(readOptions)
    const signal = readOptions?.signal
    if (signal?.aborted) return Promise.reject<T>(signal.reason)
    const current = now()
    let entry = entries.get(key)
    const missing = !entry
    if (!entry) {
      entry = { hasValue: false, expires: 0, staleUntil: 0 }
      entries.set(key, entry)
    } else touch(key, entry)
    if (!force && entry.hasValue && current < entry.expires) {
      emit({ type: 'hit', key })
      return Promise.resolve(entry.value as T)
    }
    const pending = entry.pending ?? start(key, load, entry, maxAge, stale)
    if (!force && entry.hasValue && current < entry.staleUntil) {
      pending.background = true
      emit({ type: 'stale', key })
      return Promise.resolve(entry.value as T)
    }
    // Observers can reenter get() or invalidate(). Publish the pending load first.
    const result = join<T>(key, entry, pending, signal)
    if (force || missing) emit({ type: force ? 'revalidate' : 'miss', key })
    if (missing) trim()
    return result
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
      entries.delete(key)
      release(entry)
      emit({ type: 'invalidate', key })
    },
    clear: () => {
      if (!entries.size) return
      // Abort callbacks can synchronously insert fresh records.
      const removed = [...entries.values()]
      entries.clear()
      for (const entry of removed) release(entry)
      emit({ type: 'clear' })
    },
    get size() {
      return entries.size
    },
  }
}
