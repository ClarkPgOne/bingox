import { afterEach, expect, it } from 'vitest'
import { createRoot, effect } from 'bingox'
import {
  createRouteCache,
  createRouter,
  layout,
  route,
  type RouterOptions,
  type RouteTree,
} from '@bingox/router'

const disposers: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  history.replaceState(null, '', '/')
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function mount(routes: RouteTree, options?: RouterOptions) {
  return createRoot((dispose) => {
    disposers.push(dispose)
    const router = createRouter(routes, options)
    const view = router.View()
    const rendered: unknown[] = []
    effect(() => rendered.push(view()))
    return { router, rendered, dispose }
  })
}

it('passes route params, query and an abort signal to a page loader', async () => {
  history.replaceState(null, '', '#/item/blue?tab=details')
  let context: Parameters<NonNullable<ReturnType<typeof route>['load']>>[0] | undefined
  const { router } = mount({
    '/item/:id': route(
      ({ data }) => String(data),
      (value) => {
        context = value
        return { id: value.params.id, tab: value.query.get('tab') }
      },
    ),
  })

  await expect(router.ready).resolves.toBe(true)
  expect(router.data).toEqual({ id: 'blue', tab: 'details' })
  expect(context?.params.id).toBe('blue')
  expect(context?.query.get('tab')).toBe('details')
  expect(context?.signal.aborted).toBe(false)
})

it('runs nested layout and page loaders from the outside inward', async () => {
  history.replaceState(null, '', '#/team/acme/item/7')
  const seen: unknown[] = []
  const { router } = mount({
    '/team/:team': layout(
      ({ children, data }) => String(data) + children(),
      {
        '/item/:id': route(
          ({ data }) => String(data),
          ({ params, parent, parents }) => {
            seen.push({ params, parent, parents })
            return `${(parent as { team: string }).team}:${params.id}`
          },
        ),
      },
      ({ params }) => ({ team: params.team }),
    ),
  })

  await expect(router.ready).resolves.toBe(true)
  expect(router.data).toBe('acme:7')
  expect(seen).toEqual([
    {
      params: { team: 'acme', id: '7' },
      parent: { team: 'acme' },
      parents: [{ team: 'acme' }],
    },
  ])
})

it.each(['hash', 'history'] as const)(
  'aborts a stale %s loader and never publishes its result',
  async (mode) => {
    if (mode === 'history') history.replaceState(null, '', '/')
    const slow = deferred<string>()
    let signal!: AbortSignal
    const { router } = mount(
      {
        '/': () => 'Home',
        '/slow': route(
          ({ data }) => String(data),
          (context) => {
            signal = context.signal
            return slow.promise
          },
        ),
        '/fast': () => 'Fast',
      },
      { mode },
    )

    const old = router.navigate('/slow')
    expect(router.dataPending).toBe(true)
    const next = router.navigate('/fast')
    expect(signal.aborted).toBe(true)
    await expect(old).resolves.toBe(false)
    expect(next).toBe(true)
    slow.resolve('stale')
    await Promise.resolve()
    expect(router.path).toBe('/fast')
    expect(router.data).toBeUndefined()
  },
)

it('aborts active loaders when the router is disposed', async () => {
  const slow = deferred<string>()
  let signal!: AbortSignal
  const mounted = mount({
    '/': () => 'Home',
    '/slow': route(
      () => 'Slow',
      (context) => ((signal = context.signal), slow.promise),
    ),
  })
  const navigation = mounted.router.navigate('/slow')
  mounted.dispose()
  expect(signal.aborted).toBe(true)
  await expect(navigation).resolves.toBe(false)
})

it('exposes loader errors and keeps the previous route and URL', async () => {
  const failure = new Error('load failed')
  const { router } = mount({
    '/': () => 'Home',
    '/broken': route(
      () => 'Broken',
      () => Promise.reject(failure),
    ),
  })

  await expect(router.navigate('/broken')).rejects.toBe(failure)
  expect(router.path).toBe('/')
  expect(location.hash).toBe('')
  expect(router.dataError).toBe(failure)
  expect(router.dataPending).toBe(false)
})

it('restores the initial server payload without rerunning its loaders', async () => {
  history.replaceState(null, '', '#/item/7')
  let calls = 0
  const { router } = mount(
    {
      '/item/:id': route(
        ({ data }) => String(data),
        () => {
          calls++
          return 'client'
        },
      ),
    },
    {
      loaderData: {
        version: 1,
        url: '/item/7',
        layouts: [],
        data: 'server',
      },
    },
  )

  await expect(router.ready).resolves.toBe(true)
  expect(calls).toBe(0)
  expect(router.data).toBe('server')
})

it('consumes a mismatched handoff once before later navigation', async () => {
  history.replaceState(null, '', '#/other')
  let calls = 0
  const { router } = mount(
    {
      '/other': () => 'Other',
      '/item': route(
        ({ data }) => String(data),
        () => {
          calls++
          return 'client'
        },
      ),
    },
    { loaderData: { version: 1, url: '/item', layouts: [], data: 'server' } },
  )

  await expect(router.ready).resolves.toBe(true)
  expect(router.navigate('/item')).toBe(true)
  expect(calls).toBe(1)
  expect(router.data).toBe('client')
})

it('preloads nested route metadata once and deduplicates concurrent requests', async () => {
  const release = deferred<void>()
  const calls: string[] = []
  const { router } = mount({
    '/': () => 'Home',
    '/team': layout(
      ({ children }) => children(),
      {
        '/item': route(() => 'Item', undefined, {
          preload: () => (calls.push('page'), release.promise),
        }),
      },
      undefined,
      { preload: () => (calls.push('layout'), release.promise) },
    ),
  })

  const first = router.preload('/team/item')
  const second = router.preload('/team/item')
  expect(second).toBe(first)
  await Promise.resolve()
  expect(calls.sort()).toEqual(['layout', 'page'])
  release.resolve()
  await expect(first).resolves.toBe(true)
  await expect(router.preload('/team/item')).resolves.toBe(true)
  expect(calls).toHaveLength(2)
})

it('returns false for an unmatched route without invoking preload metadata', async () => {
  let calls = 0
  const { router } = mount({
    '/': () => 'Home',
    '/item': route(() => 'Item', undefined, { preload: () => calls++ }),
  })

  await expect(router.preload('/missing')).resolves.toBe(false)
  expect(calls).toBe(0)
})

it('removes a failed preload so the next request can retry', async () => {
  const failure = new Error('preload failed')
  let attempts = 0
  const { router } = mount({
    '/': () => 'Home',
    '/retry': route(() => 'Retry', undefined, {
      preload: () => {
        attempts++
        return attempts === 1 ? Promise.reject(failure) : undefined
      },
    }),
  })

  await expect(router.preload('/retry')).rejects.toBe(failure)
  await expect(router.preload('/retry')).resolves.toBe(true)
  expect(attempts).toBe(2)
})

it('prefetches internal links on pointer intent without navigating', async () => {
  let calls = 0
  const { router } = mount(
    {
      '/': () => 'Home',
      '/reports': route(() => 'Reports', undefined, { preload: () => calls++ }),
    },
    { prefetch: true },
  )
  const link = document.createElement('a')
  link.href = '#/reports'
  document.body.append(link)
  link.dispatchEvent(new Event('pointerover', { bubbles: true }))
  await Promise.resolve()
  await Promise.resolve()
  expect(calls).toBe(1)
  expect(router.path).toBe('/')
  link.remove()
})

it('exposes prefetch as a deduplicated alias for preload', async () => {
  let calls = 0
  const { router } = mount({
    '/': () => 'Home',
    '/reports': route(() => 'Reports', undefined, { preload: () => calls++ }),
  })
  const first = router.prefetch('/reports')
  const second = router.preload('/reports')
  expect(second).toBe(first)
  await expect(first).resolves.toBe(true)
  expect(calls).toBe(1)
})

it('shares route loader data through a configured cache and honors invalidation', async () => {
  let calls = 0
  const cache = createRouteCache({ maxAge: 60_000 })
  const mounted = mount(
    {
      '/': () => 'Home',
      '/item/:id': route(
        ({ data }) => String(data),
        ({ params }) => `${params.id}:${++calls}`,
        { cache: { key: ({ params }) => `item:${params.id}` } },
      ),
    },
    { cache },
  )

  await expect(mounted.router.navigate('/item/a')).resolves.toBe(true)
  expect(mounted.router.data).toBe('a:1')
  expect(mounted.router.navigate('/')).toBe(true)
  await expect(mounted.router.navigate('/item/a')).resolves.toBe(true)
  expect(mounted.router.data).toBe('a:1')
  expect(calls).toBe(1)

  cache.invalidate('item:a')
  expect(mounted.router.navigate('/')).toBe(true)
  await expect(mounted.router.navigate('/item/a')).resolves.toBe(true)
  expect(mounted.router.data).toBe('a:2')
  expect(calls).toBe(2)
})

it('returns stale route data while refreshing it in the background', async () => {
  let now = 0
  let calls = 0
  const cache = createRouteCache({ now: () => now, maxAge: 10, staleWhileRevalidate: 40 })
  const mounted = mount(
    {
      '/': () => 'Home',
      '/report': route(
        ({ data }) => String(data),
        () => `report:${++calls}`,
        { cache: { key: 'report' } },
      ),
    },
    { cache },
  )

  await expect(mounted.router.navigate('/report')).resolves.toBe(true)
  expect(mounted.router.navigate('/')).toBe(true)
  now = 20
  await expect(mounted.router.navigate('/report')).resolves.toBe(true)
  expect(mounted.router.data).toBe('report:1')
  await Promise.resolve()
  await Promise.resolve()
  expect(calls).toBe(2)

  expect(mounted.router.navigate('/')).toBe(true)
  await expect(mounted.router.navigate('/report')).resolves.toBe(true)
  expect(mounted.router.data).toBe('report:2')
})

it('caches layout loaders independently from their child page loaders', async () => {
  let layoutCalls = 0
  let pageCalls = 0
  const cache = createRouteCache()
  const mounted = mount(
    {
      '/': () => 'Home',
      '/team': layout(
        ({ data, children }) => `${String(data)}:${children()}`,
        {
          '/item': route(
            () => 'Item',
            () => `page:${++pageCalls}`,
            { cache: { key: 'page' } },
          ),
        },
        () => `team:${++layoutCalls}`,
        { cache: { key: 'team' } },
      ),
    },
    { cache },
  )

  await expect(mounted.router.navigate('/team/item')).resolves.toBe(true)
  expect(layoutCalls).toBe(1)
  expect(pageCalls).toBe(1)
  expect(mounted.router.navigate('/')).toBe(true)
  await expect(mounted.router.navigate('/team/item')).resolves.toBe(true)
  expect(layoutCalls).toBe(1)
  expect(pageCalls).toBe(1)
})

it('does not publish a canceled cached loader result', async () => {
  const slow = deferred<string>()
  let signal!: AbortSignal
  const cache = createRouteCache()
  const mounted = mount(
    {
      '/': () => 'Home',
      '/slow': route(
        ({ data }) => String(data),
        (context) => {
          signal = context.signal
          return slow.promise
        },
        { cache: { key: 'slow' } },
      ),
      '/fast': () => 'Fast',
    },
    { cache },
  )

  const old = mounted.router.navigate('/slow')
  await Promise.resolve()
  await Promise.resolve()
  const next = mounted.router.navigate('/fast')
  expect(signal.aborted).toBe(true)
  await expect(old).resolves.toBe(false)
  expect(next).toBe(true)
  slow.resolve('stale')
  await Promise.resolve()
  expect(mounted.router.path).toBe('/fast')
  expect(cache.has('slow')).toBe(false)
})
