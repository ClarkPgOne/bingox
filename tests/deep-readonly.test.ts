import { expect, it, vi } from 'vitest'
import { effect, createRoot, flushSync, nextTick } from 'bingox'
import { reactive, readonly, toRaw } from '@bingox/store'

it('unwraps reactive and readonly proxies to the original graph', () => {
  const source = { user: { name: 'Ada' }, rows: [{ id: 1 }] }
  const state = reactive(source)
  const view = readonly(state)

  expect(toRaw(state)).toBe(source)
  expect(toRaw(view)).toBe(source)
  expect(toRaw(view.user)).toBe(source.user)
  expect(toRaw(view.rows[0])).toBe(source.rows[0])
  expect(readonly(state)).toBe(view)
  expect(readonly(view)).toBe(view)
})

it('blocks deep writes while preserving reactive reads from readonly views', () => {
  const source = { user: { name: 'Ada' }, rows: [1] }
  const state = reactive(source)
  const view = readonly(state)
  let seen = ''
  let stop!: () => void
  createRoot((dispose) => {
    stop = dispose
    effect(() => {
      seen = view.user.name + ':' + view.rows[0]
    })
  })
  expect(seen).toBe('Ada:1')
  view.user.name = 'Grace'
  view.rows.push(2)
  expect(source.user.name).toBe('Ada')
  expect(source.rows).toEqual([1])
  state.user.name = 'Grace'
  state.rows[0] = 2
  flushSync()
  expect(seen).toBe('Grace:2')
  stop()
})

it('keeps readonly(raw) detached from dependency tracking', () => {
  const source = { value: 1 }
  const state = reactive(source)
  const view = readonly(source)
  let runs = 0
  const stop = effect(() => {
    runs++
    void view.value
  })
  state.value = 2
  expect(runs).toBe(1)
  stop()
})

it('keeps a raw readonly view detached when a reactive proxy is created later', () => {
  const source = { value: 1 }
  const rawView = readonly(source)
  const state = reactive(source)
  expect(readonly(state)).not.toBe(rawView)
  let runs = 0
  const stop = effect(() => {
    runs++
    void rawView.value
  })
  state.value = 2
  flushSync()
  expect(runs).toBe(1)
  stop()
})

it('preserves proxy invariants for frozen nested values', () => {
  const nested = Object.freeze({ label: 'fixed' })
  const source = Object.freeze({ nested })
  const view = readonly(source)

  expect(view.nested).toBe(nested)
  expect(toRaw(view)).toBe(source)
})

it('does not duplicate subscriptions when a readonly reactive view is reused', async () => {
  const source = { value: 1 }
  const state = reactive(source)
  const view = readonly(state)
  let runs = 0
  const stop = effect(() => {
    runs++
    void view.value
  })
  state.value = 2
  flushSync()
  expect(runs).toBe(2)
  state.value = 3
  flushSync()
  expect(runs).toBe(3)
  stop()
})

it('tracks a reactive readonly view once across repeated wrappers and reads', async () => {
  const source = { user: { name: 'Ada' } }
  const state = reactive(source)
  const view = readonly(state)
  const read = vi.fn(() => `${view.user.name}/${readonly(view).user.name}`)
  const stop = effect(read)
  try {
    expect(read).toHaveBeenCalledOnce()
    state.user.name = 'Grace'
    await nextTick()
    expect(read).toHaveBeenCalledTimes(2)
    expect(read).toHaveLastReturnedWith('Grace/Grace')
  } finally {
    stop()
  }
})
