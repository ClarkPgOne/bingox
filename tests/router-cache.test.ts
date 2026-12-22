import { expect, it } from 'vitest'
import { createRouteCache, type RouteCacheEvent } from '@bingox/router'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

it('reuses fresh values and refreshes after the fresh lifetime', async () => {
  let time = 0
  let calls = 0
  const cache = createRouteCache({ now: () => time, maxAge: 10, staleWhileRevalidate: 20 })
  const load = () => ++calls

  expect(await cache.get('item', load)).toBe(1)
  expect(await cache.get('item', load)).toBe(1)
  expect(calls).toBe(1)

  time = 31
  expect(await cache.get('item', load)).toBe(2)
  expect(calls).toBe(2)
})

it('serves stale data while one background refresh runs', async () => {
  let time = 0
  let calls = 0
  const cache = createRouteCache({ now: () => time, maxAge: 10, staleWhileRevalidate: 20 })
  expect(await cache.get('item', () => 'old')).toBe('old')
  time = 11
  const refresh = deferred<string>()

  expect(
    await cache.get('item', () => {
      calls++
      return refresh.promise
    }),
  ).toBe('old')
  expect(
    await cache.get('item', () => {
      calls++
      return refresh.promise
    }),
  ).toBe('old')
  expect(calls).toBe(1)
  refresh.resolve('new')
  await Promise.resolve()
  await Promise.resolve()
  expect(cache.peek('item')).toBe('new')
})

it('keeps stale content when a refresh fails', async () => {
  let time = 0
  const cache = createRouteCache({ now: () => time, maxAge: 10, staleWhileRevalidate: 20 })
  expect(await cache.get('item', () => 'old')).toBe('old')
  time = 11
  const failure = new Error('offline')
  expect(await cache.revalidate('item', () => Promise.reject(failure))).toBe('old')
  expect(cache.has('item')).toBe(true)
  expect(cache.peek('item')).toBe('old')
})

it('does not publish a result after invalidation', async () => {
  const cache = createRouteCache({ maxAge: 100 })
  const pending = deferred<string>()
  const request = cache.get('item', () => pending.promise)
  cache.invalidate('item')
  pending.resolve('late')

  await expect(request).resolves.toBe('late')
  expect(cache.has('item')).toBe(false)
  expect(cache.peek('item')).toBeUndefined()
})

it('clear drops all entries and rejects invalid durations', () => {
  const cache = createRouteCache()
  expect(() => createRouteCache({ maxAge: -1 })).toThrow(/invalid maxAge/)
  expect(() => createRouteCache({ staleWhileRevalidate: Number.POSITIVE_INFINITY })).toThrow(
    /invalid staleWhileRevalidate/,
  )
  cache.get('one', () => 1)
  cache.get('two', () => 2)
  expect(cache.size).toBe(2)
  cache.clear()
  expect(cache.size).toBe(0)
})

it('bounds entries with LRU eviction and reports cache activity', async () => {
  const events: RouteCacheEvent[] = []
  const cache = createRouteCache({ maxEntries: 2, onEvent: (event) => events.push(event) })

  await cache.get('a', () => 'A')
  await cache.get('b', () => 'B')
  expect(cache.peek('a')).toBe('A')
  await cache.get('c', () => 'C')

  expect(cache.size).toBe(2)
  expect(cache.has('a')).toBe(true)
  expect(cache.has('b')).toBe(false)
  expect(cache.peek('c')).toBe('C')
  expect(events).toContainEqual({ type: 'evict', key: 'b' })
  expect(events).toContainEqual({ type: 'miss', key: 'a' })
  expect(events).toContainEqual({ type: 'hit', key: 'a' })
  expect(events).toContainEqual({ type: 'set', key: 'c' })

  cache.invalidate('a')
  expect(events).toContainEqual({ type: 'invalidate', key: 'a' })
  cache.clear()
  expect(events).toContainEqual({ type: 'clear' })
})

it('rejects invalid cache bounds and isolates observer failures', async () => {
  expect(() => createRouteCache({ maxEntries: -1 })).toThrow(/invalid maxEntries/)
  expect(() => createRouteCache({ maxEntries: 1.5 })).toThrow(/invalid maxEntries/)

  const cache = createRouteCache({
    maxEntries: 0,
    onEvent: () => {
      throw new Error('observer')
    },
  })
  await expect(cache.get('item', () => 1)).resolves.toBe(1)
  expect(cache.size).toBe(0)
})
