import { expect, it, vi } from 'vitest'
import { effect, flushSync, mount, signal } from 'bingox'
import { reactive, reactiveMap, reactiveSet, readonly, snapshot, toRaw } from '@bingox/store'
import { reactive as debugReactive } from '@bingox/store/debug'

it('copies a use bingox order at the instant the editor submits it', () => {
  const saved: { lines: { quantity: number }[] }[] = []
  function Editor() {
    'use bingox'
    const line = { quantity: 1 }
    const order = { lines: [line] }
    return (
      <button
        onClick={() => {
          expect(toRaw(order)).not.toBe(order)
          order.lines[0].quantity++
          saved.push(snapshot(order))
          line.quantity++
        }}
      >
        Save
      </button>
    )
  }
  const host = document.createElement('div')
  const dispose = mount(Editor, host)
  try {
    host.querySelector('button')!.click()
    host.querySelector('button')!.click()
    expect(saved).toEqual([{ lines: [{ quantity: 2 }] }, { lines: [{ quantity: 4 }] }])
    expect(structuredClone(saved)).toEqual(saved)
  } finally {
    dispose()
  }
})

it('preserves cycles and aliases across nested proxies, raw records and collection entries', () => {
  const raw: { id: number; self?: unknown } = { id: 1 }
  const row = reactive(raw)
  const view = readonly(row)
  raw.self = view
  const map = new Map([[view, new Set([row])]])
  const copy = snapshot({
    raw,
    row,
    view: readonly(raw),
    nested: Object.freeze({ items: [view] }),
    map,
    wrapper: reactiveMap(map),
    selected: reactiveSet(map.get(view)!),
  })
  expect(copy.row).not.toBe(raw)
  expect(copy.row).toBe(copy.raw)
  expect(copy.row).toBe(copy.view)
  expect(copy.row).toBe(copy.nested.items[0])
  expect(copy.row.self).toBe(copy.row)
  expect(copy.wrapper).toBe(copy.map)
  expect(copy.map.get(copy.row)).toBe(copy.selected)
  expect(copy.selected.has(copy.row)).toBe(true)
  expect(snapshot(copy).wrapper.size).toBe(1)
  copy.row.id++
  copy.selected.clear()
  expect(row.id).toBe(1)
  expect(map.get(view)!.has(row)).toBe(true)
})

it('keeps sparse array length and copies only enumerable own string keys as data', () => {
  const items = new Array(5)
  items[2] = undefined
  const record = Object.create(null)
  record.__proto__ = readonly(reactive({ label: 'safe' }))
  record[Symbol()] = () => {}
  Object.defineProperty(record, 'hidden', { value: () => {} })
  Object.defineProperty(items, 'meta', { enumerable: true, value: record })
  const copy = snapshot(readonly(reactive(items)))
  expect(copy.length).toBe(5)
  expect(Object.keys(copy)).toEqual(['2', 'meta'])
  expect(2 in copy).toBe(true)
  expect(1 in copy).toBe(false)
  const meta = Reflect.get(copy, 'meta')
  expect(Reflect.ownKeys(meta)).toEqual(['__proto__'])
  expect(meta.__proto__).toEqual({ label: 'safe' })
  expect(Object.getPrototypeOf(meta).label).toBeUndefined()
})

it('lets structuredClone copy native values and preserve shared backing buffers', () => {
  const buffer = new ArrayBuffer(8)
  const bytes = new Uint8Array(buffer, 2, 3)
  const date = new Date(123)
  const source = reactive({
    date,
    again: date,
    pattern: /abc/gi,
    buffer,
    bytes,
    view: new DataView(buffer),
    total: 2n,
  })
  const copy = snapshot(source)
  expect(copy.date).not.toBe(date)
  expect(copy.again).toBe(copy.date)
  expect(copy.date.getTime()).toBe(123)
  expect(copy.pattern.flags).toBe('gi')
  expect(copy.total).toBe(2n)
  expect(copy.bytes.buffer).toBe(copy.buffer)
  expect(copy.view.buffer).toBe(copy.buffer)
  copy.bytes[0] = 42
  expect(copy.view.getUint8(2)).toBe(42)
  expect(bytes[0]).toBe(0)
  expect(snapshot(copy)).toEqual(copy)
})

it('reads getters once without subscribing, notifying or disabling subsequent tracking', () => {
  const state = debugReactive({ count: 0 }, 'row')
  const other = signal(0)
  const read = vi.fn(() => state.count)
  const input = readonly(
    reactive({
      get source() {
        return read()
      },
      state,
    }),
  )
  const watch = vi.fn(() => state.count)
  const stopWatch = effect(watch)
  const stop = effect(() => {
    const copy = snapshot(input)
    copy.state.count++
    void other.value
  })
  try {
    flushSync()
    expect(watch).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledOnce()
    state.count++
    flushSync()
    expect(watch).toHaveBeenCalledTimes(2)
    expect(read).toHaveBeenCalledOnce()
    other.value++
    flushSync()
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    stop()
    stopWatch()
  }
})

it('rejects unsupported resources and propagates getter failures', () => {
  class Resource {
    label = 'private'
  }
  const invalid: unknown[] = [
    () => {},
    Symbol(),
    new WeakMap(),
    new WeakSet(),
    Promise.resolve(),
    new Resource(),
    document.createElement('button'),
  ]
  if (typeof SharedArrayBuffer !== 'undefined')
    invalid.push(new Uint8Array(new SharedArrayBuffer(1)))
  for (const value of invalid) {
    expect(() => snapshot(reactive({ value }))).toThrow(
      expect.objectContaining({ name: 'DataCloneError' }),
    )
  }
  expect(() =>
    snapshot({
      get name() {
        throw new Error('cannot read')
      },
    }),
  ).toThrow('cannot read')
})

it('rejects native collections that would lose entries when raw and proxy keys coincide', () => {
  const item = { sku: 'A' }
  const proxy = reactive(item)
  const prices = new Map([
    [item, 1],
    [proxy, 2],
  ])
  const selected = new Set([item, readonly(proxy)])
  for (const values of [prices, selected]) {
    expect(() => snapshot(values)).toThrow(expect.objectContaining({ name: 'DataCloneError' }))
    expect(values.size).toBe(2)
  }
})
