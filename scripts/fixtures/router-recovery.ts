import {
  createRouteCache,
  createRouter,
  layout,
  route,
  type CacheLoader,
  type LayoutDefinition,
  type RouteCacheReadOptions,
  type RouteDefinition,
  type RouteLoadContext,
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
  const args: Parameters<typeof route> = [page]
  const layoutArgs: Parameters<typeof layout> = [page, { default: page }]
  const draft = route(page)
  draft.load = async () => 1
  draft.cache = { key: 'draft' }
  const parent = layout(page, { default: page })
  parent.children.item = draft
  parent.cache = { maxAge: 300 }
  const router = createRouter({ '/': route(page, () => 1) }, { cache: createRouteCache() })
  const noCachePolicy: boolean = router.navigate('/')

  const lazy = route(page, async () => 1)
  const routes = { ...(enabled && { '/lazy': lazy }) } satisfies RouteTree
  const nested = { '/': layout(page, { ...(enabled && { lazy }) }) } satisfies RouteTree
  const flatRouter = createRouter(routes)
  const nestedRouter = createRouter(nested)
  const fixed = layout(page, { ...(enabled && { lazy }) }, undefined)
  const fixedRouter = createRouter({ '/': fixed })
  // @ts-expect-error Conditional routes may still suspend.
  const direct: boolean = flatRouter.navigate('/lazy')
  // @ts-expect-error Conditional children may still suspend.
  const child: boolean = nestedRouter.navigate('/lazy')
  // @ts-expect-error Even a fixed layout can contain a conditional asynchronous child.
  const fixedChild: boolean = fixedRouter.navigate('/lazy')
  const sync = layout(page, { ...(enabled && { item: route(page, () => 1) }) }, undefined)
  const synchronous: boolean = createRouter({ '/': sync }, { cache: createRouteCache() }).navigate(
    '/item',
  )
  const mutable = createRouter({ '/': parent })
  // @ts-expect-error A mutable layout can acquire an asynchronous child.
  const added: boolean = mutable.navigate('/item')
  return { args, layoutArgs, noCachePolicy, direct, child, fixedChild, synchronous, added }
}

// Check overload resolution separately from the expected errors on navigation.
export function checkLoaders(enabled: boolean) {
  const page = () => null
  const cache = createRouteCache()
  const item = route(page, () => 1) satisfies RouteDefinition
  const shell = layout(page, { item }, () => 1) satisfies LayoutDefinition
  const fixed = route(page, undefined, { cache: undefined }) satisfies RouteDefinition
  const tree = {
    '/': item,
    '/shop': shell,
    '/fixed': layout(page, { fixed }, undefined),
    '/inline': { component: page, load: undefined },
  } satisfies RouteTree
  const sync: boolean = createRouter(tree, { cache }).navigate('/shop/item')

  const pages: Record<string, ReturnType<typeof route>> = { '/': item, '/fixed': fixed }
  const layouts: Record<string, ReturnType<typeof layout>> = { '/shop': shell }
  const dynamic = createRouter({ ...pages, ...layouts })
  const lazy = createRouter({ '/': route(page, async () => 1) })
  const parent = createRouter({ '/': layout(page, { item }, async () => 1) })
  const optional = route(page, () => 1, { cache: enabled ? {} : undefined })
  const cached = createRouter({ '/': optional }, { cache: enabled ? cache : undefined })
  // @ts-expect-error A dynamic table can contain other asynchronous definitions.
  const unsafeDynamic: boolean = dynamic.navigate('/shop/item')
  // @ts-expect-error A page loader may suspend without a cache.
  const unsafePage: boolean = lazy.navigate('/')
  // @ts-expect-error A layout loader may suspend without a cache.
  const unsafeLayout: boolean = parent.navigate('/item')
  // @ts-expect-error An optional policy can enable an asynchronous cache read.
  const unsafeCache: boolean = cached.navigate('/')
  return { sync, unsafeDynamic, unsafePage, unsafeLayout, unsafeCache }
}

// A callback-style thenable is awaited by the runtime even if its then()
// does not implement the chainable PromiseLike signature.
export function checkThenables(enabled: boolean) {
  const page = () => null
  const deferred = {
    then(resolve: (value: string) => void) {
      resolve('ready')
    },
  }
  const loader = () => deferred
  const conditional = () => (enabled ? deferred : 'immediate')
  const optional: { then?: typeof deferred.then } = enabled ? deferred : {}
  const leaf = createRouter({ '/': route(page, loader) })
  const shell = createRouter({ '/': layout(page, { item: page }, conditional) })
  const maybe = createRouter({ '/': route(page, () => optional) })
  // @ts-expect-error A callback-style loader can finish after navigate returns.
  const early: boolean = leaf.navigate('/')
  // @ts-expect-error Only one branch of the layout loader needs to suspend.
  const parent: boolean = shell.navigate('/item')
  // @ts-expect-error An optional callback can still be present.
  const ambiguous: boolean = maybe.navigate('/')
  const synchronous: boolean = createRouter({
    '/': route(page, () => ({ then: 'later' })),
  }).navigate('/')
  return { early, parent, ambiguous, synchronous }
}

export function checkOverloads() {
  const page = () => null
  type Later = { then(resolve: (x: number) => void): void }
  function load(ctx: RouteLoadContext): Later
  function load(): number
  function load(ctx?: RouteLoadContext): Later | number {
    return ctx
      ? {
          then(resolve) {
            resolve(1)
          },
        }
      : 0
  }
  const overloaded = createRouter({ '/': route(page, load) })
  const shell = createRouter({ '/': layout(page, { item: page }, load) })
  // @ts-expect-error Navigation passes a context, so the last signature alone is unsafe.
  const early: boolean = overloaded.navigate('/')
  // @ts-expect-error A layout can use the asynchronous overload too.
  const nested: boolean = shell.navigate('/item')
  const fixed = Object.assign(() => load(), { key: 'home' })
  const sync: boolean = createRouter({ '/': route(page, fixed) }).navigate('/')
  const ambiguous = (ctx: RouteLoadContext): { then: unknown } => load(ctx)
  // @ts-expect-error There is no evidence that the then property is non-callable.
  const unknownMethod: boolean = createRouter({ '/': route(page, ambiguous) }).navigate('/')
  return { early, nested, sync, unknownMethod }
}

export function checkConditionalOverloads() {
  const page = () => null
  function lookup(ctx: RouteLoadContext): number | Promise<number>
  function lookup(): number
  function lookup(ctx?: RouteLoadContext): number | Promise<number> {
    return ctx?.query.has('remote') ? Promise.resolve(7) : 0
  }
  const direct = createRouter({ '/': route(page, lookup) })
  const nested = createRouter({ '/': layout(page, { item: page }, lookup) })
  // @ts-expect-error The no-argument default hides a possible asynchronous context result.
  const early: boolean = direct.navigate('/?remote')
  // @ts-expect-error A conditional parent can suspend the whole navigation.
  const child: boolean = nested.navigate('/item?remote')
  function local(ctx: RouteLoadContext): number
  function local(): number
  function local(ctx?: RouteLoadContext) {
    return ctx ? 1 : 0
  }
  const sync: boolean = createRouter({ '/': route(page, local) }).navigate('/')
  const first = Object.assign((ctx: RouteLoadContext) => ctx.query.size, { key: 'page' })
  const decorated = Object.assign(first, { priority: true })
  const directSync: boolean = createRouter({ '/': route(page, decorated) }).navigate('/')
  const nestedSync: boolean = createRouter({
    '/': layout(page, { item: page }, decorated),
  }).navigate('/item')
  const remote = Object.assign(Object.assign(lookup, { key: 'query' }), { priority: true })
  const waiting = createRouter({ '/': route(page, remote) })
  // @ts-expect-error Metadata must not hide the asynchronous context overload.
  const unsafe: boolean = waiting.navigate('/?remote')
  const metadata = { key: 'page', area: 'store' }
  const grouped = Object.assign(Object.assign(local, metadata), { priority: true })
  const last = Object.assign(first, { area: 'store', priority: true })
  const pageSync: boolean = createRouter({ '/': route(page, grouped) }).navigate('/')
  const layoutSync: boolean = createRouter({
    '/': layout(page, { item: page }, grouped),
  }).navigate('/item')
  const lastSync: boolean = createRouter({ '/': route(page, last) }).navigate('/')
  const paired = Object.assign(lookup, metadata, { priority: true })
  // @ts-expect-error Grouping properties must not narrow a conditional overload.
  const late: boolean = createRouter({ '/': route(page, paired) }).navigate('/')
  function many(ctx: RouteLoadContext): Promise<number>
  function many(key: string): number
  function many(): number
  function many(value?: string | RouteLoadContext): number | Promise<number> {
    return typeof value === 'object' ? Promise.resolve(1) : 0
  }
  const multiple = Object.assign(many, metadata, { priority: true })
  // @ts-expect-error An earlier overload may suspend even when the last two are synchronous.
  const earlier: boolean = createRouter({ '/': route(page, multiple) }).navigate('/')
  return {
    early,
    child,
    sync,
    directSync,
    nestedSync,
    unsafe,
    pageSync,
    layoutSync,
    lastSync,
    late,
    earlier,
  }
}
