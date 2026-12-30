import { expect, it } from 'vitest'
import { cancelJob, flushSync, nextTick, prioritize, queueJob } from '@bingox/scheduler'

function selector(run: () => void) {
  const job = {
    run,
    invalidate() {
      queueJob(this)
    },
  }
  prioritize(job)
  return job
}

it('keeps cancellation slots stable in wide mixed batches and drains selectors in creation order', async () => {
  const order: number[] = []
  const count = 1024
  const regular = Array.from({ length: count }, (_, i): { slot?: number; run(): void } => ({
    run() {
      order.push(count + i)
    },
  }))
  const selectors = regular.map((_, i) => selector(() => order.push(i)))
  for (const job of regular) queueJob(job)
  const slots = regular.map((j) => j.slot)
  // A permutation forces out-of-order insertion. Queueing each selector
  // twice must still leave exactly one live job, including after a cancel.
  for (let i = 0; i < count; i++) {
    const job = selectors[(i * 773) % count]
    job.invalidate()
    if (i % 3 === 0) cancelJob(job)
    job.invalidate()
  }
  const moved = regular.filter((job, i) => job.slot !== slots[i]).length
  cancelJob(regular[0])
  queueJob(regular[0])
  await nextTick()
  expect(moved).toBe(0)
  expect(order).toEqual([
    ...selectors.map((_, i) => i),
    ...regular.slice(1).map((_, i) => count + i + 1),
    count,
  ])
})

it('rechecks priority and cancellation after a job schedules earlier selectors', async () => {
  const order: number[] = []
  const first = selector(() => order.push(1))
  const middle = selector(() => {
    order.push(2)
    first.invalidate()
    cancelJob(last)
    flushSync()
  })
  const last = selector(() => order.push(3))
  queueJob(() => order.push(4))
  last.invalidate()
  middle.invalidate()
  await nextTick()
  expect(order).toEqual([2, 1, 4])
  last.invalidate()
  await nextTick()
  expect(order).toEqual([2, 1, 4, 3])
})

it('charges reentrant selectors against their own limit even with untouched jobs behind them', async () => {
  let runs = 0
  const repeat = selector(() => {
    runs++
    repeat.invalidate()
  })
  const remaining = selector(() => {
    runs += 1000
  })
  repeat.invalidate()
  remaining.invalidate()
  for (let i = 0; i < 256; i++)
    queueJob(() => {
      runs += 1000
    })
  expect(flushSync).toThrow(/circular/)
  expect(runs).toBe(100)
  remaining.invalidate()
  await nextTick()
  expect(runs).toBe(1100)
})
