import { expect, it, vi } from 'vitest'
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

it('cancels one reader without canceling a shared producer or retaining settled listeners', async () => {
  const cache = createRouteCache()
  const first = new AbortController()
  const second = new AbortController()
  const remove = vi.spyOn(second.signal, 'removeEventListener')
  const request = deferred<string>()
  const loader = vi.fn((_signal?: AbortSignal) => request.promise)
  const a = cache.get('item', loader, first)
  const b = cache.revalidate('item', loader, second)
  await Promise.resolve()
  expect(loader).toHaveBeenCalledOnce()
  const shared = loader.mock.calls[0][0]!
  expect(shared).not.toBe(first.signal)
  expect(shared).not.toBe(second.signal)
  const reason = new Error('left page')
  first.abort(reason)
  await expect(a).rejects.toBe(reason)
  expect(shared.aborted).toBe(false)
  request.resolve('result')
  await expect(b).resolves.toBe('result')
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  second.abort()
  expect(shared.aborted).toBe(false)
  expect(cache.peek('item')).toBe('result')
})

it('skips a canceled starter and rejects even a fresh hit for an already aborted caller', async () => {
  const cache = createRouteCache()
  const caller = new AbortController()
  const load = vi.fn(() => 'first')
  const pending = cache.get('item', load, caller)
  caller.abort('canceled')
  expect(cache.size).toBe(0)
  const next = cache.get('item', () => 'second')
  await expect(pending).rejects.toBe('canceled')
  await expect(next).resolves.toBe('second')
  await expect(cache.get('item', load, caller)).rejects.toBe('canceled')
  await expect(cache.revalidate('other', load, caller)).rejects.toBe('canceled')
  expect(load).not.toHaveBeenCalled()
  expect(cache.peek('item')).toBe('second')
  expect(cache.size).toBe(1)
})

it('detaches a last-reader cancellation before an abort handler retries and ignores late data', async () => {
  const events: RouteCacheEvent[] = []
  const cache = createRouteCache({ onEvent: (e) => events.push(e) })
  const gate = deferred<string>()
  const owner = new AbortController()
  let retry: Promise<string> | undefined
  const pending = cache.get(
    'item',
    (signal) => {
      signal!.addEventListener('abort', () => {
        retry = cache.get('item', () => 'new')
      })
      return gate.promise
    },
    owner,
  )
  await Promise.resolve()
  owner.abort('superseded')
  expect(retry).toBeDefined()
  await expect(pending).rejects.toBe('superseded')
  await expect(retry).resolves.toBe('new')
  gate.resolve('late')
  await gate.promise
  await Promise.resolve()
  expect(cache.peek('item')).toBe('new')
  expect(events.map((e) => e.type)).toEqual(['miss', 'miss', 'set', 'hit'])
})

it('keeps a no-signal reader alive across repeated cancellations and releases failures', async () => {
  const cache = createRouteCache()
  const gate = deferred<string>()
  const load = vi.fn((_signal?: AbortSignal) => gate.promise)
  const first = cache.get('item', load)
  expect(cache.get('item', load)).toBe(first)
  for (let i = 0; i < 100; i++) {
    const owner = new AbortController()
    const joined = cache.get('item', load, owner)
    owner.abort(i)
    await expect(joined).rejects.toBe(i)
  }
  expect(load).toHaveBeenCalledOnce()
  expect(load.mock.calls[0][0]?.aborted).toBe(false)
  const failure = Error('offline')
  gate.reject(failure)
  await expect(first).rejects.toBe(failure)
  expect(cache.size).toBe(0)
  await expect(cache.get('item', () => 'recovered')).resolves.toBe('recovered')
})

it('keeps stale refreshes alive independently of a reader and an aborted forced refresh', async () => {
  let time = 0
  const cache = createRouteCache({ now: () => time, maxAge: 10, staleWhileRevalidate: 10 })
  await cache.get('item', () => 'old')
  time = 12
  const gate = deferred<string>()
  const load = vi.fn((_signal?: AbortSignal) => gate.promise)
  const reader = new AbortController()
  await expect(cache.get('item', load, reader)).resolves.toBe('old')
  reader.abort()
  const writer = new AbortController()
  const update = cache.revalidate('item', load, writer)
  writer.abort('closed')
  await expect(update).rejects.toBe('closed')
  expect(load.mock.calls[0][0]?.aborted).toBe(false)
  const next = cache.revalidate('item', load)
  gate.resolve('new')
  await expect(next).resolves.toBe('new')
  expect(load).toHaveBeenCalledOnce()
  expect(cache.peek('item')).toBe('new')
})

it('preserves the remaining fresh lifetime after a forced refresh fails or is canceled', async () => {
  let time = 0
  const cache = createRouteCache({ now: () => time, maxAge: 100, staleWhileRevalidate: 0 })
  await cache.get('item', () => 'original')
  time = 5
  await expect(
    cache.revalidate('item', () => {
      throw Error('offline')
    }),
  ).resolves.toBe('original')
  const owner = new AbortController()
  const refresh = cache.revalidate('item', () => new Promise(() => {}), owner)
  await Promise.resolve()
  owner.abort('canceled')
  await expect(refresh).rejects.toBe('canceled')
  time = 99
  const next = vi.fn(() => 'new')
  await expect(cache.get('item', next)).resolves.toBe('original')
  expect(next).not.toHaveBeenCalled()
  time = 100
  await expect(cache.get('item', next)).resolves.toBe('new')
})

it.each(['clear', 'invalidate', 'evict'])(
  'keeps a replacement intact after %s and late settlement',
  async (mode) => {
    const cache = createRouteCache({ maxEntries: 1 })
    const gate = deferred<string>()
    const original = cache.get('item', () => gate.promise)
    if (mode === 'clear') cache.clear()
    else if (mode === 'invalidate') cache.invalidate('item')
    else await cache.get('other', () => 'ignored')
    await cache.get('item', () => 'new')
    gate.resolve('late')
    await expect(original).resolves.toBe('late')
    expect(cache.peek('item')).toBe('new')
    expect(cache.size).toBe(1)
  },
)

it('dispatches events after state changes and isolates rejected observer promises', async () => {
  const other = vi.fn(() => 'unexpected')
  let joined: Promise<string> | undefined
  let added: Promise<string> | undefined
  let size = -1
  const cache = createRouteCache({
    async onEvent(event) {
      if (event.type === 'miss' && event.key === 'old') joined = cache.get('old', other)
      if (event.type === 'clear') {
        size = cache.size
        added = cache.get('new', () => 'replacement')
      }
      throw Error('metrics failed')
    },
  })
  const first = cache.get('old', () => 'first')
  expect(joined).toBe(first)
  await expect(first).resolves.toBe('first')
  expect(other).not.toHaveBeenCalled()
  cache.clear()
  expect(size).toBe(0)
  await expect(added).resolves.toBe('replacement')
  expect(cache.peek('new')).toBe('replacement')
})

it.each(['clear', 'invalidate', 'evict'] as const)(
  'detaches background work on %s without abandoning a foreground reader',
  async (mode) => {
    for (const reader of ['none', 'cancel', 'finish'] as const) {
      const cache = createRouteCache({ maxAge: 0, maxEntries: 1 })
      const work = deferred<string>()
      const load = vi.fn((_signal?: AbortSignal) => work.promise)
      await cache.get('item', () => 'previous')
      await expect(cache.get('item', load)).resolves.toBe('previous')
      const signal = load.mock.calls[0][0]!
      const owner = new AbortController()
      const waiting = reader !== 'none' && cache.revalidate('item', load, { signal: owner.signal })
      if (mode === 'clear') cache.clear()
      else if (mode === 'invalidate') cache.invalidate('item')
      else await cache.get('other', () => 'other')
      expect(signal.aborted).toBe(!waiting)
      if (!waiting) expect(signal.reason).toMatchObject({ name: 'AbortError' })
      await cache.get('item', () => 'current')
      if (reader === 'cancel') {
        const reason = new Error('gone')
        const stack = reason.stack
        owner.abort(reason)
        await expect(waiting).rejects.toBe(reason)
        expect(signal.aborted).toBe(true)
        expect(signal.reason).toBe(reason)
        expect(reason.stack).toBe(stack)
      }
      work.resolve('late')
      if (reader === 'finish') await expect(waiting).resolves.toBe('late')
      await work.promise
      await Promise.resolve()
      expect(cache.peek('item')).toBe('current')
      expect(load).toHaveBeenCalledOnce()
    }
  },
)

it('removes old entries before a stale producer retries during clear', async () => {
  const cache = createRouteCache({ maxAge: 0 })
  await cache.get('item', () => 'old')
  let retry: Promise<string> | undefined
  await cache.get('item', (signal) => {
    signal!.addEventListener('abort', () => {
      retry = cache.get('item', () => 'replacement')
    })
    return new Promise<string>(() => {})
  })
  cache.clear()
  expect(retry).toBeDefined()
  await expect(retry).resolves.toBe('replacement')
  expect(cache.peek('item')).toBe('replacement')
})
