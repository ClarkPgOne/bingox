import { afterEach, expect, it } from 'vitest'
import { createRoot, effect } from 'bingox'
import { createRouter, layout, route, type RouterOptions, type RouteTree } from '@bingox/router'

const disposers: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  history.replaceState(null, '', '/')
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

function mount(routes: RouteTree, options?: RouterOptions) {
  return createRoot((dispose) => {
    disposers.push(dispose)
    const router = createRouter(routes, options)
    const view = router.View()
    const rendered: unknown[] = []
    effect(() => rendered.push(view()))
    return { router, rendered, dispose }
  })
}

it('passes route params, query and an abort signal to a page loader', async () => {
  history.replaceState(null, '', '#/item/blue?tab=details')
  let context: Parameters<NonNullable<ReturnType<typeof route>['load']>>[0] | undefined
  const { router } = mount({
    '/item/:id': route(
      ({ data }) => String(data),
      (value) => {
        context = value
        return { id: value.params.id, tab: value.query.get('tab') }
      },
    ),
  })

  await expect(router.ready).resolves.toBe(true)
  expect(router.data).toEqual({ id: 'blue', tab: 'details' })
  expect(context?.params.id).toBe('blue')
  expect(context?.query.get('tab')).toBe('details')
  expect(context?.signal.aborted).toBe(false)
})

it('runs nested layout and page loaders from the outside inward', async () => {
  history.replaceState(null, '', '#/team/acme/item/7')
  const seen: unknown[] = []
  const { router } = mount({
    '/team/:team': layout(
      ({ children, data }) => String(data) + children(),
      {
        '/item/:id': route(
          ({ data }) => String(data),
          ({ params, parent, parents }) => {
            seen.push({ params, parent, parents })
            return `${(parent as { team: string }).team}:${params.id}`
          },
        ),
      },
      ({ params }) => ({ team: params.team }),
    ),
  })

  await expect(router.ready).resolves.toBe(true)
  expect(router.data).toBe('acme:7')
  expect(seen).toEqual([
    {
      params: { team: 'acme', id: '7' },
      parent: { team: 'acme' },
      parents: [{ team: 'acme' }],
    },
  ])
})

it.each(['hash', 'history'] as const)(
  'aborts a stale %s loader and never publishes its result',
  async (mode) => {
    if (mode === 'history') history.replaceState(null, '', '/')
    const slow = deferred<string>()
    let signal!: AbortSignal
    const { router } = mount(
      {
        '/': () => 'Home',
        '/slow': route(
          ({ data }) => String(data),
          (context) => {
            signal = context.signal
            return slow.promise
          },
        ),
        '/fast': () => 'Fast',
      },
      { mode },
    )

    const old = router.navigate('/slow')
    expect(router.dataPending).toBe(true)
    const next = router.navigate('/fast')
    expect(signal.aborted).toBe(true)
    await expect(old).resolves.toBe(false)
    expect(next).toBe(true)
    slow.resolve('stale')
    await Promise.resolve()
    expect(router.path).toBe('/fast')
    expect(router.data).toBeUndefined()
  },
)

it('aborts active loaders when the router is disposed', async () => {
  const slow = deferred<string>()
  let signal!: AbortSignal
  const mounted = mount({
    '/': () => 'Home',
    '/slow': route(
      () => 'Slow',
      (context) => ((signal = context.signal), slow.promise),
    ),
  })
  const navigation = mounted.router.navigate('/slow')
  mounted.dispose()
  expect(signal.aborted).toBe(true)
  await expect(navigation).resolves.toBe(false)
})

it('exposes loader errors and keeps the previous route and URL', async () => {
  const failure = new Error('load failed')
  const { router } = mount({
    '/': () => 'Home',
    '/broken': route(
      () => 'Broken',
      () => Promise.reject(failure),
    ),
  })

  await expect(router.navigate('/broken')).rejects.toBe(failure)
  expect(router.path).toBe('/')
  expect(location.hash).toBe('')
  expect(router.dataError).toBe(failure)
  expect(router.dataPending).toBe(false)
})

it('restores the initial server payload without rerunning its loaders', async () => {
  history.replaceState(null, '', '#/item/7')
  let calls = 0
  const { router } = mount(
    {
      '/item/:id': route(
        ({ data }) => String(data),
        () => {
          calls++
          return 'client'
        },
      ),
    },
    {
      loaderData: {
        version: 1,
        url: '/item/7',
        layouts: [],
        data: 'server',
      },
    },
  )

  await expect(router.ready).resolves.toBe(true)
  expect(calls).toBe(0)
  expect(router.data).toBe('server')
})

it('consumes a mismatched handoff once before later navigation', async () => {
  history.replaceState(null, '', '#/other')
  let calls = 0
  const { router } = mount(
    {
      '/other': () => 'Other',
      '/item': route(
        ({ data }) => String(data),
        () => {
          calls++
          return 'client'
        },
      ),
    },
    { loaderData: { version: 1, url: '/item', layouts: [], data: 'server' } },
  )

  await expect(router.ready).resolves.toBe(true)
  expect(router.navigate('/item')).toBe(true)
  expect(calls).toBe(1)
  expect(router.data).toBe('client')
})
