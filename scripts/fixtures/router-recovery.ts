import {
  createRouteCache,
  createRouter,
  route,
  type CacheLoader,
  type RouteCacheReadOptions,
  type RoutePreload,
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
