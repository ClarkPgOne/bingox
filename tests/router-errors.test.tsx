import { afterEach, expect, it, vi } from 'vitest'
import { mount } from 'bingox'
import { createRouter, route, type Router } from '@bingox/router'

const disposers: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  history.replaceState(null, '', '/')
})

it('renders a route error view, keeps the previous page and retries its loader', async () => {
  history.replaceState(null, '', '#/')
  const host = document.createElement('main')
  const failure = new Error('temporary outage')
  let attempts = 0
  let router!: Router
  const retry = vi.fn()
  const ErrorView = (props: { error: unknown; retry: () => Promise<boolean> }) => (
    <button
      onClick={() => {
        retry()
        void props.retry()
      }}
    >
      {String(props.error)}
    </button>
  )
  const stop = mount(() => {
    router = createRouter({
      '/': () => 'Home',
      '/reports': route(
        ({ data }) => String(data),
        async () => {
          attempts++
          if (attempts === 1) throw failure
          return 'Reports'
        },
        { error: ErrorView },
      ),
    })
    return <router.View />
  }, host)
  disposers.push(stop)

  await expect(router.navigate('/reports')).rejects.toBe(failure)
  await vi.waitFor(() => expect(host.textContent).toBe('Error: temporary outage'))
  expect(router.path).toBe('/')
  expect(router.dataError).toBe(failure)
  expect(host.querySelector('button')).toBeTruthy()
  host.querySelector('button')!.click()
  await vi.waitFor(() => expect(host.textContent).toBe('Reports'))
  expect(router.path).toBe('/reports')
  expect(attempts).toBe(2)
  expect(retry).toHaveBeenCalledOnce()
})

it('uses the nearest layout error view before the router fallback', async () => {
  history.replaceState(null, '', '#/')
  const host = document.createElement('main')
  let router!: Router
  const GlobalError = () => 'global error'
  const LayoutError = ({ error }: { error: unknown }) => 'layout: ' + String(error)
  const stop = mount(() => {
    router = createRouter(
      {
        '/account': {
          layout: ({ children }) => <section>{children}</section>,
          children: {
            reports: route(
              () => 'Reports',
              () => Promise.reject(new Error('denied')),
            ),
          },
          error: LayoutError,
        },
      },
      { errorView: GlobalError },
    )
    return <router.View />
  }, host)
  disposers.push(stop)

  await expect(router.navigate('/account/reports')).rejects.toThrow('denied')
  await vi.waitFor(() => expect(host.textContent).toBe('layout: Error: denied'))
})
