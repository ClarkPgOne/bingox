import type { Child, Component } from 'bingox'

export type RouteLoadContext = {
  params: Record<string, string>
  query: URLSearchParams
  signal: AbortSignal
  /** The nearest parent loader result, if one exists. */
  parent: unknown
  /** All ancestor loader results, ordered from the outer layout inward. */
  parents: readonly unknown[]
}
export type RouteLoader<T = unknown> = (context: RouteLoadContext) => T | PromiseLike<T>
/** Load route code or other static resources without mounting the route. */
export type RoutePreload = () => unknown | PromiseLike<unknown>
/** Build a stable cache key for one route loader invocation. */
export type RouteCacheKey = string | ((context: RouteLoadContext) => string)
/** Optional freshness policy for a route loader. */
export interface RouteCachePolicy {
  key?: RouteCacheKey
  maxAge?: number
  staleWhileRevalidate?: number
}
/** Render a recoverable route failure without replacing the accepted page. */
export type RouteErrorView = Component<RouteErrorProps>
export interface RouteErrorProps extends RouteProps {
  error: unknown
  retry: () => Promise<boolean>
}
export interface RouteOptions {
  preload?: RoutePreload
  error?: RouteErrorView
  cache?: RouteCachePolicy
}
export type RouteProps = { params: Record<string, string>; query: URLSearchParams; data?: unknown }
export type Routes = Record<string, RouteEntry>
export interface LayoutProps extends RouteProps {
  /** A reactive outlet. Render once inside the layout. */
  children: () => Child
}
export interface RouteDefinition {
  component: Component<RouteProps>
  load?: RouteLoader
  preload?: RoutePreload
  error?: RouteErrorView
  cache?: RouteCachePolicy
}
export interface LayoutDefinition {
  layout: Component<LayoutProps>
  children: RouteTree
  load?: RouteLoader
  preload?: RoutePreload
  error?: RouteErrorView
  cache?: RouteCachePolicy
}
export type RouteEntry = Component<RouteProps> | RouteDefinition | LayoutDefinition
export interface RouteTree {
  [path: string]: RouteEntry
}
export interface MatchedLayout {
  pattern: string
  path: string
  layout: Component<LayoutProps>
  load?: RouteLoader
  preload?: RoutePreload
  error?: RouteErrorView
  cache?: RouteCachePolicy
  data?: unknown
}
export interface RouteMatch extends RouteProps {
  url: string
  path: string
  pattern: string | null
  page: Component<RouteProps> | undefined
  load?: RouteLoader
  preload?: RoutePreload
  error?: RouteErrorView
  cache?: RouteCachePolicy
  data?: unknown
  layouts: readonly MatchedLayout[]
}

/** Define a page with an optional request-aware loader. */
export function route(
  component: Component<RouteProps>,
  load?: RouteLoader,
  options?: RouteOptions,
): RouteDefinition {
  return {
    component,
    load,
    preload: options?.preload,
    error: options?.error,
    cache: options?.cache,
  }
}

/** Define a nested layout with an optional request-aware loader. */
export function layout(
  shell: Component<LayoutProps>,
  children: RouteTree,
  load?: RouteLoader,
  options?: RouteOptions,
): LayoutDefinition {
  return {
    layout: shell,
    children,
    load,
    preload: options?.preload,
    error: options?.error,
    cache: options?.cache,
  }
}

// Resolve dot segments before adding the deployment prefix. Avoid hrefs that can
// turn into network-path references, including after URL normalization.
export function localURL(url: string) {
  if (!url.startsWith('/') || url.startsWith('//') || /[\\#\t\r\n]/.test(url)) {
    throw new Error('BingoX router: expected a path starting with / and no origin or fragment')
  }
  const { pathname, search } = new URL(url, 'https://bingo.invalid')
  if (pathname.startsWith('//')) throw new Error('BingoX router: invalid path')
  return pathname + search
}

type Layout = Omit<MatchedLayout, 'path'> & { depth: number }
type Route = {
  pattern: string
  parts: string[]
  layouts: Layout[]
  page: Component<RouteProps>
  load?: RouteLoader
  preload?: RoutePreload
  error?: RouteErrorView
  cache?: RouteCachePolicy
}
const partsOf = (path: string) => (path === '/' ? [] : path.slice(1).split('/'))

function isLayoutDefinition(value: RouteEntry): value is LayoutDefinition {
  return typeof value === 'object' && value !== null && 'layout' in value
}

function isRouteDefinition(value: RouteEntry): value is RouteDefinition {
  return typeof value === 'object' && value !== null && 'component' in value
}

function capture(parts: string[], segments: string[]) {
  const params: Record<string, string> = Object.create(null)
  for (const [i, part] of parts.entries()) {
    if (part.startsWith(':')) {
      if (!segments[i]) return
      try {
        params[part.slice(1)] = decodeURIComponent(segments[i])
      } catch {
        return
      }
    } else if (part !== segments[i]) return
  }
  return params
}

// Flatten once per router. Never cache request-specific parameter or query objects.
export function createMatcher(routes: RouteTree) {
  const pages = new Map<string, Route>()
  const dynamic: Route[] = []
  const fallback: Route[] = []
  const ancestors = new Set<RouteTree>()

  function visit(table: RouteTree, parent: string, layouts: Layout[]) {
    if (!table || typeof table !== 'object' || ancestors.has(table))
      throw new Error('BingoX router: invalid or circular route tree')
    ancestors.add(table)
    const entries = Object.entries(table)
    // A literal child can still have a parameterized parent. Prefer it to
    // dynamic siblings just as we do for an exact flat page.
    if (layouts.length)
      entries.sort(([a], [b]) => Number(a.includes(':')) - Number(b.includes(':')))
    for (const [key, value] of entries) {
      if (
        key !== '*' &&
        ((!layouts.length && !key.startsWith('/')) || key.includes('//') || /[?#\\]/.test(key))
      )
        throw new Error('BingoX router: invalid route pattern ' + key)
      const child = key.replace(/^\//, '')
      const path = child ? parent + '/' + child : parent || '/'
      if (path.includes(':')) {
        const names = partsOf(path).filter((part) => part.startsWith(':'))
        if (names.includes(':'))
          throw new Error('BingoX router: unnamed route parameter in ' + path)
        if (new Set(names).size !== names.length)
          throw new Error('BingoX router: duplicate route parameter in ' + path)
      }
      const page =
        typeof value === 'function' ? value : isRouteDefinition(value) ? value.component : null
      if (typeof page === 'function') {
        if (key === '*') {
          fallback.push({
            pattern: parent ? parent + '/*' : '*',
            parts: partsOf(parent || '/'),
            layouts,
            page,
            load: isRouteDefinition(value) ? value.load : undefined,
            preload: isRouteDefinition(value) ? value.preload : undefined,
            error: isRouteDefinition(value) ? value.error : undefined,
            cache: isRouteDefinition(value) ? value.cache : undefined,
          })
          continue
        }
        if (pages.has(path)) throw new Error('BingoX router: duplicate route ' + path)
        const record = {
          pattern: path,
          parts: partsOf(path),
          layouts,
          page,
          load: isRouteDefinition(value) ? value.load : undefined,
          preload: isRouteDefinition(value) ? value.preload : undefined,
          error: isRouteDefinition(value) ? value.error : undefined,
          cache: isRouteDefinition(value) ? value.cache : undefined,
        }
        pages.set(path, record)
        if (record.parts.some((p) => p.startsWith(':'))) dynamic.push(record)
      } else {
        if (key === '*' || !isLayoutDefinition(value) || typeof value.layout !== 'function')
          throw new Error('BingoX router: expected a page or layout for ' + path)
        const prefix = path.replace(/\/$/, '')
        visit(value.children, prefix, [
          ...layouts,
          {
            layout: value.layout,
            load: value.load,
            preload: value.preload,
            error: value.error,
            cache: value.cache,
            pattern: prefix || '/',
            depth: partsOf(prefix || '/').length,
          },
        ])
      }
    }
    ancestors.delete(table)
  }
  visit(routes, '', [])
  fallback.sort((a, b) => b.parts.length - a.parts.length || b.layouts.length - a.layouts.length)

  return function resolve(url: string): RouteMatch {
    const [path, ...search] = url.split('?')
    const query = new URLSearchParams(search.join('?'))
    const segments = partsOf(path)
    const result = (record?: Route, params: Record<string, string> = {}): RouteMatch => ({
      url,
      path,
      pattern: record?.pattern ?? null,
      params,
      query,
      page: record?.page,
      load: record?.load,
      preload: record?.preload,
      error: record?.error,
      cache: record?.cache,
      layouts:
        record?.layouts.map(({ pattern, layout, load, preload, error, cache, depth }) => ({
          pattern,
          layout,
          load,
          preload,
          error,
          cache,
          path: '/' + segments.slice(0, depth).join('/'),
        })) ?? [],
    })
    const exact = pages.get(path)
    if (exact && !exact.parts.some((p) => p.startsWith(':'))) return result(exact)
    for (const record of dynamic) {
      if (segments.length !== record.parts.length) continue
      const params = capture(record.parts, segments)
      if (params) return result(record, params)
    }
    for (const record of fallback) {
      if (segments.length < record.parts.length) continue
      const params = capture(record.parts, segments)
      if (params) return result(record, params)
    }
    return result()
  }
}

/** Match an application path on the server or in a browser without setting up a listener. */
export function matchRoute(routes: RouteTree, url: string): RouteMatch {
  return createMatcher(routes)(localURL(url))
}
