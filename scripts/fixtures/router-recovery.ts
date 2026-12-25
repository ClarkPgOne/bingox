import {
  createRouteCache,
  createRouter,
  layout,
  route,
  type CacheLoader,
  type RouteCacheReadOptions,
  type RoutePreload,
  type RouteTree,
} from '@bingox/router'

export function checkRecovery(signal: AbortSignal) {
  const cache = createRouteCache()
  const options: RouteCacheReadOptions = { signal, maxAge: 5000 }
  const load: CacheLoader<string> = async (shared) => {
    shared?.throwIfAborted()
    return 'ready'
  }
  const preload: RoutePreload = (shared) => shared?.throwIfAborted()
  const router = createRouter(
    {
      '/': route(
        () => 'Home',
        ({ signal }) => load(signal),
        { cache: {}, preload },
      ),
    },
    { cache, restoreState: { focus: true, scroll: true } },
  )

  const read: Promise<string> = cache.get('page', load, options)
  const refresh: Promise<string> = cache.revalidate('page', () => 'updated', options)
  const first: Promise<boolean> = router.preload('/', signal)
  const joined: Promise<boolean> = router.prefetch('/', signal)
  const urls = ['/']
  const preloadAll: Promise<boolean>[] = urls.map(router.preload)
  const prefetchAll: Promise<boolean>[] = urls.map(router.prefetch)
  const synchronous: boolean = createRouter({ '/': () => 'Home' }).navigate('/')
  // @ts-expect-error Cached navigation can return a promise even on a cache hit.
  const unsafe: boolean = router.navigate('/')
  return { read, refresh, first, joined, preloadAll, prefetchAll, synchronous, unsafe }
}

// The 1.7 builder API allows adding a loader and a child after construction.
export function checkBuilders(enabled: boolean) {
  const page = () => null
  const draft = route(page)
  draft.load = async () => 1
  const parent = layout(page, { default: page })
  parent.children.item = draft
  const router = createRouter({ '/': route(page, () => 1) }, { cache: createRouteCache() })
  const noCachePolicy: boolean = router.navigate('/')

  const lazy = route(page, async () => 1)
  const routes = { ...(enabled && { '/lazy': lazy }) } satisfies RouteTree
  const nested = { '/': layout(page, { ...(enabled && { lazy }) }) } satisfies RouteTree
  // @ts-expect-error Conditional routes may still suspend.
  const direct: boolean = createRouter(routes).navigate('/lazy')
  // @ts-expect-error Conditional children may still suspend.
  const child: boolean = createRouter(nested).navigate('/lazy')
  const fixed = layout(page, { ...(enabled && { lazy }) }, undefined)
  // @ts-expect-error Even a fixed layout can contain a conditional asynchronous child.
  const fixedChild: boolean = createRouter({ '/': fixed }).navigate('/lazy')
  const sync = layout(page, { ...(enabled && { item: route(page, () => 1) }) }, undefined)
  const synchronous: boolean = createRouter({ '/': sync }, { cache: createRouteCache() }).navigate(
    '/item',
  )
  // @ts-expect-error A mutable layout can acquire an asynchronous child.
  const added: boolean = createRouter({ '/': parent }).navigate('/item')
  return { noCachePolicy, direct, child, fixedChild, synchronous, added }
}
