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
