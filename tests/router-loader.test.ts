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

it('does not let an unguarded pending loader overwrite an intervening browser URL', async () => {
  const work = deferred<string>()
  const { router } = mount({
    '/': () => 'Home',
    '/slow': route(
      () => 'Slow',
      () => work.promise,
    ),
    '/other': () => 'Other',
  })
  const pending = router.navigate('/slow')
  history.replaceState(null, '', '#/other')
  work.resolve('stale')
  await expect(pending).resolves.toBe(false)
  expect(location.hash).toBe('#/other')
  expect(router.pending).toBe(false)
  expect(router.dataPending).toBe(false)
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  expect(router.url).toBe('/other')
})

it('clears pending state when a loader starts a newer synchronous navigation', async () => {
  const work = deferred<string>()
  const { router } = mount({
    '/': () => 'Home',
    '/slow': route(
      () => 'Slow',
      () => {
        router.navigate('/other')
        return work.promise
      },
    ),
    '/other': () => 'Other',
  })
  const pending = router.navigate('/slow')
  expect(router.url).toBe('/other')
  expect(router.pending).toBe(false)
  expect(router.dataPending).toBe(false)
  await expect(pending).resolves.toBe(false)
  await expect(router.ready).resolves.toBe(true)
  work.reject(new Error('late rejection'))
})

it('keeps a newer navigation started synchronously by a location listener', async () => {
  const { router } = mount(
    {
      '/': () => 'Home',
      '/a': () => 'First',
      '/b': () => 'Second',
    },
    { mode: 'history' },
  )
  window.addEventListener('bingox:location', () => router.navigate('/b'), { once: true })
  expect(router.navigate('/a')).toBe(false)
  expect(location.pathname).toBe('/b')
  expect(router.url).toBe('/b')
  await expect(router.ready).resolves.toBe(true)
})

it('discards the previous data when the browser leaves the application base', async () => {
  history.replaceState(null, '', '/shop/')
  const { router } = mount(
    {
      '/': route(
        () => 'Home',
        () => 'account',
      ),
    },
    { mode: 'history', base: '/shop' },
  )
  expect(router.data).toBe('account')
  history.replaceState(null, '', '/host')
  window.dispatchEvent(new PopStateEvent('popstate'))
  expect(router.url).toBeNull()
  expect(router.data).toBeUndefined()
})

it('keeps late data out of a legacy cache that invokes loaders without a signal', async () => {
  const work = deferred<string>()
  const stored: unknown[] = []
  const cache = createRouteCache()
  cache.get = async (_key, load) => {
    const value = await load()
    stored.push(value)
    return value
  }
  const { router } = mount(
    {
      '/': () => 'Home',
      '/slow': route(
        () => 'Slow',
        () => work.promise,
        { cache: {} },
      ),
      '/other': () => 'Other',
    },
    { cache },
  )
  const pending = router.navigate('/slow')
  router.navigate('/other')
  await expect(pending).resolves.toBe(false)
  work.resolve('cancelled')
  await work.promise
  await Promise.resolve()
  expect(stored).toEqual([])
})

it('keeps the committed page if a location listener starts a denied navigation', async () => {
  const { router } = mount(
    {
      '/': () => 'Home',
      '/first': route(
        () => 'First',
        () => 'accepted',
      ),
      '/denied': () => 'Denied',
    },
    { mode: 'history', beforeEach: (to) => to.path !== '/denied' },
  )
  let observed: string | null = null
  window.addEventListener(
    'bingox:location',
    () => {
      observed = router.url
      router.navigate('/denied')
    },
    { once: true },
  )
  router.navigate('/first')
  await expect(router.ready).resolves.toBe(false)
  expect(location.pathname).toBe('/first')
  expect(router.url).toBe('/first')
  expect(observed).toBe('/first')
  expect(router.data).toBe('accepted')
})

it.each([
  ['history', '/item#intro', '/item#details'],
  ['hash', '/app?ref=start#/item', '/app#/item'],
] as const)(
  'ignores host-only URL changes during initial %s loading',
  async (mode, initial, next) => {
    const work = deferred<string>()
    history.replaceState(null, '', initial)
    const { router } = mount(
      {
        '/item': route(
          () => 'Item',
          () => work.promise,
        ),
      },
      { mode },
    )
    history.replaceState(null, '', next)
    work.resolve('loaded')
    await expect(router.ready).resolves.toBe(true)
    expect(router.url).toBe('/item')
    expect(router.data).toBe('loaded')
    expect(location.href).toBe(new URL(next, location.origin).href)
  },
)

it('allows the latest navigation to supersede a rollback notification', async () => {
  history.replaceState(null, '', '/home')
  const { router } = mount(
    {
      '/home': () => 'Home',
      '/stalled': route(
        () => null,
        () => new Promise(() => {}),
      ),
      '/older': () => 'Older',
      '/newer': () => 'Newer',
    },
    { mode: 'history' },
  )
  history.replaceState(null, '', '/stalled')
  window.dispatchEvent(new PopStateEvent('popstate'))
  const stalled = router.ready
  let newer
  window.addEventListener(
    'bingox:location',
    () => {
      newer = router.navigate('/newer')
    },
    { once: true },
  )
  const older = router.navigate('/older')
  await expect(stalled).resolves.toBe(false)
  expect(newer).toBe(true)
  expect(older).toBe(false)
  await expect(router.ready).resolves.toBe(true)
  expect([router.url, location.pathname]).toEqual(['/newer', '/newer'])
})

it.each(['refusal', 'query refusal', 'redirect'] as const)(
  'notifies once per URL when a location observer navigates during a %s',
  async (kind) => {
    history.replaceState(null, '', '/home')
    const page = () => null
    const { router } = mount(
      { '/home': page, '/redirected': page, '/newer': page },
      {
        mode: 'history',
        beforeEach: ({ path, query }) => {
          if (query.has('q')) return false
          if (path === '/blocked') return kind === 'redirect' ? '/redirected' : false
          return true
        },
      },
    )
    const locations: string[] = []
    const record = () => {
      locations.push(location.pathname + location.search)
    }
    const navigate = () => router.navigate('/newer')
    window.addEventListener('bingox:location', record)
    window.addEventListener('bingox:location', navigate, { once: true })
    try {
      if (kind === 'query refusal') {
        window.dispatchEvent(
          new CustomEvent('bingox:query-intent', {
            cancelable: true,
            detail: { mode: 'history', name: 'q', value: 'blocked' },
          }),
        )
      } else {
        history.replaceState(null, '', '/blocked')
        window.dispatchEvent(new PopStateEvent('popstate'))
      }
      await expect(router.ready).resolves.toBe(true)
      expect(locations).toEqual([kind === 'redirect' ? '/redirected' : '/home', '/newer'])
      expect([router.url, location.pathname]).toEqual(['/newer', '/newer'])
    } finally {
      window.removeEventListener('bingox:location', record)
      window.removeEventListener('bingox:location', navigate)
    }
  },
)

it.each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])(
  'reports a failed traversal and query once with async guard=%s and async loader=%s',
  async (guardAsync, loadAsync) => {
    history.replaceState(null, '', '/home')
    const failure = new Error('unavailable')
    const fail = () => {
      if (loadAsync) return Promise.reject(failure)
      throw failure
    }
    const { router } = mount(
      {
        '/home': route(
          () => null,
          ({ query }) => (query.has('q') ? fail() : 'home'),
        ),
        '/broken': route(() => null, fail),
      },
      { mode: 'history', beforeEach: () => (guardAsync ? Promise.resolve(true) : true) },
    )
    await router.ready
    const notifications: string[] = []
    const listener = () => {
      notifications.push(location.pathname + location.search)
    }
    window.addEventListener('bingox:location', listener)
    try {
      history.replaceState(null, '', '/broken')
      window.dispatchEvent(new PopStateEvent('popstate'))
      await expect(router.ready).rejects.toBe(failure)
      expect(router.error).toBe(failure)
      expect(router.dataError).toBe(failure)
      expect(notifications).toEqual(['/home'])
      window.dispatchEvent(
        new CustomEvent('bingox:query-intent', {
          cancelable: true,
          detail: { mode: 'history', name: 'q', value: 'missing' },
        }),
      )
      await expect(router.ready).rejects.toBe(failure)
      expect(router.pending).toBe(false)
      expect(notifications).toEqual(['/home', '/home'])
    } finally {
      window.removeEventListener('bingox:location', listener)
    }
  },
)

// Compile the public signatures against synchronous, loaded and mixed route trees.
function navigationTypes(legacy: RouteTree, enabled: boolean) {
  const page = () => 'ok'
  const sync = createRouter(
    {
      '/': page,
      '/item': route(page, () => 1),
      '/nested': layout(() => null, { item: route(page, undefined) }, undefined),
    },
    { beforeEach: () => true },
  )
  const plain: boolean = sync.navigate('/item')
  const compatible: boolean = createRouter(legacy, { beforeEach: () => true }).navigate('/')
  const loaded = createRouter({ '/': page, '/item': route(page, async () => 1) })
  // @ts-expect-error A page loader may produce a promise.
  const unsafeLoad: boolean = loaded.navigate('/item')
  const lazy = route(page, async () => 1)
  const optional = { ...(enabled && { '/lazy': lazy }) } satisfies RouteTree
  const nested = { '/': layout(page, { ...(enabled && { lazy }) }, undefined) } satisfies RouteTree
  // @ts-expect-error Optional keys can still introduce an asynchronous loader.
  const unsafeOptional: boolean = createRouter(optional).navigate('/lazy')
  // @ts-expect-error The same applies to a nested conditional spread.
  const unsafeNested: boolean = createRouter(nested).navigate('/lazy')
  const item = route(page, () => 1)
  const cache = createRouteCache()
  const conditional: boolean = createRouter(
    { ...(enabled && { '/item': item }) },
    { cache },
  ).navigate('/item')
  const nestedSync: boolean = createRouter(
    { '/': layout(page, { ...(enabled && { item }) }, () => 1) },
    { cache },
  ).navigate('/item')
  const draft = route(page)
  draft.load = async () => 1
  // @ts-expect-error A mutable page builder may have received a loader.
  const unsafeDraft: boolean = createRouter({ '/item': draft }).navigate('/item')
  const builder = layout(page, { default: page })
  builder.children.item = draft
  // @ts-expect-error New children can add asynchronous loaders to a mutable layout.
  const unsafeBuilder: boolean = createRouter({ '/': builder }).navigate('/item')
  const mutableOptions = enabled ? { cache: {} } : { preload: page }
  const variable = route(page, () => 1, mutableOptions)
  // @ts-expect-error An optional cache policy can enable a cache read.
  const unsafePolicy: boolean = createRouter({ '/': variable }, { cache }).navigate('/')
  const asyncTree = { '/': page, '/loaded': route(page, async () => 1) }
  const syncTree = { '/': page, '/info': page }
  const union: typeof asyncTree | typeof syncTree = legacy['/'] ? asyncTree : syncTree
  // @ts-expect-error An asynchronous route may occur on only one side of a union.
  const unsafeUnion: boolean = createRouter(union).navigate('/loaded')
  const dynamic: Record<string, ReturnType<typeof route>> = { '/': route(page, async () => 1) }
  // @ts-expect-error A dynamically keyed record can still contain loaders.
  const unsafeDynamic: boolean = createRouter(dynamic).navigate('/')
  const child = createRouter({
    '/shop': layout(() => null, { item: route(page, async () => 1) }, undefined),
  })
  // @ts-expect-error A nested page loader may suspend.
  const unsafeChild: boolean = child.navigate('/shop/item')
  const parent = createRouter({
    '/shop': layout(
      () => null,
      { item: page },
      async () => 1,
    ),
  })
  // @ts-expect-error A layout loader may suspend.
  const unsafeParent: boolean = parent.navigate('/shop/item')
  const cached = createRouter(
    { '/': route(page, () => 1, { cache: {} }) },
    { cache: createRouteCache() },
  )
  // @ts-expect-error A cached load uses the cache promise, including a fresh hit.
  const unsafeCache: boolean = cached.navigate('/')
  const guarded = createRouter({ '/': page }, { beforeEach: async () => true })
  // @ts-expect-error An asynchronous guard may suspend.
  const unsafeGuard: boolean = guarded.navigate('/')
  return {
    plain,
    compatible,
    unsafeOptional,
    unsafeNested,
    conditional,
    nestedSync,
    unsafeDraft,
    unsafeBuilder,
    unsafePolicy,
    unsafeDynamic,
    unsafeUnion,
    unsafeLoad,
    unsafeChild,
    unsafeParent,
    unsafeCache,
    unsafeGuard,
  }
}
void navigationTypes
