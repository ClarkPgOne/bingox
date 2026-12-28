import { component, onCleanup, signal, untrack, type Child, type Signal } from 'bingox'
import {
  createMatcher,
  localURL,
  route,
  layout,
  type MatchedLayout,
  type RouteTree,
  type RouteMatch,
  type RouteLoader,
  type RouteOptions,
  type RouteErrorProps,
  type RouteErrorView,
  type RouteCacheKey,
  type RouteCachePolicy,
} from './match.js'
import { parseLoaderPayload, type LoaderPayload } from './data.js'
import { createNavigationState } from './navigation.js'
import { createPreloads } from './preload.js'
import { abortReason, type RouteCache } from './cache.js'
export {
  loadRouteData,
  loaderPayloadScript,
  parseLoaderPayload,
  readLoaderPayload,
  serializeLoaderPayload,
  type LoaderPayload,
} from './data.js'

export {
  createRouteCache,
  type CacheLoader,
  type RouteCache,
  type RouteCacheOptions,
  type RouteCacheReadOptions,
  type RouteCacheEvent,
} from './cache.js'

export {
  matchRoute,
  route,
  layout,
  type LayoutProps,
  type MatchedLayout,
  type LayoutDefinition,
  type RouteDefinition,
  type RouteEntry,
  type RouteLoadContext,
  type RouteLoader,
  type RoutePreload,
  type RouteOptions,
  type RouteErrorProps,
  type RouteErrorView,
  type RouteCacheKey,
  type RouteCachePolicy,
  type RouteProps,
  type Routes,
  type RouteTree,
  type RouteMatch,
} from './match.js'

export type GuardDecision = boolean | string | void
type GuardResult = GuardDecision | PromiseLike<GuardDecision>
export interface RouterOptions<Decision extends GuardResult = GuardResult> {
  mode?: 'hash' | 'history'
  /** History mode only. Application URLs passed to navigate and matchRoute omit this prefix. */
  base?: string
  /** Return a local URL to redirect, false to cancel, or true/undefined to continue. */
  beforeEach?: (to: RouteMatch, from: RouteMatch | null, signal: AbortSignal) => Decision
  /** A serialized or parsed server loader result used for the initial route only. */
  loaderData?: LoaderPayload | string
  /** Fallback for route loader failures when a route does not define its own error view. */
  errorView?: RouteErrorView
  /** Restore scroll and focused controls when a history entry is revisited. Disabled by default. */
  restoreState?: boolean | NavigationStateOptions
  /** Preload internal route links when they receive pointer or keyboard intent. */
  prefetch?: boolean
  /** Optional cache used by route and layout loaders that declare a cache policy. */
  cache?: RouteCache | undefined
}

export interface NavigationStateOptions {
  /** Restore window scroll coordinates stored on the history entry. */
  scroll?: boolean
  /** Restore a focused control identified by its id or name. */
  focus?: boolean
}

type Navigation = boolean | Promise<boolean>
export interface Router<Result extends Navigation = Navigation> {
  readonly path: string
  readonly url: string | null
  readonly pending: boolean
  readonly error: unknown
  /** The latest page loader result, if the active route defines one. */
  readonly data: unknown
  /** True while the active navigation is loading route data. */
  readonly dataPending: boolean
  /** The latest route data error, if loading failed. */
  readonly dataError: unknown
  /** Completion of the latest navigation, including browser-initiated transitions. */
  readonly ready: Promise<boolean>
  href(url: string): string
  navigate(url: string, replace?: boolean): Result
  /** Preload route metadata and code without changing the current location. */
  preload(url: string): Promise<boolean>
  preload(url: string, signal?: AbortSignal): Promise<boolean>
  /** Alias for preload, intended for link intent handlers. */
  prefetch(url: string): Promise<boolean>
  prefetch(url: string, signal?: AbortSignal): Promise<boolean>
  View(): () => Child
}

type Outlet = Signal<PageSlot | LayoutSlot | null>
interface PageSlot {
  page: RouteMatch['page']
  params: RouteMatch['params']
  query: Signal<URLSearchParams>
  data: Signal<unknown>
}
interface LayoutSlot {
  shell: MatchedLayout
  props: Signal<RouteMatch>
  data: Signal<unknown>
  child: Outlet
}

// Update only the first changed outlet. Mounted ancestors keep their scopes and
// local DOM state, while their params and query getters observe the new match.
function publish(outlet: Outlet, match: RouteMatch, reuse: boolean | 'refresh' = false, depth = 0) {
  const shell = match.layouts[depth]
  const old = outlet.value
  if (!shell) {
    // A field editing this page's URL must not remount its own input.
    if (reuse && old && !('shell' in old)) {
      if (reuse !== 'refresh') old.query.value = match.query
      old.data.value = match.data
    } else
      outlet.value = {
        page: match.page,
        params: match.params,
        query: signal(match.query),
        data: signal(match.data),
      }
    return
  }
  if (
    old &&
    'shell' in old &&
    old.shell.layout === shell.layout &&
    old.shell.path === shell.path &&
    old.shell.pattern === shell.pattern
  ) {
    publish(old.child, match, reuse, depth + 1)
    if (reuse !== 'refresh') old.props.value = match
    old.shell = shell
    old.data.value = shell.data
    return
  }
  const child: Outlet = signal(null)
  publish(child, match, false, depth + 1)
  outlet.value = { shell, props: signal(match), data: signal(shell.data), child }
}

function render(outlet: Outlet, active?: () => boolean): () => Child {
  return () => {
    // A child may already be queued when a second navigation replaces its
    // ancestor. Never set up an obsolete page while waiting for parent cleanup.
    if (active && !untrack(active)) return null
    const slot = outlet.value
    if (!slot) return null
    if ('shell' in slot) {
      return component(slot.shell.layout, {
        get params() {
          return slot.props.value.params
        },
        get query() {
          return slot.props.value.query
        },
        get data() {
          return slot.data.value
        },
        children: render(slot.child, () => outlet.value === slot && (!active || active())),
      })
    }
    const { page, params, query } = slot
    return page
      ? component(page, {
          params,
          get query() {
            return query.value
          },
          get data() {
            return slot.data.value
          },
        })
      : null
  }
}

type Source = 'navigate' | 'browser' | 'query'
type Target = string | null
function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return value != null && typeof (value as PromiseLike<T>).then === 'function'
}

const cancelledLoad = Symbol()

// Only race the raw promise. A long-lived producer must not retain the navigation.
function waitFor<T, C>(result: PromiseLike<T>, abort: AbortSignal, fallback: C): Promise<T | C> {
  let cancel!: () => void
  const cancelled = new Promise<C>((resolve) => {
    cancel = () => resolve(fallback)
    abort.addEventListener('abort', cancel, { once: true })
    if (abort.aborted) cancel()
  })
  return Promise.race([result, cancelled]).finally(() => abort.removeEventListener('abort', cancel))
}

function cachedLoad(
  cache: RouteCache,
  policy: RouteCachePolicy,
  match: RouteMatch,
  context: Parameters<RouteLoader>[0],
  layout: number | null,
  loader: RouteLoader,
) {
  const supplied = typeof policy.key === 'function' ? policy.key(context) : policy.key
  if (supplied !== undefined && typeof supplied !== 'string')
    throw new TypeError('BingoX router: cache key must be a string')
  const key =
    supplied ?? 'route:' + (layout === null ? 'page' : 'layout:' + layout) + ':' + match.url
  return cache.get(
    key,
    // Older adapters call the loader without a shared signal. Check both
    // sides of the await so even those adapters cannot store a late result.
    async (signal = context.signal) => {
      signal.throwIfAborted()
      // Stop retaining parent data when the last cache reader cancels.
      // The producer may keep its own promise pending indefinitely.
      const result = loader({ ...context, signal })
      const value = isThenable(result) ? await waitFor(result, signal, cancelledLoad) : result
      signal.throwIfAborted()
      return value
    },
    {
      signal: context.signal,
      maxAge: policy.maxAge,
      staleWhileRevalidate: policy.staleWhileRevalidate,
    },
  )
}

function loadMatch(
  match: RouteMatch,
  abort: AbortSignal,
  active: () => boolean,
  cache?: RouteCache,
): RouteMatch | typeof cancelledLoad | Promise<RouteMatch | typeof cancelledLoad> {
  const parents: unknown[] = []
  // Each matcher result owns its layout records. Keep intermediate data
  // private until the full chain succeeds, including any async parent.
  const layouts = match.layouts
  const walk = (
    index: number,
  ): RouteMatch | typeof cancelledLoad | Promise<RouteMatch | typeof cancelledLoad> => {
    if (!active()) return cancelledLoad
    while (index < layouts.length && !layouts[index].load) index++
    const page = index === layouts.length
    const target = page ? match : layouts[index]
    const loader = target.load
    if (!loader) return match
    const context = {
      params: match.params,
      query: match.query,
      signal: abort,
      parent: parents.at(-1),
      parents: parents.slice(),
    }
    const value =
      cache && target.cache
        ? cachedLoad(cache, target.cache, match, context, page ? null : index, loader)
        : loader(context)
    const next = (
      result: unknown,
    ): RouteMatch | typeof cancelledLoad | Promise<RouteMatch | typeof cancelledLoad> => {
      if (result === cancelledLoad || !active()) return cancelledLoad
      target.data = result
      if (page) return match
      parents.push(result)
      return walk(index + 1)
    }
    return isThenable(value) ? waitFor(value, abort, cancelledLoad).then(next) : next(value)
  }
  return walk(0)
}

function fromLoaderPayload(match: RouteMatch, payload: LoaderPayload) {
  if (payload.url !== match.url || payload.layouts.length !== match.layouts.length) return
  match.data = payload.data
  match.layouts.forEach((layout, i) => {
    layout.data = payload.layouts[i]
  })
  return match
}

// Match the runtime's callable check, including optional methods and
// callback thenables that return void instead of another promise.
type HasThen<Value> = Value extends unknown
  ? 'then' extends keyof Value
    ? Extract<Value['then'], (...args: never[]) => unknown> extends never
      ? ((...args: never[]) => unknown) extends Value['then']
        ? true
        : false
      : true
    : false
  : never

// Each Object.assign can add another intersection member. Rebuild individual
// keys as well as a single property bag without widening any call signature.
type MetadataParts<Load, Key extends keyof Load = keyof Load> = (
  Key extends unknown ? (part: Pick<Load, Key>) => void : never
) extends (part: infer Parts) => void
  ? Parts
  : never

type EqualShape<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false

// Ordinary assignability loses overloads. A no-argument function returning
// a number also satisfies a context signature returning number | Promise<number>.
// Compare the entire call shape, retaining properties attached to the function.
type SameCalls<Load, Calls> = keyof Load extends never
  ? EqualShape<Load, Calls>
  : EqualShape<Load, Calls & Pick<Load, keyof Load>> extends true
    ? true
    : EqualShape<Load, Calls & MetadataParts<Load>>

type LoaderResult<Load extends RouteLoader> =
  SameCalls<Load, (...args: Parameters<Load>) => ReturnType<Load>> extends true
    ? ReturnType<Load>
    : Load extends {
          (...args: infer First): infer A
          (...args: infer Last): infer B
        }
      ? SameCalls<Load, { (...args: First): A; (...args: Last): B }> extends true
        ? A | B
        : unknown
      : unknown

// A guard can redirect to any page. A potentially asynchronous loader in any
// branch therefore affects the return type of the whole router.
type LoadMayWait<Load, Cache> = Load extends RouteLoader
  ? Cache extends RouteCache
    ? true
    : unknown extends LoaderResult<Load>
      ? true
      : HasThen<LoaderResult<Load>>
  : false
type EntryMayWait<Entry, Cache> =
  | (Entry extends { load?: infer Load; cache?: infer Policy }
      ? LoadMayWait<Load, Policy extends RouteCachePolicy ? Cache : undefined>
      : false)
  | (Entry extends { children: infer Children extends RouteTree }
      ? TreeMayWait<Children, Cache>
      : false)
// Distribute first. Only an erased string index gets the legacy signature.
// A tree with all-optional keys can also be assignable from RouteTree.
type TreeMayWait<Tree extends RouteTree, Cache> = Tree extends unknown
  ? [string, RouteTree] extends [keyof Tree, Tree]
    ? Cache extends RouteCache
      ? true
      : false
    : EntryMayWait<Tree[keyof Tree], Cache>
  : never

/** Create inside a component or root. Synchronous guards and loaders return booleans. */
export function createRouter<
  Tree extends RouteTree,
  Cache extends RouteCache | undefined = undefined,
>(
  routes: Tree,
  options?: RouterOptions<GuardDecision> & { cache?: Cache },
): Router<true extends TreeMayWait<Tree, Cache> ? Navigation : boolean>
export function createRouter(routes: RouteTree, options?: RouterOptions): Router
export function createRouter(routes: RouteTree, options: RouterOptions = {}): Router {
  const { mode = 'hash', base = '/', beforeEach, loaderData, errorView, cache, prefetch } = options
  const hash = mode === 'hash'
  const navigation = createNavigationState(options.restoreState)
  let hydrationData = typeof loaderData === 'string' ? parseLoaderPayload(loaderData) : loaderData
  if (!hash && mode !== 'history') throw new Error('BingoX router: unknown mode')
  if (base.includes('?') || (hash && base !== '/')) {
    throw new Error('BingoX router: base requires a history path without a query')
  }
  const resolve = createMatcher(routes)
  const prefix = hash ? '#' : localURL(base).replace(/\/+$/, '')
  const event = hash ? 'hashchange' : 'popstate'
  const current = signal<string | null>(null)
  const accepted = () => untrack(() => current.value)
  const ignore = () => {}
  const notify = () => window.dispatchEvent(new Event('bingox:location'))
  const outlet: Outlet = signal(null)
  const pending = signal(false)
  const error = signal<unknown>(null)
  const data = signal<unknown>(undefined)
  const dataPending = signal(false)
  const dataError = signal<unknown>(null)
  function loading(active: boolean) {
    pending.value = active
    dataPending.value = active
  }
  const routeFailure = signal<(() => Child) | null>(null)
  let latest: Promise<boolean>
  let running: AbortController | undefined
  let externalPending: Target = null
  let provisional = false
  let hashWrite: string | undefined
  let sequence = 0
  let evaluating = false
  let disposed = false
  const preloads = createPreloads(resolve)

  // Location listeners may navigate synchronously. A restored or committed
  // entry must no longer look like a traversal awaiting a decision.
  function clearExternal() {
    externalPending = null
    provisional = false
  }

  function scheduleRestore(destination: string) {
    if (!navigation) return
    const id = sequence
    const state = history.state
    queueMicrotask(() => {
      if (!disposed && sequence === id && read() === destination) navigation.restore(state)
    })
  }

  function read() {
    let path: string
    if (hash) {
      path = location.hash.slice(1) || '/'
    } else {
      const { pathname, search } = location
      if (pathname !== prefix && !pathname.startsWith(prefix + '/')) return null
      path = (pathname.slice(prefix.length) || '/') + search
    }
    // An unrelated anchor or an out-of-base URL belongs to the host.
    try {
      return localURL(path)
    } catch {
      return null
    }
  }

  const link = (url: string) => prefix + url
  function write(url: string, replace: boolean) {
    if (replace) history.replaceState(history.state, '', link(url))
    else if (hash) {
      const before = location.href
      location.hash = url
      if (before !== location.href) hashWrite = location.href
    } else history.pushState(null, '', link(url))
  }

  // A query control owns only its provisional URL. Preserve host state
  // and the current fragment, and never replace a newer browser location.
  const queryLink = (url: string) => link(url) + (hash ? '' : location.hash)
  function restore(previous: Target, query: boolean, requested = externalPending) {
    if (previous === null) return
    if (!query) {
      write(previous, true)
      notify()
      return
    }
    const actual = read()
    if (actual !== requested && actual !== previous) return
    try {
      // Only legacy controls put the unapproved query into the address bar.
      // An untouched host entry may not use the router's canonical spelling.
      if (actual !== previous) history.replaceState(history.state, '', queryLink(previous))
    } finally {
      notify()
    }
  }

  function guard(
    request: string,
    previous: Target,
    abort: AbortSignal,
    currentRequest: () => boolean,
  ): Target | Promise<Target> {
    if (!beforeEach) return request
    const check = beforeEach
    const seen = new Set<string>()
    const from = previous === null ? null : resolve(previous)
    function step(url: string): Target | Promise<Target> {
      if (seen.has(url) || seen.size >= 16) throw new Error('BingoX router: redirect loop')
      seen.add(url)
      const decide = (action: GuardDecision): Target | Promise<Target> => {
        if (abort.aborted || action === false) return null
        if (action === true || action === undefined) return url
        if (typeof action !== 'string') throw new Error('BingoX router: invalid guard decision')
        return step(localURL(action))
      }
      evaluating = true
      let result: GuardResult
      try {
        result = untrack(() => check(resolve(url), from, abort))
      } finally {
        evaluating = false
      }
      return isThenable(result)
        ? waitFor(result, abort, false).then((action) => (currentRequest() ? decide(action) : null))
        : decide(result)
    }
    return step(request)
  }

  function transition(request: Target, replace: boolean, source: Source): Navigation {
    const external = source !== 'navigate'
    const query = source === 'query'
    const browser = source === 'browser'
    if (disposed) return false
    // Claim the server result on the first attempt, before any guard can
    // deny it, redirect, throw or hand control to another navigation.
    const handoff = hydrationData
    hydrationData = undefined
    const previous = accepted()
    if (!external && externalPending !== null) {
      // Restoration notifies location listeners synchronously. A listener may
      // start a newer navigation and must not roll back this entry a second time.
      const id = sequence
      const target = externalPending
      const wasQuery = provisional
      clearExternal()
      restore(previous, wasQuery, target)
      if (sequence !== id || disposed) return false
    }
    const old = running
    const controller = new AbortController()
    const { signal: abort } = controller
    running = controller
    externalPending = external ? request : null
    provisional = query
    old?.abort(abortReason('Navigation superseded'))
    if (abort.aborted) return false
    loading(false)
    error.value = null
    dataError.value = null
    // A new navigation dismisses a previous route error immediately. The
    // accepted page remains mounted until the new route succeeds.
    routeFailure.value = null

    function finish() {
      if (running === controller) {
        running = undefined
        clearExternal()
        loading(false)
      }
    }
    // A hash write changes location before the browser sends hashchange.
    // Don't let an older guard overwrite a newer destination in that gap.
    // History fragments and host query parameters in hash mode are independent.
    const startURL = read()
    function currentRequest() {
      if (abort.aborted) return false
      if (read() !== startURL) {
        finish()
        controller.abort(abortReason('Location changed'))
        return false
      }
      return true
    }
    function rollback() {
      if (external) restore(previous, query, request)
    }
    function failed(reason: unknown): boolean {
      if (!currentRequest()) return false
      finish()
      error.value = reason
      rollback()
      throw reason
    }
    function apply(destination: Target, loaded: RouteMatch | typeof cancelledLoad) {
      if (!currentRequest()) return false
      if (destination === null) {
        finish()
        rollback()
        return false
      } else {
        if (loaded === cancelledLoad) return false
        routeFailure.value = null
        let written = true
        if (query && previous !== null) {
          // Older query controls write a provisional URL. Newer controls
          // leave the accepted entry intact while authorization is pending.
          if (replace) history.replaceState(history.state, '', queryLink(destination))
          else {
            if (read() !== previous) history.replaceState(history.state, '', queryLink(previous))
            if (destination !== previous)
              history.pushState(history.state, '', queryLink(destination))
          }
        } else if (
          external
            ? destination !== request
            : destination !== previous || replace || read() !== destination
        ) {
          if (!external && !replace && destination !== previous) navigation?.capture()
          write(destination, replace)
        } else written = false
        const same = destination === previous
        const editQuery = query && previous?.split('?')[0] === loaded.path
        if (!same || loaded.load || loaded.layouts.some((entry) => entry.load)) {
          untrack(() => publish(outlet, loaded, same ? 'refresh' : editQuery))
          current.value = destination
          data.value = loaded.data
        }
        if (browser) scheduleRestore(destination)
        // A listener can start another navigation, even one that is denied.
        // Publish the accepted route before exposing its new location.
        if (written) {
          clearExternal()
          notify()
        }
        if (abort.aborted) return false
      }
      finish()
      return true
    }
    function accept(destination: Target): Navigation {
      if (!currentRequest()) return false
      if (destination === null) return apply(destination, cancelledLoad)
      const match = resolve(destination)
      const reportFailure = (reason: unknown) => {
        if (!currentRequest()) return
        dataError.value = reason
        const view =
          match.error ||
          match.layouts.reduce<RouteErrorView | undefined>(
            (view, layout) => layout.error || view,
            errorView,
          )
        if (!view) return
        const retry = async () => {
          if (disposed || routeFailure.value !== failure) return false
          routeFailure.value = null
          return start(match.url, true, 'navigate')
        }
        const failure = () =>
          component(view, {
            error: reason,
            retry,
            params: match.params,
            query: match.query,
            data: match.data,
          })
        routeFailure.value = failure
      }
      let loaded: RouteMatch | typeof cancelledLoad | Promise<RouteMatch | typeof cancelledLoad>
      try {
        loaded =
          (destination === request && handoff && fromLoaderPayload(match, handoff)) ||
          loadMatch(match, abort, currentRequest, cache)
      } catch (reason) {
        reportFailure(reason)
        throw reason
      }
      if (!isThenable(loaded)) return apply(destination, loaded)
      if (currentRequest()) loading(true)
      return loaded.then(
        (value) => apply(destination, value),
        (reason) => {
          reportFailure(reason)
          throw reason
        },
      )
    }
    try {
      if (request === null) {
        outlet.value = null
        current.value = null
        data.value = undefined
        finish()
        return false
      }
      if (external && previous === request) {
        if (browser) scheduleRestore(request)
        finish()
        notify()
        return true
      }
      const result = guard(request, previous, abort, currentRequest)
      if (result instanceof Promise && !abort.aborted) pending.value = true
      // Handle a failure once across both guard and loader. A second rollback
      // could mistake our own restored URL for a superseding navigation.
      const outcome = result instanceof Promise ? result.then(accept) : accept(result)
      return outcome instanceof Promise ? outcome.catch(failed) : outcome
    } catch (reason) {
      return failed(reason)
    }
  }

  function start(request: Target, replace: boolean, source: Source) {
    if (evaluating) throw new Error('BingoX router: return a redirect instead of calling navigate')
    // Aborting the preceding guard can synchronously start another navigation.
    // Only the newest call may publish its completion promise.
    const id = ++sequence
    let result: Navigation
    try {
      result = transition(request, replace, source)
    } catch (reason) {
      if (sequence === id) {
        latest = Promise.reject(reason)
        void latest.catch(ignore)
      }
      throw reason
    }
    const completion = Promise.resolve(result)
    if (sequence === id) latest = completion
    // Browser events have no caller to catch a rejected promise. The same
    // rejection stays observable via ready and the reactive error getter.
    if (source !== 'navigate') void completion.catch(ignore)
    return result
  }

  function preload(url: string, signal?: AbortSignal): Promise<boolean> {
    // Array callbacks receive the numeric position as a second argument.
    if (typeof signal === 'number') signal = undefined
    if (disposed || signal?.aborted) return Promise.resolve(false)
    try {
      return preloads.read(localURL(url), signal)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  function prefetchIntent(change: Event) {
    const anchor =
      change.target instanceof Element ? change.target.closest<HTMLAnchorElement>('a[href]') : null
    if (!anchor || (anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download'))
      return
    const href = anchor.getAttribute('href') || ''
    if (href.startsWith(prefix + '/')) void preload(href.slice(prefix.length)).catch(ignore)
  }

  // A guarded field owns the draft, not the browser entry. Merge successive
  // fields on the same pending destination until the newest guard settles.
  function intent(change: Event) {
    if (!(change instanceof CustomEvent) || change.defaultPrevented || change.detail?.mode !== mode)
      return
    const previous = accepted()
    if ((externalPending !== null && !provisional) || (previous !== null && read() !== previous)) {
      // The browser has left the editing entry. A late change must not
      // overwrite the destination while its traversal guard is pending.
      change.preventDefault()
      notify()
      return
    }
    if (previous === null) return
    const { name, value, push } = change.detail
    if (typeof name !== 'string' || (value !== null && typeof value !== 'string')) return
    change.preventDefault()
    const base = provisional && externalPending ? externalPending : previous
    const query = new URLSearchParams(base.split('?').slice(1).join('?'))
    if (value === null) query.delete(name)
    else query.set(name, value)
    const request = previous.split('?')[0] + (query.size ? '?' + query : '')
    try {
      start(request, !push, 'query')
    } catch {
      // The caller observes synchronous guard failures via ready and error.
    }
  }

  function sync(change: Event) {
    // A previous hash write can fire after a newer guard has started.
    if (change.type === 'hashchange') {
      const to = (change as HashChangeEvent).newURL
      if (!to || to === hashWrite) hashWrite = undefined
      if (to && to !== location.href) return
    }
    const request = read()
    // Traversing identical fragments only fires popstate. Exclude echoes of
    // our own write and let hashchange handle changes to other fragments.
    const traversal = change.type === 'popstate'
    if (hash && traversal && (hashWrite === location.href || request !== accepted())) return
    const query = change.type === 'bingox:query'
    if (
      query &&
      (request === null ||
        (change instanceof CustomEvent && change.detail && change.detail !== mode))
    )
      return
    // A cancelable query event delegates the pending push to this router.
    const push = query && change.cancelable && !change.defaultPrevented
    if (push) change.preventDefault()
    if (request !== null) {
      // A late hashchange from the last accepted navigation must not
      // interrupt a query that is still waiting on that same page.
      if (change.type === 'hashchange' && provisional && request === accepted()) return
      if (externalPending === request && (query || !provisional)) return
      // Back and Forward can select another host entry at the same URL.
      // Let that traversal supersede a pending navigate() before it writes.
      if (
        !(traversal && (running || navigation)) &&
        externalPending === null &&
        request === accepted()
      )
        return
    }
    try {
      start(request, !push, query ? 'query' : 'browser')
    } catch {
      // Errors from synchronous browser guards are available on ready and error.
    }
  }
  onCleanup(() => {
    disposed = true
    preloads.clear()
    listen('removeEventListener')
    try {
      if (provisional) restore(accepted(), true)
    } finally {
      // History can reject a write even after accepting the initial edit.
      running?.abort(abortReason('Router disposed'))
      running = undefined
      loading(false)
    }
  })
  function listen(method: 'addEventListener' | 'removeEventListener') {
    window[method](event, sync)
    if (hash) window[method]('popstate', sync)
    window[method]('bingox:query', sync)
    if (beforeEach) window[method]('bingox:query-intent', intent)
    if (prefetch) {
      window[method]('pointerover', prefetchIntent)
      window[method]('focusin', prefetchIntent)
    }
  }
  start(read(), true, 'browser')
  if (!disposed) listen('addEventListener')
  const routeView = render(outlet)
  const viewWithErrors = () => (routeFailure.value ?? routeView)()
  return {
    get path() {
      return current.value?.split('?')[0] ?? ''
    },
    get url() {
      return current.value
    },
    get ready() {
      return latest
    },
    get pending() {
      return pending.value
    },
    get error() {
      return error.value
    },
    get data() {
      return data.value
    },
    get dataPending() {
      return dataPending.value
    },
    get dataError() {
      return dataError.value
    },
    href: (url: string) => link(localURL(url)),
    navigate: (url: string, replace = false) => start(localURL(url), replace, 'navigate'),
    preload,
    prefetch: preload,
    View: () => viewWithErrors,
  }
}
