import { afterEach, expect, it, vi } from 'vitest'
import { createRoot } from 'bingox'
import { createRouter, layout, route, type RoutePreload } from '@bingox/router'

const item = '/shop/item'
const disposers: (() => void)[] = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  history.replaceState(null, '', '/')
})

function mount(page: RoutePreload, parent?: RoutePreload) {
  return createRoot((dispose) => {
    disposers.push(dispose)
    const router = createRouter({
      '/': () => 'Home',
      '/shop': layout(
        ({ children }) => children(),
        { '/item': route(() => 'Item', undefined, { preload: page }) },
        undefined,
        parent ? { preload: parent } : undefined,
      ),
    })
    return { router, dispose }
  })
}

function deferred() {
  let resolve!: () => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

it('shares one signal across layout and page while canceling individual callers independently', async () => {
  const work = deferred()
  const page = vi.fn((_signal?: AbortSignal) => work.promise)
  const parent = vi.fn((_signal?: AbortSignal) => work.promise)
  const { router } = mount(page, parent)
  const first = new AbortController()
  const second = new AbortController()
  const remove = vi.spyOn(second.signal, 'removeEventListener')
  const a = router.prefetch(item, first.signal)
  const b = router.preload(item, second.signal)
  await Promise.resolve()
  expect(page).toHaveBeenCalledOnce()
  expect(parent).toHaveBeenCalledOnce()
  const shared = page.mock.calls[0][0]!
  expect(shared).toBe(parent.mock.calls[0][0])
  expect(shared).not.toBe(first.signal)
  expect(shared).not.toBe(second.signal)
  first.abort()
  await expect(a).resolves.toBe(false)
  expect(shared.aborted).toBe(false)
  work.resolve()
  await expect(b).resolves.toBe(true)
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  second.abort()
  expect(shared.aborted).toBe(false)
  await expect(router.prefetch(item)).resolves.toBe(true)
  expect(page).toHaveBeenCalledOnce()
  expect(router.path).toBe('/')
})

it('preserves the shared promise once an uncancelable caller joins', async () => {
  const work = deferred()
  const page = vi.fn((_signal?: AbortSignal) => work.promise)
  const { router } = mount(page)
  const owner = new AbortController()
  const cancelable = router.preload(item, owner.signal)
  const retained = router.prefetch(item)
  expect(router.preload(item)).toBe(retained)
  owner.abort()
  await expect(cancelable).resolves.toBe(false)
  expect(page.mock.calls[0][0]?.aborted).toBe(false)
  work.resolve()
  await expect(retained).resolves.toBe(true)
  expect(page).toHaveBeenCalledOnce()
})

it('skips pre-aborted callers, including successful cache hits', async () => {
  const page = vi.fn()
  const { router } = mount(page)
  const owner = new AbortController()
  owner.abort()
  await expect(router.preload(item, owner.signal)).resolves.toBe(false)
  expect(page).not.toHaveBeenCalled()
  await expect(router.preload(item)).resolves.toBe(true)
  await expect(router.prefetch(item, owner.signal)).resolves.toBe(false)
  await expect(router.preload(item)).resolves.toBe(true)
  expect(page).toHaveBeenCalledOnce()
})

it('skips work canceled before the preload microtask starts', async () => {
  const page = vi.fn()
  const { router } = mount(page)
  const owner = new AbortController()
  const pending = router.prefetch(item, owner.signal)
  owner.abort()
  await expect(pending).resolves.toBe(false)
  expect(page).not.toHaveBeenCalled()
  await expect(router.preload(item)).resolves.toBe(true)
  expect(page).toHaveBeenCalledOnce()
})

it('detaches the last canceled preload before an abort handler retries', async () => {
  const work = deferred()
  let retry: Promise<boolean> | undefined
  const onAbort = vi.fn(() => {
    retry = router.preload(item)
  })
  const page = vi.fn((_signal?: AbortSignal) => Promise.resolve())
  page.mockImplementationOnce((signal) => {
    signal!.addEventListener('abort', onAbort)
    return work.promise
  })
  const { router } = mount(page)
  const first = new AbortController()
  const second = new AbortController()
  const a = router.preload(item, first.signal)
  const b = router.prefetch(item, second.signal)
  await Promise.resolve()
  first.abort()
  await expect(a).resolves.toBe(false)
  expect(onAbort).not.toHaveBeenCalled()
  second.abort()
  await expect(b).resolves.toBe(false)
  expect(onAbort).toHaveBeenCalledOnce()
  await expect(retry).resolves.toBe(true)
  work.reject(new Error('late response'))
  await work.promise.catch(() => {})
  await expect(router.preload(item)).resolves.toBe(true)
  expect(page).toHaveBeenCalledTimes(2)
})

it.each([undefined, null, 'stop', new Error('stop')])(
  'forwards the abort reason from the last caller unchanged (%s)',
  async (reason) => {
    const work = deferred()
    const page = vi.fn((_signal?: AbortSignal) => work.promise)
    const { router } = mount(page)
    const owner = new AbortController()
    const pending = router.prefetch(item, owner.signal)
    await Promise.resolve()
    const stack = reason instanceof Error && reason.stack
    owner.abort(reason)
    await expect(pending).resolves.toBe(false)
    const signal = page.mock.calls[0][0]!
    expect(signal.aborted).toBe(true)
    expect(signal.reason).toBe(owner.signal.reason)
    if (reason instanceof Error) expect(reason.stack).toBe(stack)
    work.resolve()
  },
)

it('settles all pending callers when disposed even if the page ignores abort', async () => {
  const work = deferred()
  const page = vi.fn((_signal?: AbortSignal) => work.promise)
  const { router, dispose } = mount(page)
  const retained = router.preload(item)
  const joined = router.prefetch(item, new AbortController().signal)
  await Promise.resolve()
  dispose()
  const signal = page.mock.calls[0][0]!
  expect(signal.aborted).toBe(true)
  expect(signal.reason.name).toBe('AbortError')
  await expect(Promise.all([retained, joined])).resolves.toEqual([false, false])
  work.resolve()
  await expect(router.preload(item)).resolves.toBe(false)
  expect(page).toHaveBeenCalledOnce()
})

it('aborts a sibling on failure, preserves the original error and permits retries', async () => {
  const failure = new Error('layout unavailable')
  const parent = vi.fn().mockRejectedValueOnce(failure)
  const page = vi.fn((_signal?: AbortSignal) => Promise.resolve())
  page.mockImplementationOnce(
    (signal) =>
      new Promise<void>((_, reject) => {
        signal!.addEventListener('abort', () => reject(new Error('page canceled')))
      }),
  )
  const { router } = mount(page, parent)
  const a = router.preload(item, new AbortController().signal)
  const b = router.prefetch(item)
  await Promise.all([expect(a).rejects.toBe(failure), expect(b).rejects.toBe(failure)])
  expect(page.mock.calls[0][0]?.aborted).toBe(true)
  expect(page.mock.calls[0][0]?.reason).toBe(failure)
  await expect(router.prefetch(item)).resolves.toBe(true)
  expect(page).toHaveBeenCalledTimes(2)
  expect(parent).toHaveBeenCalledTimes(2)
})

it('keeps a retry started while a failed preload is canceling its sibling', async () => {
  const owner = new AbortController()
  const failure = new Error('refresh failed')
  const parent = vi.fn().mockRejectedValueOnce(failure)
  let retry: Promise<boolean> | undefined
  const page = vi.fn((_signal?: AbortSignal) => Promise.resolve())
  page.mockImplementationOnce((signal) => {
    signal!.addEventListener('abort', () => {
      retry = router.prefetch(item)
      owner.abort()
    })
    return Promise.resolve()
  })
  const { router } = mount(page, parent)
  await expect(router.preload(item, owner.signal)).rejects.toBe(failure)
  await expect(retry).resolves.toBe(true)
  expect(page).toHaveBeenCalledTimes(2)
})

it.each(['preload', 'prefetch'] as const)(
  'keeps %s usable as an array callback without treating an index as a signal',
  async (method) => {
    const page = vi.fn()
    const { router } = mount(page)
    const urls = [item, item + '?view=2', item]
    const requests: Promise<boolean>[] = urls.map(router[method])
    expect(requests[0]).toBe(requests[2])
    await expect(Promise.all(requests)).resolves.toEqual([true, true, true])
    expect(page).toHaveBeenCalledTimes(2)
    const failure = new Error('prefetch failed')
    page.mockRejectedValueOnce(failure)
    const retry = item + '?retry'
    await expect(Promise.all([retry, retry].map(router[method]))).rejects.toBe(failure)
    await expect(router[method](retry)).resolves.toBe(true)
    expect(page).toHaveBeenCalledTimes(4)
  },
)
