import { expect, it, vi } from 'vitest'
import { mount, nextTick } from 'bingox'
import { cancellableLazy } from 'bingox/lazy'

it('aborts a pending module request after its last consumer leaves', async () => {
  const host = document.createElement('main')
  let request!: AbortSignal
  const load = vi.fn(
    (signal: AbortSignal) =>
      new Promise<{ default: () => string }>((_, reject) => {
        request = signal
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }),
  )
  const View = cancellableLazy(load, { fallback: () => 'loading' })
  const stop = mount(() => <View />, host)
  await Promise.resolve()
  expect(load).toHaveBeenCalledOnce()
  expect(request.aborted).toBe(false)
  stop()
  expect(request.aborted).toBe(true)
  await nextTick()
  expect(host.textContent).toBe('')
})

it('keeps a shared request alive while one consumer remains', async () => {
  const first = document.createElement('main')
  const second = document.createElement('main')
  let resolve!: (module: { default: (props: { id: string }) => string }) => void
  let request!: AbortSignal
  const load = vi.fn((signal: AbortSignal) => {
    request = signal
    return new Promise<{ default: (props: { id: string }) => string }>((done) => {
      resolve = done
    })
  })
  const View = cancellableLazy(load, { fallback: () => 'loading' })
  const stopFirst = mount(() => <View id="first" />, first)
  const stopSecond = mount(() => <View id="second" />, second)
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce())
  stopFirst()
  expect(request.aborted).toBe(false)
  resolve({ default: ({ id }) => id })
  await vi.waitFor(() => expect(second.textContent).toBe('second'))
  stopSecond()
  expect(load).toHaveBeenCalledOnce()
})

it('does not restart a canceled request through a retained error retry', async () => {
  const host = document.createElement('main')
  let retry!: () => void
  const load = vi.fn((signal: AbortSignal) => Promise.reject(signal.reason ?? Error('offline')))
  const View = cancellableLazy(load, {
    error: (_, again) => {
      retry = again
      return 'failed'
    },
  })
  const stop = mount(() => <View />, host)
  await vi.waitFor(() => expect(host.textContent).toBe('failed'))
  stop()
  retry()
  await Promise.resolve()
  expect(load).toHaveBeenCalledOnce()
})
