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
export type RoutePreload = (signal?: AbortSignal) => unknown | PromiseLike<unknown>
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

// Omitting the loader keeps the mutable 1.7 builders. Passing a loader
// (including explicit undefined) fixes the shape for navigation inference.
type UncachedOptions = RouteOptions & { cache?: undefined }
type BuiltRoute<Load, Policy> = Omit<RouteDefinition, 'load' | 'cache'> & {
  load?: Load
  cache?: Policy
}

/** Define a page with an optional request-aware loader. */
export function route(component: Component<RouteProps>): RouteDefinition
export function route<Load extends RouteLoader | undefined>(
  component: Component<RouteProps>,
  load: Load,
  options?: UncachedOptions,
): BuiltRoute<Load, undefined>
export function route<Load extends RouteLoader | undefined>(
  component: Component<RouteProps>,
  load: Load,
  options?: RouteOptions,
): BuiltRoute<Load, RouteCachePolicy>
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

type BuiltLayout<Tree, Load, Policy> = Omit<LayoutDefinition, 'children' | 'load' | 'cache'> & {
  children: Tree
  load?: Load
  cache?: Policy
}

/** Define a nested layout with an optional request-aware loader. */
export function layout<Tree extends RouteTree>(
  shell: Component<LayoutProps>,
  children: Tree,
): LayoutDefinition & { children: Tree }
export function layout<Tree extends RouteTree, Load extends RouteLoader | undefined>(
  shell: Component<LayoutProps>,
  children: Tree,
  load: Load,
  options?: UncachedOptions,
): BuiltLayout<Tree, Load, undefined>
export function layout<Tree extends RouteTree, Load extends RouteLoader | undefined>(
  shell: Component<LayoutProps>,
  children: Tree,
  load: Load,
  options?: RouteOptions,
): BuiltLayout<Tree, Load, RouteCachePolicy>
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

type Definition =
  (RouteDefinition & { layout?: never }) | (LayoutDefinition & { component?: never })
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
  // A null record reserves a parameterized pattern for duplicate detection.
  const pages = new Map<string, Route | null>()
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
      const parts = partsOf(path)
      const names = path.includes(':') ? parts.filter((part) => part.startsWith(':')) : []
      if (names.includes(':')) throw new Error('BingoX router: unnamed route parameter in ' + path)
      if (names.length > 1 && new Set(names).size !== names.length)
        throw new Error('BingoX router: duplicate route parameter in ' + path)
      const definition: Definition | undefined =
        value && typeof value === 'object' ? value : undefined
      const page = typeof value === 'function' ? value : definition?.component
      if (typeof page === 'function') {
        const wildcard = key === '*'
        const record = {
          pattern: wildcard && !parent ? '*' : path,
          parts: wildcard ? partsOf(parent || '/') : parts,
          layouts,
          page,
          load: definition?.load,
          preload: definition?.preload,
          error: definition?.error,
          cache: definition?.cache,
        }
        if (wildcard) {
          fallback.push(record)
          continue
        }
        if (pages.has(path)) throw new Error('BingoX router: duplicate route ' + path)
        pages.set(path, names.length ? null : record)
        if (names.length) dynamic.push(record)
      } else {
        if (key === '*' || typeof definition?.layout !== 'function')
          throw new Error('BingoX router: expected a page or layout for ' + path)
        const prefix = path.replace(/\/$/, '')
        visit(definition.children, prefix, [
          ...layouts,
          {
            layout: definition.layout,
            load: definition.load,
            preload: definition.preload,
            error: definition.error,
            cache: definition.cache,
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
        record?.layouts.map(({ depth, ...entry }) => ({
          ...entry,
          path: '/' + segments.slice(0, depth).join('/'),
        })) ?? [],
    })
    const exact = pages.get(path)
    if (exact) return result(exact)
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
