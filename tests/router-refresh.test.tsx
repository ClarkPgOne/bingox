import { afterEach, expect, it, vi } from 'vitest'
import { createRoot, effect, flushSync, mount, onCleanup } from 'bingox'
import {
  createRouteCache,
  createRouter,
  layout,
  route,
  type Router,
  type RouteTree,
} from '@bingox/router'

const disposers: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  history.replaceState(null, '', '/')
})

function deferred() {
  let resolve!: (value: string) => void
  const promise = new Promise<string>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function openRouter(routes: RouteTree, cache = createRouteCache()) {
  return createRoot((dispose) => {
    disposers.push(dispose)
    return { router: createRouter(routes, { cache }), dispose }
  })
}

it('refreshes invalidated layout and page data at the same URL without losing form state', async () => {
  history.replaceState(null, '', '#/team/item')
  const cache = createRouteCache()
  const host = document.body.appendChild(document.createElement('main'))
  const mounted: string[] = []
  const disposed = vi.fn()
  const queries: URLSearchParams[] = []
  let revision = 1
  let router!: Router
  const tree: RouteTree = {
    '/team': layout(
      (props) => {
        mounted.push('layout')
        effect(() => {
          queries.push(props.query)
        })
        onCleanup(disposed)
        return (
          <section>
            <h1>{String(props.data)}</h1>
            {props.children}
          </section>
        )
      },
      {
        item: route(
          (props) => {
            mounted.push('page')
            effect(() => {
              queries.push(props.query)
            })
            onCleanup(disposed)
            return (
              <form>
                <p>{String(props.data)}</p>
                <input />
              </form>
            )
          },
          () => 'item ' + revision,
          { cache: { key: 'item' } },
        ),
      },
      () => 'team ' + revision,
      { cache: { key: 'team' } },
    ),
  }
  const stop = mount(() => {
    router = createRouter(tree, { cache })
    return <router.View />
  }, host)
  disposers.push(stop, () => host.remove())
  await expect(router.ready).resolves.toBe(true)
  flushSync()
  const title = host.querySelector('h1')!
  const description = host.querySelector('p')!
  const input = host.querySelector('input')!
  expect(title.textContent).toBe('team 1')
  expect(description.textContent).toBe('item 1')
  input.value = 'unsaved change'
  input.focus()

  revision++
  cache.invalidate('team')
  cache.invalidate('item')
  await expect(router.navigate('/team/item', true)).resolves.toBe(true)
  flushSync()
  expect(router.data).toBe('item 2')
  expect(host.querySelector('h1')).toBe(title)
  expect(host.querySelector('p')).toBe(description)
  expect(title.textContent).toBe('team 2')
  expect(description.textContent).toBe('item 2')
  expect(host.querySelector('input')).toBe(input)
  expect(input.value).toBe('unsaved change')
  expect(document.activeElement).toBe(input)
  expect(mounted).toEqual(['layout', 'page'])
  expect(queries).toHaveLength(2)
  expect(disposed).not.toHaveBeenCalled()
})

it('starts a new load on a quick return and ignores the cancelled response even after success', async () => {
  history.replaceState(null, '', '#/')
  const cache = createRouteCache()
  const first = deferred()
  const second = deferred()
  const signals: AbortSignal[] = []
  const { router } = openRouter(
    {
      '/': () => 'Home',
      '/fast': () => 'Fast',
      '/slow': route(
        () => 'Slow',
        ({ signal }) => {
          signals.push(signal)
          return signals.length === 1 ? first.promise : second.promise
        },
        { cache: { key: 'slow' } },
      ),
    },
    cache,
  )
  const old = router.navigate('/slow')
  await vi.waitFor(() => expect(signals).toHaveLength(1))
  expect(router.navigate('/fast')).toBe(true)
  const latest = router.navigate('/slow')
  expect(signals[0].aborted).toBe(true)
  await expect(old).resolves.toBe(false)
  await vi.waitFor(() => expect(signals).toHaveLength(2))
  expect(signals[1].aborted).toBe(false)
  expect(router.path).toBe('/fast')
  second.resolve('current')
  await expect(latest).resolves.toBe(true)
  first.resolve('obsolete')
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(router.path).toBe('/slow')
  expect(router.data).toBe('current')
  expect(cache.peek('slow')).toBe('current')
  expect(router.navigate('/fast')).toBe(true)
  await expect(router.navigate('/slow')).resolves.toBe(true)
  expect(router.data).toBe('current')
  expect(signals).toHaveLength(2)
})

it('keeps a shared cached load alive when the first router is disposed', async () => {
  history.replaceState(null, '', '#/shared')
  const cache = createRouteCache()
  const result = deferred()
  const signals: AbortSignal[] = []
  const tree: RouteTree = {
    '/shared': route(
      () => 'Shared',
      ({ signal }) => {
        signals.push(signal)
        return result.promise
      },
      { cache: { key: 'shared' } },
    ),
  }
  const first = openRouter(tree, cache)
  const second = openRouter(tree, cache)
  const abandoned = first.router.ready
  await vi.waitFor(() => expect(signals).toHaveLength(1))
  first.dispose()
  await expect(abandoned).resolves.toBe(false)
  expect(signals[0].aborted).toBe(false)
  result.resolve('shared data')
  await expect(second.router.ready).resolves.toBe(true)
  expect(second.router.data).toBe('shared data')
  expect(cache.peek('shared')).toBe('shared data')
  expect(signals).toHaveLength(1)
})
