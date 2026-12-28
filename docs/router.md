# Routing

The [npm starter](getting-started.md#create-an-app) includes `@bingox/router` in `vendor/router`. Run `npm install` in the generated project before importing it.

Create a router in component setup or inside `createRoot`. BingoX removes the browser listener when its owner is disposed. The default hash mode works on a static host. For example, `router.href('/items/7')` returns `#/items/7`. Render the active page with `<router.View />`.

## Route preloading

The router provides an opt-in `Router.preload(url)` method. It runs route and layout preload hooks without changing the current URL, deduplicates concurrent calls for the same canonical URL and removes failed work so a later call can retry. `Router.prefetch(url)` is an alias for link intent handlers. Set `prefetch: true` in the router options to start the same work when an internal anchor receives pointer or keyboard focus. External, download and non-self-targeting links are ignored.

```ts
const routes = {
  '/reports': route(Reports, undefined, {
    preload: () => import('./reports/Reports.js'),
  }),
}

await router.preload('/reports')
await router.prefetch('/reports')
```

The preload hook is explicit and side-effect aware. It does not run the route data loader or mount a component. Existing `bingox.lazy` route components continue to control dynamic module loading during navigation. Automatic intent prefetch is disabled by default so applications can choose their own network policy.

### Cancel a preload in 1.8 development

You can pass either method directly to `urls.map(router.preload)` or `urls.map(router.prefetch)`. To cancel the batch with a signal, use `urls.map(url => router.preload(url, signal))`. Cancelling a caller resolves its promise to `false`. Other callers still waiting for the same URL share the work. Cancelling the last caller or disposing the router aborts the signal supplied to the hooks. A dynamic import can still finish, but its late completion cannot mark a retry as loaded.

```ts
const interest = new AbortController()
const ready = router.prefetch('/reports', interest.signal)
interest.abort()
await ready // false if cancelled while pending
```

A hook can pass its shared signal to `fetch`. Keep zero-argument hooks for work that does not support cancellation. A failed hook rejects the waiting callers with the original error, aborts its siblings and allows a new attempt.

## Restore navigation state

History entries can optionally restore the window scroll position and a focused form control. Pass `restoreState` when creating the router. The default remains unchanged.

```ts
const router = createRouter(routes, {
  mode: 'history',
  base: '/shop',
  restoreState: { scroll: true, focus: true },
})
```

BingoX saves window coordinates and a focused control's `id` or `name` on the history entry when leaving a page. Back and Forward restore those values after the new route has mounted. Text controls also restore their selection when the browser exposes a writable selection range. A control without an `id` or `name` is not restored. Set `restoreState: true` to enable both options, or enable only one of `scroll` and `focus`. The state is best effort and is kept in the host history entry, and the router never copies field values.

In 1.8 development the router captures state just before an accepted programmatic push. It includes changes made while guards or loaders ran. Rejected navigations, same-URL refreshes and replacements skip capture. Restoration waits for the destination view and skips obsolete traversals. Use a stable unique ID or a unique name. Selection direction is preserved where available. Password and file inputs are excluded, and a missing ID never falls back to a different control with the same name. Host state that cannot safely hold the snapshot is left untouched.

## History mode

Use history mode for URLs like `/shop/items/7?tab=stock`. Configure the host to serve the application entry on direct requests under `/shop/`, including nested paths. Keep assets and API routes outside the rewrite.

```tsx
import { createRouter, type Routes } from '@bingox/router'

const routes: Routes = {
  '/': () => <h1>Catalog</h1>,
  '/items/new': () => <h1>New item</h1>,
  '/items/:id': ({ params, query }) => (
    <h1>
      Item {params.id} · {query.get('tab') ?? 'overview'}
    </h1>
  ),
  '*': () => <h1>Page not found</h1>,
}

function App() {
  const router = createRouter(routes, {
    mode: 'history',
    base: '/shop',
    beforeEach(to) {
      if (to.path === '/catalog') return '/'
      if (to.path === '/items/new' && !window.confirm('Create an item?')) return false
    },
  })
  return (
    <main>
      <a href={router.href('/')}>Catalog</a>
      <button onClick={() => router.navigate('/items/7?tab=stock')}>View stock</button>
      <router.View />
    </main>
  )
}
```

Application URLs start with a single slash and omit the deployment base, origin and fragment. Use `encodeURIComponent` for dynamic segments. `router.href(url)` generates a link without navigating. Ordinary anchors retain browser behavior, including a document load in history mode. Use `router.navigate(url)` to change pages within the current document or `router.navigate(url, true)` to replace the current entry. The router listens to Back and Forward through `popstate` in history mode and `hashchange` in hash mode. A guarded hash router also observes `popstate` for traversal between entries with identical fragments.

Read `router.path` for the application path and `router.url` to include the query. Both are reactive. When the browser is outside the history base or the initial route was rejected, the view is empty, `path` is an empty string and `url` is `null`.

## Nested layouts

Flat maps still use `Routes`. Use `RouteTree` to mix pages with layouts. Each layout has its own child table. Place `{props.children}` once where the selected child should appear.

```tsx
import { createRouter, type RouteTree } from '@bingox/router'

const routes: RouteTree = {
  '/': () => <h1>Home</h1>,
  '/teams/:team': {
    layout: (props) => (
      <section>
        <h1>{props.params.team}</h1>
        <aside>{props.query.get('tab')}</aside>
        {props.children}
      </section>
    ),
    children: {
      '': () => <p>Team overview</p>,
      projects: {
        layout: ({ children }) => <main>{children}</main>,
        children: {
          '': () => <h2>Projects</h2>,
          ':id': ({ params }) => <h2>Project {params.id}</h2>,
        },
      },
      '*': () => <p>Missing team page</p>,
    },
  },
  '*': () => <p>Unknown page</p>,
}

function App() {
  const router = createRouter(routes)
  return <router.View />
}
```

- A child path is relative to its layout. A leading slash on a child is optional. Use `''` for the layout's index page. Use `*` to catch unmatched descendants. The deepest matching fallback wins. Explicit pages beat fallbacks. At a nested level, literal child paths take precedence over sibling parameter patterns.
- A layout keeps its DOM, subscriptions and local state while its matched path prefix remains active. Navigating from `/teams/ops/projects/3` to `/teams/ops/projects/7` replaces only the page. Navigating to `/teams/design/projects/7` replaces both layouts and the page. Cleanup follows the normal component lifecycle.
- Layout props expose the current page's parameters and query using getters. Read `props.params` and `props.query` inside JSX or a reactive calculation to follow child and query changes. For a snapshot, assign a property directly during setup. The v1.1 compiler supports [live destructured props](communication.md#live-props-and-defaults). The child outlet itself can be destructured. Leave it as a child expression so it can react to navigation.
- Each router compiles its table at creation. Avoid mutating the table afterwards. Give parameters distinct, nonempty names across each full path and define each full page path only once. Duplicate paths and circular tables throw during setup.

## Route loaders

Use `route` and `layout` when a page needs request-aware data. A loader receives decoded `params`, the current `query`, an `AbortSignal`, and the results from outer layout loaders. Loaders run from the outermost layout to the page. The router cancels a superseded or disposed load and never publishes its result.

```tsx
import { createRouter, layout, route, type RouteTree } from '@bingox/router'

const routes: RouteTree = {
  '/teams/:team': layout(
    ({ data, children }) => (
      <section>
        <h1>{(data as { name: string }).name}</h1>
        {children}
      </section>
    ),
    {
      members: route(
        ({ data }) => <MemberList members={data as Member[]} />,
        async ({ params, signal, parent }) => {
          const team = parent as { id: string }
          const response = await fetch(`/api/teams/${team.id}/members`, { signal })
          return response.json()
        },
      ),
    },
    async ({ params, signal }) => {
      const response = await fetch(`/api/teams/${params.team}`, { signal })
      return response.json()
    },
  ),
}

const router = createRouter(routes)
router.dataPending // reactive loading state for the active page
router.dataError // latest loader failure, if any
router.data // latest page loader result
```

`layout` exposes its own loader result as `props.data`, while a page receives its result as `props.data`. A page loader can read the nearest layout value through `parent` and all outer values through `parents`. Loader failures reject the navigation, preserve the previously accepted URL and page, and are available as `router.dataError`. Keep authentication and request-only secrets in the loader or server adapter.

### Loader error views and retry

Use the `error` option on `route` or `layout` to render a local recovery view when its loader fails. The nearest matching layout error view wins over a page-independent `errorView` supplied to `createRouter`. The failed URL is kept in the error props while the last accepted page and browser history remain unchanged.

```tsx
const reports = route(
  ({ data }) => <ReportTable value={data} />,
  ({ signal }) => fetch('/api/reports', { signal }).then((response) => response.json()),
  {
    error: ({ error, retry }) => (
      <aside role="alert">
        <p>{String(error)}</p>
        <button onClick={() => void retry()}>Try again</button>
      </aside>
    ),
  },
)

const router = createRouter(routes, {
  errorView: ({ error, retry }) => (
    <p role="alert">
      {String(error)} <button onClick={() => void retry()}>Retry</button>
    </p>
  ),
})
```

`retry` starts a fresh guarded navigation for the failed URL and resolves to the same boolean result as `navigate`. A newer navigation or disposal invalidates the callback. Without an error view, the existing behavior is preserved: `navigate` rejects, `router.dataError` is set and the previous page stays mounted.

## SSR data handoff

Resolve route loaders on the server with `loadRouteData`, emit the result as an inert JSON script, and pass the parsed payload to the first client router. The client reuses the payload only when its URL and layout count match, so hydration does not repeat completed requests. The serializer escapes HTML-sensitive characters and rejects payloads larger than 64 KiB.

```ts
import { createRouter, loadRouteData, loaderPayloadScript, readLoaderPayload } from '@bingox/router'

const payload = await loadRouteData(routes, request.url, request.signal)
const html = loaderPayloadScript(payload)

// In the browser after the server HTML is mounted
const router = createRouter(routes, { loaderData: readLoaderPayload(document) })
```

Only the initial navigation attempt can consume the payload. If a guard refuses or redirects the visit, a newer navigation supersedes it, or the initial navigation fails, the router discards the payload. Later visits run the normal client loaders even if the URL matches. A mismatched or absent payload also falls back to the client loaders. A disposed or superseded loader remains cancelable. Keep the payload request-scoped and exclude secrets or user data that the browser should not receive.

## Cache route data

`createRouteCache` provides an adapter-neutral in-memory cache for loader results and basic incremental static regeneration. It keeps the cache outside the core runtime, so a server adapter can add persistence or deployment invalidation without changing the browser bundle.

```ts
import { createRouteCache } from '@bingox/router'

const cache = createRouteCache({
  maxAge: 30_000,
  staleWhileRevalidate: 60_000,
  maxEntries: 256,
  onEvent: (event) => console.debug('route cache', event.type, event.key),
})

export async function loadCatalog(signal: AbortSignal) {
  const key = 'catalog:current'
  return cache.get(key, async () => {
    const response = await fetch('/api/catalog', { signal })
    if (!response.ok) throw new Error('Catalog unavailable')
    return response.json()
  })
}

cache.invalidate('catalog:current')
await cache.revalidate('catalog:current', () =>
  fetch('/api/catalog').then((response) => response.json()),
)
```

A fresh value is returned immediately. During the stale-while-revalidate window, `get` returns the previous value and starts one background refresh. A failed refresh keeps the last good value available and extends its stale fallback window. `revalidate` always starts a refresh unless the same key is already loading. `invalidate` and `clear` discard late results from requests they supersede. The cache is process-local and has no persistence, cross-request sharing, or distributed invalidation by itself.
The router can apply the same cache to route and layout loaders. Pass the cache to `createRouter` and declare a policy on the route or layout. A policy key can be a string or a function of the loader context. The default key includes the route URL and loader position, so parameter and query changes remain isolated.

```ts
const cache = createRouteCache({ maxAge: 30_000, staleWhileRevalidate: 60_000 })
const routes = {
  '/teams/:team': route(
    ({ data }) => <Team value={data} />,
    ({ params, signal }) => fetch(`/api/teams/${params.team}`, { signal }).then((r) => r.json()),
    {
      cache: {
        key: ({ params }) => `team:${params.team}`,
        maxAge: 15_000,
      },
    },
  ),
}

const router = createRouter(routes, { cache })
```

Fresh entries avoid the loader. Stale entries render the last value while one background refresh runs. A failed refresh keeps the last good value according to the stale window. Loader cancellation still prevents a superseded navigation from publishing its result. Server hydration data takes precedence over the cache for the initial handoff.
Call `invalidate` after a mutation and `clear` when a deployment or tenant boundary changes. Cache keys must include every parameter that affects the result. The cache does not serialize data into SSR HTML. Pair it with a request-scoped server cache before sharing data between users.
`maxEntries` bounds the process-local cache with least-recently-used eviction. The default is unlimited for compatibility. `onEvent` receives cache hits, stale reads, misses, refreshes, writes, errors, evictions and invalidations. Observer exceptions are isolated from route loading. Persistence and cross-process invalidation remain adapter responsibilities.

### Shared cache reads in 1.8 development

Pass `{ signal }` to `cache.get` or `cache.revalidate` to cancel one read. The read rejects with the signal's reason. A superseded router navigation resolves to `false`. The built-in cache gives the loader a shared signal and aborts it only when the last waiting reader cancels and no background refresh is needed. Readers that omit a signal keep the request alive. A failed forced refresh preserves the original fresh lifetime. Invalidation, eviction and clearing the cache cancel an obsolete background refresh as soon as no foreground readers remain. An active reader can still receive the result, but it cannot repopulate a removed entry.

After a successful mutation, invalidate the affected keys before refreshing the accepted URL. This reruns guards and loaders. The current layout and page receive new data without remounting controls or changing the query object.

```ts
cache.invalidate('team:blue')
if (router.url === '/teams/blue') await router.navigate(router.url, true)
```

Legacy adapters can still call `load()`. An adapter that deduplicates across callers should supply its own shared signal to `load(signal)` and track the individual read signals independently.

## Editing query parameters

Use [`queryParam`](interactive-state.md#input-bindings-and-query-parameters) with the same `mode` as your router. The 1.2 starter introduced this binding. For 1.1, read `props.query` and navigate with the desired query string.

In BingoX 1.3, editing a bound field on the active page starts `beforeEach` **before changing browser history**. A pending edit can appear in the field while `router.url`, `props.query` and the address bar still show the last accepted query. Use `to.query` to validate the requested value. Await `router.ready` to check the decision.

- **Accepted.** The default replaces the current entry. Choose `push: true` to keep the previous entry when the query changes. The router preserves host history state and, in history mode, the fragment. When the path stays the same, the current page and layouts stay mounted. Read `props.query` reactively to reflect the change.
- **Rejected or canceled.** A rejected edit restores the field and leaves the accepted address intact, including a base path without a trailing slash. A second edit can combine several pending query fields and supersedes the first guard. Clearing a pending search also supersedes it, even if a queued fragment event arrives during editing. Back and Forward cancel pending edits even when the entries share the same URL. Disposing the router aborts a pending guard. Cleanup leaves a newer browser location alone.
- **Unguarded.** Without a matching guard the field writes the query directly. It still follows programmatic navigation, replacements, redirects and browser traversal.

## Guards and redirects

In the 1.3.1 fixes included in the 1.5.0 release, Back or Forward between entries with the same URL aborts a pending programmatic navigation in both hash and history modes. The old navigation resolves to `false` even if its guard approves later. On 1.3.0, avoid pushing duplicate URLs for host state while a guard can be pending. Use `history.replaceState` if the change needs no separate Back entry.

The optional `beforeEach(to, from, signal)` guard runs on the initial route, programmatic navigation and changes from the browser. It may return a decision immediately or resolve one asynchronously. `from` is `null` until the first accepted route. During a redirect chain the original source stays the same.

- Return `true` or nothing to allow a route.
- Return `false` to cancel. A programmatic cancellation leaves history unchanged and `navigate` returns `false`. For a browser-initiated change with a previously active page the router replaces the destination entry with the previous URL. This can leave adjacent history entries with the same URL.
- Return another application URL to redirect. Only the final destination is written. A repeated destination or more than 16 guard evaluations raises an error.

Synchronous guards and loaders keep the boolean return value of `router.navigate`. TypeScript also accounts for conditional entries, mutable route builders and loader results with a callable `then` method. A callback-style thenable can defer navigation even when its `then` method returns no value. If you add loaders to `route(page)` or children to `layout(shell, children)` later, await navigation. Use an explicit `undefined` loader for a fixed synchronous definition. A router cache alone does not make a synchronous loader asynchronous without a cache policy. Asynchronous guards or loaders and cache reads (even fresh hits) return a promise of that boolean. Use `await router.navigate(url)` for either kind. TypeScript checks the whole inferred tree because guards can redirect. Prefer `satisfies RouteTree` over an explicit `RouteTree` annotation, which erases individual loader types and retains the legacy synchronous signature when no asynchronous guard or cache is supplied. Return a redirect instead of calling `navigate` from a guard.

If a loader has multiple call signatures, navigation can use the context overload even when the no-argument overload returns immediately. In 1.8.0-rc.11, await navigation if either overload can suspend, even if a zero-argument call returns a synchronous default. Adding metadata in groups, for example `Object.assign(Object.assign(load, { key, area }), { priority })`, preserves the return type of a synchronous loader. Navigation remains conservative when a loader has more than two overloads. When inference cannot prove that a loader is synchronous, the result includes `Promise<boolean>`. To select a particular signature explicitly, wrap the loader with `context => load(context)`.

Pass the cache policy when constructing a route or layout. For example, use `route(page, load, { cache: { maxAge: 300 } })`. If a helper adds a policy later through a second reference, TypeScript cannot update the original variable's inferred type. Use a mutable `RouteDefinition` or `LayoutDefinition` and await navigation when configuring policies dynamically.

```tsx
function GuardedApp() {
  const router = createRouter(routes, {
    async beforeEach(to, _from, signal) {
      if (!to.path.startsWith('/teams/')) return true
      const response = await fetch('/api/team-access', { signal })
      if (!response.ok) return '/'
      return true
    },
  })
  return (
    <main>
      {router.pending && <p>Checking access...</p>}
      {router.error !== null && <p role="alert">Unable to load this page.</p>}
      <router.View />
    </main>
  )
}
```

While an asynchronous guard runs, the last accepted page stays visible. The first view stays empty until the initial navigation succeeds. Programmatic navigation writes history only on acceptance. A new navigation or owner disposal aborts the pending guard's `AbortSignal` and settles the superseded navigation with `false`, even when the guard ignores cancellation. Its eventual decision or rejection cannot replace the newer page.

`router.pending` and `router.error` are reactive. Read `router.ready` for the completion promise of the most recent navigation, including initial load and browser traversal. Guard exceptions, invalid decisions and redirect loops are errors. A synchronous programmatic failure throws. An asynchronous failure rejects the navigation promise. A browser failure restores the previous application URL when available. A new navigation clears the previous error. Enforce permissions on the server as well.

## Match a request

Use `matchRoute` without browser globals or a mounted component. Strip the deployment prefix before matching.

```ts
import { matchRoute } from '@bingox/router'

const match = matchRoute(routes, '/items/7?tab=stock')
const { page, pattern, params, query } = match
// pattern === '/items/:id', params.id === '7', query.get('tab') === 'stock'
```

For nested routes, `match.page` is the leaf and `match.layouts` lists the enclosing layouts from the outside in. Each entry has the layout function, its prefix pattern and the concrete matched path. A guard can inspect these records without invoking a component.

An exact path wins over a parameter pattern. Patterns match a whole path in declaration order. Each colon parameter captures one nonempty segment and decodes it after splitting. Invalid percent escapes in a parameter skip that match. Use `*` for a fallback. With no match and no fallback, `pattern` is `null` and `page` is `undefined`. Each call gets fresh parameters and a `URLSearchParams` instance. Matching alone invokes neither the page nor a guard.
