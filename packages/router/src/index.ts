import { component, onCleanup, signal, untrack, type Child, type Signal } from 'bingox'
import {
  createMatcher,
  localURL,
  type MatchedLayout,
  type RouteTree,
  type RouteMatch,
} from './match.js'
export {
  matchRoute,
  type LayoutProps,
  type MatchedLayout,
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
}

type Navigation = boolean | Promise<boolean>
export interface Router<Result extends Navigation = Navigation> {
  readonly path: string
  readonly url: string | null
  readonly pending: boolean
  readonly error: unknown
  /** Completion of the latest navigation, including browser-initiated transitions. */
  readonly ready: Promise<boolean>
  href(url: string): string
  navigate(url: string, replace?: boolean): Result
  View(): () => Child
}

type Outlet = Signal<PageSlot | LayoutSlot | null>
interface PageSlot {
  page: RouteMatch['page']
  params: RouteMatch['params']
  query: Signal<URLSearchParams>
}
interface LayoutSlot {
  shell: MatchedLayout
  props: Signal<RouteMatch>
  child: Outlet
}

// Update only the first changed outlet. Mounted ancestors keep their scopes and
// local DOM state, while their params and query getters observe the new match.
function publish(outlet: Outlet, match: RouteMatch, editQuery = false, depth = 0) {
  const shell = match.layouts[depth]
  const old = outlet.value
  if (!shell) {
    // A field editing this page's URL must not remount its own input.
    if (editQuery && old && !('shell' in old)) old.query.value = match.query
    else outlet.value = { page: match.page, params: match.params, query: signal(match.query) }
    return
  }
  if (
    old &&
    'shell' in old &&
    old.shell.layout === shell.layout &&
    old.shell.path === shell.path &&
    old.shell.pattern === shell.pattern
  ) {
    publish(old.child, match, editQuery, depth + 1)
    old.props.value = match
    return
  }
  const child: Outlet = signal(null)
  publish(child, match, false, depth + 1)
  outlet.value = { shell, props: signal(match), child }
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
        })
      : null
  }
}

type Source = 'navigate' | 'browser' | 'query'
type Target = string | null
function isPromise(value: GuardResult): value is PromiseLike<GuardDecision> {
  return value != null && typeof (value as PromiseLike<GuardDecision>).then === 'function'
}

// Race the raw promise before attaching any closures that reference the
// navigation. A guard can share a never-settling promise across many routers.
function waitForGuard(result: PromiseLike<GuardDecision>, abort: AbortSignal) {
  let cancel!: () => void
  const cancelled = new Promise<false>((resolve) => {
    cancel = () => resolve(false)
    abort.addEventListener('abort', cancel, { once: true })
    if (abort.aborted) cancel()
  })
  return Promise.race([result, cancelled]).finally(() => abort.removeEventListener('abort', cancel))
}

/** Create inside a component or root. Fully synchronous guards still return booleans. */
export function createRouter(
  routes: RouteTree,
  options?: RouterOptions<GuardDecision>,
): Router<boolean>
export function createRouter(routes: RouteTree, options?: RouterOptions): Router
export function createRouter(routes: RouteTree, options: RouterOptions = {}): Router {
  const { mode = 'hash', base = '/', beforeEach } = options
  if (mode !== 'hash' && mode !== 'history') throw new Error('BingoX router: unknown mode')
  if (base.includes('?') || (mode === 'hash' && base !== '/')) {
    throw new Error('BingoX router: base requires a history path without a query')
  }
  const resolve = createMatcher(routes)
  const prefix = localURL(base).replace(/\/+$/, '')
  const event = mode === 'hash' ? 'hashchange' : 'popstate'
  const current = signal<string | null>(null)
  const outlet: Outlet = signal(null)
  const pending = signal(false)
  const error = signal<unknown>(null)
  let latest: Promise<boolean>
  let running: AbortController | undefined
  let externalPending: Target = null
  let provisional = false
  let hashWrite: string | undefined
  let sequence = 0
  let evaluating = false
  let disposed = false

  function read() {
    let path: string
    if (mode === 'hash') {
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

  const link = (url: string) => (mode === 'hash' ? '#' : prefix) + url
  function write(url: string, replace: boolean) {
    if (replace) history.replaceState(history.state, '', link(url))
    else if (mode === 'hash') {
      const before = location.href
      location.hash = url
      if (before !== location.href) hashWrite = location.href
    } else history.pushState(null, '', link(url))
    // Notify query models after programmatic writes, redirects and rollbacks.
    // This is distinct from a field edit, which must run the router guards.
    window.dispatchEvent(new Event('bingox:location'))
  }

  // A query control owns only its provisional URL. Preserve host state
  // and the current fragment, and never replace a newer browser location.
  const queryLink = (url: string) => link(url) + (mode === 'history' ? location.hash : '')
  function restoreQuery(previous: Target, requested = externalPending) {
    const actual = read()
    if (previous === null || (actual !== requested && actual !== previous)) return
    try {
      // Only legacy controls put the unapproved query into the address bar.
      // An untouched host entry may not use the router's canonical spelling.
      if (actual !== previous) history.replaceState(history.state, '', queryLink(previous))
    } finally {
      window.dispatchEvent(new Event('bingox:location'))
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
      return isPromise(result)
        ? waitForGuard(result, abort).then((action) => (currentRequest() ? decide(action) : null))
        : decide(result)
    }
    return step(request)
  }

  function transition(request: Target, replace: boolean, source: Source): Navigation {
    const external = source !== 'navigate'
    if (disposed) return false
    const previous = untrack(() => current.value)
    if (!external && externalPending !== null && previous !== null) {
      if (provisional) restoreQuery(previous)
      else write(previous, true)
    }
    const old = running
    const controller = new AbortController()
    const { signal: abort } = controller
    running = controller
    externalPending = external ? request : null
    provisional = source === 'query'
    old?.abort()
    if (abort.aborted) return false
    pending.value = false
    error.value = null

    function finish() {
      running = undefined
      externalPending = null
      provisional = false
      pending.value = false
    }
    // A hash write changes location before the browser sends hashchange.
    // Don't let an older guard overwrite a newer destination in that gap.
    const startURL = beforeEach ? read() : null
    function currentRequest() {
      if (abort.aborted) return false
      if (beforeEach && read() !== startURL) {
        finish()
        controller.abort()
        return false
      }
      return true
    }
    function rollback() {
      if (previous === null || !external) return
      if (source === 'query') restoreQuery(previous, request)
      else write(previous, true)
    }
    function failed(reason: unknown): boolean {
      if (!currentRequest()) return false
      finish()
      error.value = reason
      rollback()
      throw reason
    }
    function accept(destination: Target) {
      if (!currentRequest()) return false
      if (destination === null) {
        rollback()
      } else {
        if (source === 'query' && previous !== null) {
          // Older query controls write a provisional URL. Newer controls
          // leave the accepted entry intact while authorization is pending.
          if (replace) history.replaceState(history.state, '', queryLink(destination))
          else {
            if (read() !== previous) history.replaceState(history.state, '', queryLink(previous))
            if (destination !== previous)
              history.pushState(history.state, '', queryLink(destination))
          }
          window.dispatchEvent(new Event('bingox:location'))
        } else if (external ? destination !== request : destination !== previous || replace)
          write(destination, replace)
        if (destination !== previous) {
          const match = resolve(destination)
          const editQuery = source === 'query' && previous?.split('?')[0] === match.path
          untrack(() => publish(outlet, match, editQuery))
          current.value = destination
        }
      }
      finish()
      return destination !== null
    }
    try {
      if (request === null) {
        outlet.value = null
        current.value = null
        finish()
        return false
      }
      if (external && previous === request) {
        finish()
        window.dispatchEvent(new Event('bingox:location'))
        return true
      }
      const result = guard(request, previous, abort, currentRequest)
      if (!(result instanceof Promise)) return accept(result)
      if (!abort.aborted) pending.value = true
      return result.then(accept).catch(failed)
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
        void latest.catch(() => {})
      }
      throw reason
    }
    const completion = Promise.resolve(result)
    if (sequence === id) latest = completion
    // Browser events have no caller to catch a rejected promise. The same
    // rejection stays observable via ready and the reactive error getter.
    if (source !== 'navigate') void completion.catch(() => {})
    return result
  }

  // A guarded field owns the draft, not the browser entry. Merge successive
  // fields on the same pending destination until the newest guard settles.
  function intent(change: Event) {
    if (!(change instanceof CustomEvent) || change.defaultPrevented || change.detail?.mode !== mode)
      return
    const previous = untrack(() => current.value)
    if ((externalPending !== null && !provisional) || (previous !== null && read() !== previous)) {
      // The browser has left the editing entry. A late change must not
      // overwrite the destination while its traversal guard is pending.
      change.preventDefault()
      window.dispatchEvent(new Event('bingox:location'))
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
      if (change.type === 'hashchange' && provisional && request === untrack(() => current.value))
        return
      if (externalPending === request && (query || !provisional)) return
      // Back and Forward can select another host entry at the same URL.
      // Let that traversal supersede a pending navigate() before it writes.
      const traversal = change.type === 'popstate' && running !== undefined
      if (!traversal && externalPending === null && request === untrack(() => current.value)) return
    }
    try {
      start(request, !push, query ? 'query' : 'browser')
    } catch {
      // Errors from synchronous browser guards are available on ready and error.
    }
  }
  // Traversing identical fragments only fires popstate. Exclude echoes of
  // our own write and let hashchange handle changes to other fragments.
  function sameHashTraversal(change: Event) {
    if (running && hashWrite !== location.href && read() === untrack(() => current.value))
      sync(change)
  }
  onCleanup(() => {
    disposed = true
    window.removeEventListener(event, sync)
    window.removeEventListener('popstate', sameHashTraversal)
    window.removeEventListener('bingox:query', sync)
    window.removeEventListener('bingox:query-intent', intent)
    try {
      if (provisional) restoreQuery(untrack(() => current.value))
    } finally {
      // History can reject a write even after accepting the initial edit.
      running?.abort()
      running = undefined
      pending.value = false
    }
  })
  start(read(), true, 'browser')
  if (!disposed) {
    window.addEventListener(event, sync)
    if (mode === 'hash' && beforeEach) window.addEventListener('popstate', sameHashTraversal)
    window.addEventListener('bingox:query', sync)
    if (beforeEach) window.addEventListener('bingox:query-intent', intent)
  }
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
    href: (url: string) => link(localURL(url)),
    navigate: (url: string, replace = false) => start(localURL(url), replace, 'navigate'),
    View: () => render(outlet),
  }
}
