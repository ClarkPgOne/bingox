import { afterEach, expect, it, vi } from 'vitest'
import { createRoot, effect, flushSync } from 'bingox'
import { createRouter, matchRoute, type RouterOptions, type Routes } from '@bingox/router'

const routes: Routes = {
  '/': () => 'Home',
  '/item/:id': ({ params, query }) => params.id + '/' + query.getAll('tag').join(','),
  '/item/new': () => 'Create',
  '/login': () => 'Login',
  '*': () => 'Missing',
}

const cleanups: (() => void)[] = []
function setup(options?: RouterOptions) {
  return createRoot((dispose) => {
    cleanups.push(dispose)
    const router = createRouter(routes, options)
    const view = router.View()
    const rendered: unknown[] = []
    effect(() => {
      rendered.push(view())
    })
    return { router, rendered, dispose }
  })
}

afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose()
  history.replaceState(null, '', '/')
})

it('matches server paths without a browser and isolates each request', () => {
  vi.stubGlobal('window', undefined)
  vi.stubGlobal('location', undefined)
  try {
    const a = matchRoute(routes, '/item/blue%2Fgrey?tag=one?two&tag=3')
    expect(a.params.id).toBe('blue/grey')
    expect(a.path).toBe('/item/blue%2Fgrey')
    expect(a.query.getAll('tag')).toEqual(['one?two', '3'])
    expect(a.pattern).toBe('/item/:id')
    a.query.delete('tag')
    expect(matchRoute(routes, a.url).query.size).toBe(2)
    expect(matchRoute(routes, '/item/new').page).toBe(routes['/item/new'])
    expect(matchRoute(routes, '/item/%ZZ').pattern).toBe('*')
    expect(matchRoute({}, '/unknown')).toMatchObject({ page: undefined, pattern: null })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('distinguishes a literal colon in a path from a parameter pattern during exact lookup', () => {
  const tree = { '/file:log': () => 'log', '/:name': () => 'named', '*': () => 'other' }
  expect(matchRoute(tree, '/file:log')).toMatchObject({ pattern: '/file:log', params: {} })
  expect(matchRoute(tree, '/:name')).toMatchObject({ pattern: '/:name', params: { name: ':name' } })
  expect(matchRoute(tree, '/%ZZ').pattern).toBe('*')
  expect(() =>
    matchRoute(
      {
        '/report/:id': () => 'one',
        '/report': { layout: () => 'parent', children: { ':id': () => 'two' } },
      },
      '/report/3',
    ),
  ).toThrow(/duplicate route/)
})

it('preserves hash links, redirects on initial load and removes the hash listener', () => {
  history.replaceState({ data: 1 }, '', '/static.html#/private')
  const { router, rendered, dispose } = setup({
    beforeEach: ({ path }) => (path === '/private' ? '/login' : true),
  })
  expect(rendered).toEqual(['Login'])
  expect(router.href('/item/red chair?tag=test')).toBe('#/item/red%20chair?tag=test')
  expect(location.hash).toBe('#/login')
  expect(history.state).toEqual({ data: 1 })
  history.replaceState(null, '', '#/item/new')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  flushSync()
  expect(rendered).toEqual(['Login', 'Create'])
  dispose()
  history.replaceState(null, '', '#/login')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  expect(router.path).toBe('/item/new')
})

it('handles deep links, query changes, replacement and actual back/forward traversal', async () => {
  history.replaceState({ original: true }, '', '/shop/item/a?tag=one')
  const { router, rendered, dispose } = setup({ mode: 'history', base: '/shop/' })
  expect(rendered).toEqual(['a/one'])
  expect(router.path).toBe('/item/a')
  expect(router.url).toBe('/item/a?tag=one')
  expect(router.href('/item/new')).toBe('/shop/item/new')
  const length = history.length
  router.navigate('/item/a?tag=two&tag=three', true)
  flushSync()
  expect(history.state).toEqual({ original: true })
  expect(history.length).toBe(length)
  expect(location.search).toBe('?tag=two&tag=three')
  router.navigate('/item/new')
  flushSync()
  expect(location.pathname).toBe('/shop/item/new')
  expect(history.length).toBe(length + 1)
  const move = async (step: number) => {
    const changed = new Promise<void>((done) => {
      window.addEventListener('popstate', () => done(), { once: true })
    })
    history.go(step)
    await changed
    flushSync()
  }
  await move(-1)
  expect(router.path).toBe('/item/a')
  await move(1)
  expect(rendered).toEqual(['a/one', 'a/two,three', 'Create', 'a/two,three', 'Create'])
  dispose()
  history.replaceState(null, '', '/shop/')
  window.dispatchEvent(new PopStateEvent('popstate'))
  expect(router.path).toBe('/item/new')
})

it('confines navigation to the application base and yields to unrelated history entries', () => {
  history.replaceState(null, '', '/shopper')
  const { router, rendered } = setup({ mode: 'history', base: '/shop' })
  expect(router.url).toBeNull()
  expect(rendered).toEqual([null])
  expect(router.href('/%2e%2e/path')).toBe('/shop/path')
  for (const bad of [
    'https://other.invalid/',
    '//other',
    '/a/..//other',
    '/\\other',
    'relative',
    '/a#b',
  ]) {
    expect(() => router.navigate(bad)).toThrow(/BingoX router/)
  }
  expect(location.pathname).toBe('/shopper')
  router.navigate('/', true)
  flushSync()
  history.replaceState(null, '', '/shop')
  window.dispatchEvent(new PopStateEvent('popstate'))
  expect(router.path).toBe('/')
  history.replaceState(null, '', '/other')
  window.dispatchEvent(new PopStateEvent('popstate'))
  flushSync()
  expect(rendered).toEqual([null, 'Home', null])
  expect(() => setup({ base: '/wrong' })).toThrow(/base/)
  expect(() => setup({ mode: 'history', base: '/shop?q=1' })).toThrow(/base/)
})

it('runs chained guards before writing and restores a cancelled history transition', () => {
  const calls: Array<[string, string | undefined]> = []
  const { router, rendered } = setup({
    mode: 'history',
    beforeEach(to, from) {
      calls.push([to.url, from?.url])
      if (to.path === '/locked') return false
      if (to.path === '/item/new') return '/private'
      if (to.path === '/private') return '/login'
    },
  })
  const push = vi.spyOn(history, 'pushState')
  expect(router.navigate('/locked')).toBe(false)
  expect(router.navigate('/item/new')).toBe(true)
  flushSync()
  expect(calls).toEqual([
    ['/', undefined],
    ['/locked', '/'],
    ['/item/new', '/'],
    ['/private', '/'],
    ['/login', '/'],
  ])
  expect(push).toHaveBeenCalledOnce()
  expect(rendered).toEqual(['Home', 'Login'])
  history.replaceState(null, '', '/locked')
  window.dispatchEvent(new PopStateEvent('popstate'))
  flushSync()
  expect(location.pathname).toBe('/login')
  expect(router.path).toBe('/login')
  expect(rendered).toEqual(['Home', 'Login'])
})

it('fails closed on the initial route and rejects loops, nested navigation and invalid guard values', () => {
  const { router, rendered } = setup({
    beforeEach(to) {
      if (to.path === '/') return false
      if (to.path === '/a') return '/b'
      if (to.path === '/b') return '/a'
      if (to.path === '/growing') return to.url + '?'
      if (to.path === '/reenter') router.navigate('/login')
      if (to.path === '/invalid') return 123 as unknown as boolean
    },
  })
  expect(rendered).toEqual([null])
  expect(router.url).toBeNull()
  expect(() => router.navigate('/a')).toThrow(/redirect loop/)
  expect(() => router.navigate('/growing?start')).toThrow(/redirect loop/)
  expect(() => router.navigate('/reenter')).toThrow(/return a redirect/)
  expect(() => router.navigate('/invalid')).toThrow(/invalid guard decision/)
  expect(location.hash).toBe('')
  expect(router.navigate('/login', true)).toBe(true)
  flushSync()
  expect(rendered).toEqual([null, 'Login'])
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

it('guards initial rendering, redirects through mixed decisions and tracks pending state', async () => {
  history.replaceState({ keep: 1 }, '', '/shop/item/3')
  const initial = deferred<boolean>()
  const paths: string[] = []
  const { router, rendered } = setup({
    mode: 'history',
    base: '/shop',
    beforeEach(to, from) {
      paths.push((from?.url ?? '-') + ' -> ' + to.url)
      if (to.path === '/item/3') return initial.promise
      if (to.path === '/locked') return Promise.resolve('/private')
      if (to.path === '/private') return '/login'
      if (to.path === '/login') return Promise.resolve(true)
    },
  })
  expect(router.pending).toBe(true)
  expect(router.url).toBeNull()
  expect(rendered).toEqual([null])
  initial.resolve(true)
  await expect(router.ready).resolves.toBe(true)
  expect(router.pending).toBe(false)
  expect(rendered).toEqual([null, '3/'])
  const push = vi.spyOn(history, 'pushState')
  const move = router.navigate('/locked')
  expect(router.url).toBe('/item/3')
  expect(location.pathname).toBe('/shop/item/3')
  expect(router.pending).toBe(true)
  await expect(move).resolves.toBe(true)
  expect(paths).toEqual([
    '- -> /item/3',
    '/item/3 -> /locked',
    '/item/3 -> /private',
    '/item/3 -> /login',
  ])
  expect(location.pathname).toBe('/shop/login')
  expect(push).toHaveBeenCalledOnce()
  expect(rendered).toEqual([null, '3/', 'Login'])
})

it('cancels superseded or disposed asynchronous guards even when a guard never resolves', async () => {
  const slow = deferred<string>()
  const signals: AbortSignal[] = []
  const calls: string[] = []
  const { router, dispose } = setup({
    mode: 'history',
    beforeEach(to, _from, signal) {
      calls.push(to.path)
      if (to.path === '/slow') {
        signals.push(signal)
        return slow.promise
      }
      if (to.path === '/stall') {
        signals.push(signal)
        return new Promise<boolean>(() => {})
      }
    },
  })
  const old = router.navigate('/slow')
  const stalled = router.navigate('/stall')
  expect(signals[0].aborted).toBe(true)
  await expect(old).resolves.toBe(false)
  expect(router.pending).toBe(true)
  expect(router.navigate('/login')).toBe(true)
  await expect(stalled).resolves.toBe(false)
  slow.resolve('/unexpected')
  await Promise.resolve()
  expect(calls).not.toContain('/unexpected')
  expect(router.url).toBe('/login')
  expect(signals[1].aborted).toBe(true)
  const disposed = router.navigate('/stall')
  dispose()
  expect(signals[2].aborted).toBe(true)
  await expect(disposed).resolves.toBe(false)
  expect(router.pending).toBe(false)
  expect(router.navigate('/')).toBe(false)
  expect(location.pathname).toBe('/login')
})

it('rejects invalid asynchronous redirects and decisions without writing a history entry', async () => {
  const { router } = setup({
    mode: 'history',
    beforeEach(to) {
      if (to.path === '/loop') return Promise.resolve('/loop')
      if (to.path === '/remote') return Promise.resolve('//other.invalid')
      if (to.path === '/invalid') return Promise.resolve(42 as unknown as boolean)
      if (to.path === '/deny') return Promise.resolve(false)
    },
  })
  const pushes = vi.spyOn(history, 'pushState')
  await expect(router.navigate('/loop')).rejects.toThrow(/redirect loop/)
  await expect(router.navigate('/remote')).rejects.toThrow(/expected a path/)
  await expect(router.navigate('/invalid')).rejects.toThrow(/invalid guard decision/)
  expect(router.error).toBeInstanceOf(Error)
  await expect(router.navigate('/deny')).resolves.toBe(false)
  expect(pushes).not.toHaveBeenCalled()
  expect(router.pending).toBe(false)
  expect(router.error).toBeNull()
  expect(router.url).toBe('/')
})

it('recovers from initial and browser guard failures, exposes errors and handles leaving the base', async () => {
  history.replaceState(null, '', '/shop/bad')
  const fault = new Error('offline')
  const { router, rendered } = setup({
    mode: 'history',
    base: '/shop',
    beforeEach(to) {
      if (to.path === '/bad') return Promise.reject(fault)
      if (to.path === '/stall') return new Promise<boolean>(() => {})
      if (to.path === '/deny') return Promise.resolve(false)
    },
  })
  await expect(router.ready).rejects.toBe(fault)
  expect(router.error).toBe(fault)
  expect(router.url).toBeNull()
  expect(router.navigate('/login', true)).toBe(true)
  expect(router.error).toBeNull()
  const change = (url: string) => {
    history.replaceState({ key: 'existing' }, '', url)
    window.dispatchEvent(new PopStateEvent('popstate'))
    return router.ready
  }
  await expect(change('/shop/deny')).resolves.toBe(false)
  expect(location.pathname).toBe('/shop/login')
  await expect(change('/shop/bad')).rejects.toBe(fault)
  expect(location.pathname).toBe('/shop/login')
  expect(history.state).toEqual({ key: 'existing' })
  expect(router.url).toBe('/login')
  const stale = change('/shop/stall')
  await expect(change('/host')).resolves.toBe(false)
  await expect(stale).resolves.toBe(false)
  expect(location.pathname).toBe('/host')
  expect(router.url).toBeNull()
  expect(rendered).toEqual([null, 'Login', null])
})

it.each(['history', 'hash'] as const)(
  'cancels programmatic %s navigation on traversal between identical URLs',
  async (mode) => {
    const url = mode === 'hash' ? '/host?keep=1#/item/new' : '/item/new#host'
    history.replaceState({ entry: 1 }, '', url)
    history.pushState({ entry: 2 }, '', url)
    const original = location.href
    const decisions = [deferred<boolean>(), deferred<boolean>()]
    const signals: AbortSignal[] = []
    const { router, rendered } = setup({
      mode,
      beforeEach(to, _from, signal) {
        if (to.path === '/login') {
          signals.push(signal)
          return decisions[signals.length - 1].promise
        }
      },
    })

    // Idle host events should not replace the router's latest completion.
    const ready = router.ready
    window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
    expect(router.ready).toBe(ready)

    for (const [index, direction] of [-1, 1].entries()) {
      const navigation = router.navigate('/login', direction === 1)
      expect(router.pending).toBe(true)
      const popped = new Promise<void>((resolve) =>
        window.addEventListener('popstate', () => resolve(), { once: true }),
      )
      history.go(direction)
      await popped
      expect(signals[index].aborted).toBe(true)
      expect(router.pending).toBe(false)
      await expect(navigation).resolves.toBe(false)
      await expect(router.ready).resolves.toBe(true)
      decisions[index].resolve(true)
      await Promise.resolve()
      flushSync()
      expect(history.state).toEqual({ entry: index + 1 })
      expect(location.href).toBe(original)
      expect(router.url).toBe('/item/new')
      expect(rendered).toEqual(['Create'])
    }
  },
)

it('handles hash echoes, external cancellation and supersession without stale writes', async () => {
  const first = deferred<boolean>()
  const second = deferred<boolean>()
  const { router } = setup({
    beforeEach(to) {
      if (to.path === '/wait') return first.promise
      if (to.path === '/login') return second.promise
      if (to.path === '/deny') return Promise.resolve(false)
    },
  })
  router.navigate('/item/new')
  const wait = router.navigate('/wait')
  // The hash write above can echo popstate before its queued hashchange.
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  expect(router.pending).toBe(true)
  first.resolve(true)
  await expect(wait).resolves.toBe(true)
  expect(location.hash).toBe('#/wait')
  history.replaceState(null, '', '#/login')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  const stale = router.ready
  await expect(router.navigate('/deny')).resolves.toBe(false)
  second.resolve(true)
  await expect(stale).resolves.toBe(false)
  expect(location.hash).toBe('#/wait')
  expect(router.path).toBe('/wait')
})

it('restores opt-in scroll state after a back traversal', async () => {
  history.replaceState(null, '', '/item/new')
  const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  Object.defineProperty(window, 'scrollX', { configurable: true, value: 12 })
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 18 })
  const { router } = setup({ mode: 'history', restoreState: { scroll: true } })
  await expect(router.ready).resolves.toBe(true)

  expect(router.navigate('/login')).toBe(true)
  Object.defineProperty(window, 'scrollX', { configurable: true, value: 45 })
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 54 })
  expect(router.navigate('/item/new')).toBe(true)

  const popped = new Promise<void>((resolve) =>
    window.addEventListener('popstate', () => resolve(), { once: true }),
  )
  history.go(-1)
  await popped
  await expect(router.ready).resolves.toBe(true)
  flushSync()
  await vi.waitFor(() => expect(router.path).toBe('/login'))
  expect(scrollTo).toHaveBeenLastCalledWith(45, 54)
  scrollTo.mockRestore()
})

it('keeps a browser URL chosen before the pending hash guard settles', async () => {
  const slow = deferred<boolean>()
  const { router } = setup({ beforeEach: ({ path }) => (path === '/slow' ? slow.promise : true) })
  const move = router.navigate('/slow')
  location.hash = '/login'
  slow.resolve(true)
  await expect(move).resolves.toBe(false)
  expect(location.hash).toBe('#/login')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  expect(router.url).toBe('/login')
})

it('keeps ready attached to a newer navigation started synchronously during abort', async () => {
  const resume = deferred<boolean>()
  let replacement: boolean | Promise<boolean> | undefined
  const { router } = setup({
    mode: 'history',
    beforeEach(to, _from, signal) {
      if (to.path === '/old') {
        signal.addEventListener(
          'abort',
          () => {
            replacement = router.navigate('/login')
          },
          { once: true },
        )
        return new Promise<boolean>(() => {})
      }
      if (to.path === '/login') return resume.promise
    },
  })
  const original = router.navigate('/old')
  const interrupted = router.navigate('/interrupted')
  expect(interrupted).toBe(false)
  await expect(original).resolves.toBe(false)
  expect(router.pending).toBe(true)
  expect(router.ready).toBe(replacement)
  resume.resolve(true)
  await expect(router.ready).resolves.toBe(true)
  expect(router.url).toBe('/login')
})

it('ignores stale hashchange deliveries and joins a pending guard for the same hash', async () => {
  const gate = deferred<boolean>()
  const guards: string[] = []
  const { router } = setup({
    beforeEach(to) {
      guards.push(to.path)
      if (to.path === '/login') return gate.promise
    },
  })
  history.replaceState(null, '', '#/item/new')
  const obsolete = location.href
  history.replaceState(null, '', '#/login')
  window.dispatchEvent(new HashChangeEvent('hashchange', { newURL: obsolete }))
  expect(guards).toEqual(['/'])
  window.dispatchEvent(new HashChangeEvent('hashchange', { newURL: location.href }))
  const ready = router.ready
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  expect(guards).toEqual(['/', '/login'])
  expect(router.ready).toBe(ready)
  gate.resolve(true)
  await expect(ready).resolves.toBe(true)
  expect(router.path).toBe('/login')
})
