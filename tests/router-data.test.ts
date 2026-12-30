import { afterEach, expect, it, vi } from 'vitest'
import { createRoot } from 'bingox'
import {
  createRouter,
  layout,
  loadRouteData,
  loaderPayloadScript,
  parseLoaderPayload,
  readLoaderPayload,
  route,
  serializeLoaderPayload,
  type LoaderPayload,
  type RouteLoadContext,
} from '@bingox/router'

const disposers: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  history.replaceState(null, '', '/')
})

it('loads nested route data in server order and serializes an inert payload', async () => {
  const routes = {
    '/team/:team': layout(
      () => null,
      {
        item: route(
          () => null,
          ({ parent, params }) => ({ team: parent, item: params.item }),
        ),
      },
      ({ params }) => ({ id: params.team }),
    ),
  }
  const payload = await loadRouteData(routes, '/team/acme/item?tab=full')
  expect(payload).toEqual({
    version: 1,
    url: '/team/acme/item?tab=full',
    layouts: [{ id: 'acme' }],
    data: { team: { id: 'acme' }, item: undefined },
  })
  const encoded = serializeLoaderPayload({ ...payload, data: '<script>&' })
  expect(encoded).not.toContain('<script>')
  expect(parseLoaderPayload(encoded).data).toBe('<script>&')

  const host = document.createElement('div')
  host.innerHTML = loaderPayloadScript(payload, 'route')
  expect(readLoaderPayload(host, 'route')).toEqual(payload)
})

it('rejects malformed or oversized loader payloads before hydration', () => {
  expect(() => parseLoaderPayload('{"version":2,"url":"/","layouts":[]}')).toThrow(
    /invalid loader payload/,
  )
  expect(() =>
    serializeLoaderPayload({
      version: 1,
      url: '/',
      layouts: [],
      data: 'x'.repeat(64 * 1024),
    }),
  ).toThrow(/exceeds 64 KiB/)
})

it.each([
  ['ASCII', 'a', 1],
  ['CJK', '\u754c', 3],
  ['emoji', '\u{1f600}', 4],
  ['HTML escape', '<', 6],
  ['CJK and HTML escape', '\u754c<', 9],
] as const)('limits %s loader payloads by escaped UTF-8 bytes', (_, unit, width) => {
  const empty: LoaderPayload = { version: 1, url: '/', layouts: [], data: '' }
  const overhead = Buffer.byteLength(JSON.stringify(empty))
  for (const bytes of [65_535, 65_536, 65_537]) {
    const room = bytes - overhead
    const data = unit.repeat(Math.floor(room / width)) + 'x'.repeat(room % width)
    const payload = { ...empty, data }
    const body = JSON.stringify(payload).replaceAll('<', '\\u003c')
    expect(Buffer.byteLength(body)).toBe(bytes)

    if (bytes <= 65_536) {
      expect(serializeLoaderPayload(payload)).toBe(body)
      expect(parseLoaderPayload(body)).toEqual(payload)
    } else {
      expect.soft(() => serializeLoaderPayload(payload)).toThrow(RangeError)
      expect.soft(() => parseLoaderPayload(body)).toThrow(RangeError)
    }
  }
})

it('checks the UTF-8 budget before parsing malformed loader JSON', () => {
  expect(() => parseLoaderPayload('\u754c'.repeat(22_000))).toThrow(RangeError)
  expect(() => parseLoaderPayload('\u754c')).toThrow(TypeError)
})

it('uses a matching server payload for the first client route without loading again', async () => {
  history.replaceState(null, '', '#/item/7')
  const load = vi.fn(() => ({ id: 'network' }))
  const routes = { '/item/:id': route(({ data }) => JSON.stringify(data), load) }
  const payload: LoaderPayload = {
    version: 1,
    url: '/item/7',
    layouts: [],
    data: { id: 'server' },
  }
  const router = createRoot((dispose) => {
    disposers.push(dispose)
    return createRouter(routes, { loaderData: payload })
  })

  await expect(router.ready).resolves.toBe(true)
  expect(router.data).toEqual({ id: 'server' })
  expect(load).not.toHaveBeenCalled()

  expect(router.navigate('/item/8')).toBe(true)
  expect(load).toHaveBeenCalledOnce()
  expect(router.data).toEqual({ id: 'network' })
})

it('does not reuse a mismatched payload on a later browser navigation', async () => {
  history.replaceState(null, '', '#/home')
  const load = vi.fn(() => 'fresh')
  const routes = {
    '/home': () => 'Home',
    '/item': route(({ data }) => String(data), load),
  }
  const router = createRoot((dispose) => {
    disposers.push(dispose)
    return createRouter(routes, {
      loaderData: { version: 1, url: '/item', layouts: [], data: 'stale' },
    })
  })
  await expect(router.ready).resolves.toBe(true)
  expect(router.data).toBeUndefined()
  expect(router.navigate('/item')).toBe(true)
  expect(router.data).toBe('fresh')
  expect(load).toHaveBeenCalledOnce()
})

it('ignores a payload for a different URL and loads the active route', async () => {
  history.replaceState(null, '', '#/item/8')
  const load = vi.fn(() => ({ id: 'network' }))
  const router = createRoot((dispose) => {
    disposers.push(dispose)
    return createRouter(
      { '/item/:id': route(({ data }) => JSON.stringify(data), load) },
      { loaderData: { version: 1, url: '/item/7', layouts: [], data: { id: 'server' } } },
    )
  })

  await expect(router.ready).resolves.toBe(true)
  expect(load).toHaveBeenCalledOnce()
  expect(router.data).toEqual({ id: 'network' })
})

it.each(['denied', 'failed', 'superseded', 'redirected', 'outside'] as const)(
  'discards the initial payload when the initial visit is %s',
  async (outcome) => {
    history.replaceState(null, '', outcome === 'outside' ? '/host' : '/app/account')
    let initial = true
    const load = vi.fn(() => 'second account')
    const router = createRoot((dispose) => {
      disposers.push(dispose)
      return createRouter(
        { '/home': () => null, '/account': route(() => null, load) },
        {
          mode: 'history',
          base: '/app',
          loaderData: { version: 1, url: '/account', layouts: [], data: 'first account' },
          beforeEach({ path }) {
            if (!initial || path !== '/account') return true
            if (outcome === 'failed') return Promise.reject(new Error('denied'))
            if (outcome === 'superseded') return new Promise<boolean>(() => {})
            if (outcome === 'redirected') return '/home'
            return false
          },
        },
      )
    })
    const first = router.ready
    if (outcome === 'failed') await expect(first).rejects.toThrow('denied')
    else if (outcome !== 'superseded') await expect(first).resolves.toBe(outcome === 'redirected')
    initial = false
    expect(await router.navigate('/home')).toBe(true)
    if (outcome === 'superseded') await expect(first).resolves.toBe(false)
    history.replaceState(null, '', '/app/account')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await expect(router.ready).resolves.toBe(true)
    expect(router.data).toBe('second account')
    expect(load).toHaveBeenCalledOnce()
  },
)

it('never hydrates the destination of an initial redirect with a mismatched payload', async () => {
  history.replaceState(null, '', '#/before')
  const router = createRoot((dispose) => {
    disposers.push(dispose)
    return createRouter(
      {
        '/before': () => null,
        '/after': route(
          () => null,
          () => 'fresh',
        ),
      },
      {
        loaderData: { version: 1, url: '/after', layouts: [], data: 'stale' },
        beforeEach: ({ path }) => (path === '/before' ? '/after' : true),
      },
    )
  })
  await expect(router.ready).resolves.toBe(true)
  expect(router.data).toBe('fresh')
})

it.each(['layout', 'page'])(
  'observes a rejected %s load that cancels its own request',
  async (level) => {
    const controller = new AbortController()
    const reason = new Error('request closed')
    const rejection = new Error('load failed')
    const fail = () => {
      controller.abort(reason)
      return Promise.reject(rejection)
    }
    const child = route(() => null, level === 'page' ? fail : undefined)
    const parent = layout(() => null, { item: child }, level === 'layout' ? fail : undefined)
    const unhandled: unknown[] = []
    const collect = (error: unknown) => {
      if (error === rejection) unhandled.push(error)
    }
    process.on('unhandledRejection', collect)
    try {
      await expect(
        loadRouteData({ '/shop': parent }, '/shop/item', controller.signal),
      ).rejects.toBe(reason)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', collect)
    }
  },
)

it('waits for callback thenables and leaves non-callable then fields alone', async () => {
  const page = () => null
  let complete!: (value: string) => void
  const router = createRoot((stop) => {
    disposers.push(stop)
    return createRouter(
      {
        '/': page,
        '/item': route(page, () => ({
          then(resolve: (value: string) => void) {
            complete = resolve
          },
        })),
        '/text': route(page, () => ({ then: 'later' })),
      },
      { mode: 'history' },
    )
  })
  await router.ready
  const pending = router.navigate('/item')
  expect(pending).toBeInstanceOf(Promise)
  await Promise.resolve()
  expect(router.url).toBe('/')
  complete('ready')
  await expect(pending).resolves.toBe(true)
  expect(router.data).toBe('ready')
  expect(router.navigate('/text')).toBe(true)
  expect(router.data).toEqual({ then: 'later' })
})

it('selects the context overload of a route loader before committing navigation', async () => {
  type Later = { then(resolve: (value: string) => void): void }
  function load(context: RouteLoadContext): Later
  function load(): string
  function load(context?: RouteLoadContext): Later | string {
    return context
      ? {
          then(resolve) {
            queueMicrotask(() => resolve('ready'))
          },
        }
      : 'default'
  }
  const page = () => null
  const router = createRoot((stop) => {
    disposers.push(stop)
    return createRouter({ '/': page, '/item': route(page, load) }, { mode: 'history' })
  })
  await router.ready
  expect(load()).toBe('default')
  const pending = router.navigate('/item')
  expect(router.url).toBe('/')
  await expect(pending).resolves.toBe(true)
  expect(router.url).toBe('/item')
  expect(router.data).toBe('ready')
})

it.each(['route', 'layout'])(
  'waits for a conditional %s overload only on remote reads',
  async (kind) => {
    const page = () => null
    function load(ctx: RouteLoadContext): number | Promise<number>
    function load(): number
    function load(ctx?: RouteLoadContext): number | Promise<number> {
      return ctx?.query.has('remote') ? Promise.resolve(7) : 0
    }
    const entry = kind === 'route' ? route(page, load) : layout(page, { item: page }, load)
    const url = kind === 'route' ? '/view' : '/view/item'
    const router = createRoot((stop) => {
      disposers.push(stop)
      return createRouter({ '/': page, '/view': entry }, { mode: 'history' })
    })
    await router.ready
    expect(router.navigate(url)).toBe(true)
    const pending = router.navigate(url + '?remote=1')
    expect(router.url).toBe(url)
    await expect(pending).resolves.toBe(true)
    expect(router.url).toBe(url + '?remote=1')
  },
)
