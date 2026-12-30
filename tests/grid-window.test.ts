import { afterEach, expect, it, vi } from 'vitest'
import { createRoot, effect, flushSync, onCleanup, signal } from 'bingox'
import { createGridWindow, gridRange, selectSignal } from 'bingox/frame'

afterEach(() => vi.unstubAllGlobals())

it('clips to complete rows, reserves the final partial row and excludes the trailing gap', () => {
  const metrics = { columns: 3, rowHeight: 90, gap: 10 }
  expect(gridRange(13, metrics, -200, 100, 0)).toEqual({ start: 0, end: 0, height: 490, offset: 0 })
  expect(gridRange(13, metrics, -50, 200, 0)).toEqual({ start: 0, end: 6, height: 490, offset: 0 })
  expect(gridRange(13, metrics, 200, 100, 1)).toEqual({
    start: 3,
    end: 12,
    height: 490,
    offset: 100,
  })
  expect(gridRange(13, metrics, 410, 100, 0)).toEqual({
    start: 12,
    end: 13,
    height: 490,
    offset: 400,
  })
  expect(gridRange(13, metrics, 900, 100).end).toBe(0)
  expect(gridRange(0, metrics, 0, 100).height).toBe(0)
  expect(gridRange(200, metrics, 80, 0).end).toBe(0)
  expect(gridRange(1000000, { columns: 4, rowHeight: 20.5 }, 820, 410).end).toBe(248)
  for (const invalid of [{ columns: 0 }, { rowHeight: 0 }, { gap: -1 }, { gap: NaN }])
    expect(() => gridRange(1, { ...metrics, ...invalid }, 0, 100)).toThrow(RangeError)
  expect(() => gridRange(-1, metrics, 0, 100)).toThrow(RangeError)
  expect(() => gridRange(2, metrics, 0, 100, 0.5)).toThrow(RangeError)
})

it('shares frame reads across grids, skips equivalent ranges and releases the last listener', async () => {
  let id = 0
  const pending = new Map<number, FrameRequestCallback>()
  const frame = () => {
    const jobs = [...pending.values()]
    pending.clear()
    jobs.forEach((run) => run(0))
    flushSync()
  }
  const disconnect = vi.fn()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    pending.set(++id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (key: number) => pending.delete(key))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect = disconnect
    },
  )
  vi.stubGlobal('innerHeight', 200)
  const count = signal(5240)
  const columns = signal(2)
  const seen = vi.fn()
  let offset = 0
  const one = document.createElement('div')
  const two = document.createElement('div')
  one.style.height = '23px'
  one.getBoundingClientRect = () => ({ top: -offset }) as DOMRect
  two.getBoundingClientRect = () => ({ top: parseFloat(one.style.height) - offset }) as DOMRect
  const dispose = createRoot((stop) => {
    for (const el of [one, two]) {
      const grid = createGridWindow(
        () => {
          void columns.value
          return count.value
        },
        () => ({ columns: columns.value, rowHeight: 100 }),
        1,
      )
      grid.ref(el)
      effect(() => seen(el, grid.range.value.start, grid.range.value.end))
    }
    return stop
  })
  await Promise.resolve()
  flushSync()
  expect(pending.size).toBe(0)
  expect(one.style.height).toBe('262000px')
  expect(seen).toHaveBeenCalledWith(one, 0, 6)
  expect(seen).toHaveBeenCalledWith(two, 0, 0)
  seen.mockClear()
  window.dispatchEvent(new Event('scroll'))
  frame()
  expect(seen).not.toHaveBeenCalled()
  offset = 262100
  window.dispatchEvent(new Event('scroll'))
  window.dispatchEvent(new Event('scroll'))
  expect(pending.size).toBe(1)
  frame()
  expect(seen).toHaveBeenCalledWith(two, 0, 8)
  offset = 400
  window.dispatchEvent(new Event('scroll'))
  columns.value = 1
  count.value = 5
  flushSync()
  await Promise.resolve()
  flushSync()
  expect(pending.size).toBe(0)
  expect(one.style.paddingTop).toBe('300px')
  expect(seen).toHaveBeenCalledWith(one, 3, 5)
  window.dispatchEvent(new Event('resize'))
  count.value = 6
  flushSync()
  dispose()
  await Promise.resolve()
  expect(disconnect).toHaveBeenCalledTimes(2)
  expect(one.style.height).toBe('23px')
  expect(one.style.paddingTop).toBe('')
  count.value = 700
  window.dispatchEvent(new Event('scroll'))
  flushSync()
  expect(pending.size).toBe(0)
})

it('keeps structural effects alive across hot edits, batches updates and scopes disposal', () => {
  const source = signal({ mode: 'loop', duration: 100 })
  const incidental = signal(0)
  const mount = vi.fn()
  const release = vi.fn()
  const select = vi.fn(() => ({ mode: source.value.mode }))
  const stop = createRoot((dispose) => {
    const mode = selectSignal(select, (a, b) => {
      void incidental.value
      return a.mode === b.mode
    })
    effect(() => {
      mount(mode.value.mode)
      onCleanup(release)
    })
    return dispose
  })
  expect(mount).toHaveBeenCalledWith('loop')
  for (let i = 0; i < 10; i++) {
    source.value = { mode: 'loop', duration: i }
    flushSync()
  }
  expect(mount).toHaveBeenCalledTimes(1)
  expect(release).not.toHaveBeenCalled()
  incidental.value++
  flushSync()
  expect(select).toHaveBeenCalledTimes(11)
  source.value = { mode: 'hover', duration: 20 }
  source.value = { mode: 'scroll', duration: 20 }
  flushSync()
  expect(mount).toHaveBeenLastCalledWith('scroll')
  expect(mount).toHaveBeenCalledTimes(2)
  expect(release).toHaveBeenCalledTimes(1)
  stop()
  source.value = { mode: 'click', duration: 100 }
  flushSync()
  expect(select).toHaveBeenCalledTimes(12)
  expect(release).toHaveBeenCalledTimes(2)
})
