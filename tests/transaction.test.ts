import { expect, it } from 'vitest'
import { effect, nextTick, signal } from 'bingox'
import { transaction } from 'bingox/transaction'

it('commits nested transactions once on the outer call', () => {
  const first = signal(0)
  const second = signal(0)
  const values: number[] = []
  const stop = effect(() => values.push(first.value + second.value))
  try {
    transaction(() => {
      first.value = 1
      transaction(() => {
        second.value = 2
        expect(values).toEqual([0])
      })
      expect(values).toEqual([0])
    })
    expect(values).toEqual([0, 3])
  } finally {
    stop()
  }
})

it('leaves failed transaction work for the normal microtask drain', async () => {
  const value = signal(0)
  const values: number[] = []
  const stop = effect(() => values.push(value.value))
  try {
    expect(() =>
      transaction(() => {
        value.value = 1
        throw new Error('transaction failed')
      }),
    ).toThrow('transaction failed')
    expect(values).toEqual([0])
    await nextTick()
    expect(values).toEqual([0, 1])
  } finally {
    stop()
  }
})

it('continues batching when an inner failure is handled by the outer callback', () => {
  const first = signal(0)
  const second = signal(0)
  const values: number[] = []
  const stop = effect(() => values.push(first.value + second.value))
  try {
    transaction(() => {
      try {
        transaction(() => {
          first.value = 1
          throw new Error('inner failure')
        })
      } catch {
        // The outer transaction still owns the pending commit.
      }
      second.value = 2
    })
    expect(values).toEqual([0, 3])
  } finally {
    stop()
  }
})
