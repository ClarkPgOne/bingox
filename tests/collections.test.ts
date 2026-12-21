import { createRoot, effect, nextTick } from 'bingox'
import { reactive, reactiveMap, reactiveSet } from '@bingox/store'
import { describe, expect, it, vi } from 'vitest'

describe('opt-in reactive collections', () => {
  it('tracks Map keys and wraps object values', async () => {
    const map = reactiveMap(new Map([['row', { count: 1 }]]))
    const read = vi.fn(() => map.get('row')?.count)
    const stop = effect(read)
    try {
      map.get('row')!.count = 2
      await nextTick()
      expect(read).toHaveLastReturnedWith(2)
      map.set('row', { count: 3 })
      await nextTick()
      expect(read).toHaveLastReturnedWith(3)
      map.delete('row')
      await nextTick()
      expect(read).toHaveLastReturnedWith(undefined)
    } finally {
      stop()
    }
  })

  it('tracks Map iteration and deduplicates wrappers for the same source', async () => {
    const source = new Map<string, number>([['a', 1]])
    const map = reactiveMap(source)
    expect(reactiveMap(source)).toBe(map)
    const read = vi.fn(() => [...map].map(([key, value]) => key + value).join(','))
    const stop = effect(read)
    try {
      map.set('b', 2)
      await nextTick()
      expect(read).toHaveLastReturnedWith('a1,b2')
      map.clear()
      await nextTick()
      expect(read).toHaveLastReturnedWith('')
    } finally {
      stop()
    }
  })

  it('keeps unchanged values quiet and normalizes proxy keys', async () => {
    const key = { id: 1 }
    const state = reactive({ key })
    const source = new Map([[key, 1]])
    const map = reactiveMap(source)
    const read = vi.fn(() => map.get(state.key))
    const stop = effect(read)
    try {
      map.set(key, 1)
      await nextTick()
      expect(read).toHaveBeenCalledOnce()
      map.set(key, 2)
      await nextTick()
      expect(read).toHaveLastReturnedWith(2)
    } finally {
      stop()
    }
  })

  it('tracks Set membership and iteration', async () => {
    const source = new Set(['a'])
    const set = reactiveSet(source)
    expect(reactiveSet(source)).toBe(set)
    const has = vi.fn(() => set.has('b'))
    const list = vi.fn(() => [...set].join(','))
    const stopHas = effect(has)
    const stopList = effect(list)
    try {
      set.add('b')
      await nextTick()
      expect(has).toHaveLastReturnedWith(true)
      expect(list).toHaveLastReturnedWith('a,b')
      set.delete('a')
      await nextTick()
      expect(list).toHaveLastReturnedWith('b')
    } finally {
      stopHas()
      stopList()
    }
  })

  it('wraps iterator values and preserves forEach callback contracts', () => {
    const row = { id: 1 }
    const map = reactiveMap(new Map([['row', row]]))
    const entries = [...map.entries()]
    expect(entries[0][0]).toBe('row')
    expect(entries[0][1]).not.toBe(row)
    expect(entries[0][1].id).toBe(1)
    const mapSeen: string[] = []
    map.forEach((value, key, owner) => {
      mapSeen.push(`${key}:${value.id}:${owner === map}`)
    })
    expect(mapSeen).toEqual(['row:1:true'])

    const item = { id: 2 }
    const set = reactiveSet(new Set([item]))
    expect([...set][0]).not.toBe(item)
    const setSeen: number[] = []
    set.forEach((value, key, owner) => {
      setSeen.push(value.id + key.id + (owner === set ? 0 : 1))
    })
    expect(setSeen).toEqual([4])
  })

  it('does not add collection proxying to default deep reactive state', () => {
    const native = new Map([['a', 1]])
    expect(reactive({ native }).native).toBe(native)
  })

  it('releases collection readers when their root is disposed', async () => {
    const set = reactiveSet(new Set<number>())
    const read = vi.fn(() => set.size)
    const root = createRoot((dispose) => {
      effect(read)
      return dispose
    })
    expect(read).toHaveBeenCalledOnce()
    root()
    set.add(1)
    await nextTick()
    expect(read).toHaveBeenCalledOnce()
  })
})
