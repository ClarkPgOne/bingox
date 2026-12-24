import { expect, it, vi } from 'vitest'
import { createRoot, effect, element, flushSync, nextTick, onCleanup, signal } from 'bingox'
import { createDependency, Scope } from '@bingox/reactivity'
import { cancelJob, queueJob } from '@bingox/scheduler'

it('shares the scheduled drain across synchronous commits and settles every tick waiter', async () => {
  const jobs: number[] = []
  const value = signal(0)
  const stop = effect(() => {
    jobs.push(value.value)
  })
  try {
    value.value = 1
    const first = nextTick()
    for (let i = 1; i <= 128; i++) {
      value.value = i
      flushSync()
    }
    value.value = 129
    const last = nextTick()
    expect(last).toBe(first)
    expect(jobs).toHaveLength(129)
    await last
    expect(jobs).toEqual(Array.from({ length: 130 }, (_, i) => i))
  } finally {
    stop()
  }
})

it('preserves microtask order and resolves nextTick registered inside a running job', async () => {
  const log: string[] = []
  let nested!: Promise<void>
  queueJob(() => {
    log.push('first')
    nested = nextTick()
    queueJob(() => log.push('second'))
  })
  queueMicrotask(() => log.push('peer'))
  const queued = nextTick()
  await queued
  expect(nested).toBe(queued)
  expect(log).toEqual(['first', 'second', 'peer'])
  expect(nextTick()).not.toBe(queued)
})

it('forwards aggregated async failures, drains later jobs and recovers after a failed sync commit', async () => {
  const listener = vi.fn()
  queueJob(() => {
    throw new Error('a')
  })
  queueJob(() => {
    throw new Error('b')
  })
  queueJob(listener)
  const failed = nextTick()
  expect(nextTick()).toBe(failed)
  await expect(failed).rejects.toMatchObject({ errors: [new Error('a'), new Error('b')] })
  expect(listener).toHaveBeenCalledOnce()
  queueJob(() => {
    throw new Error('sync')
  })
  expect(flushSync).toThrow('sync')
  queueJob(listener)
  await nextTick()
  expect(listener).toHaveBeenCalledTimes(2)
})

it('keeps each cleanup registration in a wide scope', () => {
  const clean = vi.fn()
  const stop = createRoot((dispose) => {
    for (let i = 0; i < 24; i++) onCleanup(clean)
    return dispose
  })
  stop()
  stop()
  expect(clean).toHaveBeenCalledTimes(24)
})

it('preserves repeated cleanups and reverse order after early removal', () => {
  const scope = new Scope()
  const log: string[] = []
  const repeated = () => log.push('duplicate')
  const discarded = () => log.push('discarded')
  scope.add(() => log.push('first'))
  scope.add(discarded)
  for (let i = 0; i < 23; i++) scope.add(repeated)
  scope.delete(discarded)
  scope.add(repeated)
  scope.add(() => log.push('last'))
  scope.clear()
  scope.clear()
  expect(log).toEqual(['last', ...Array(24).fill('duplicate'), 'first'])
})

it('removes the newest repeated cleanup even when another task follows it', () => {
  const scope = new Scope()
  const log: string[] = []
  const repeated = Object.freeze(() => log.push('repeated'))
  scope.add(repeated)
  scope.add(() => log.push('between'))
  scope.add(repeated)
  scope.add(() => log.push('last'))
  scope.delete(repeated)
  scope.clear()
  expect(log).toEqual(['last', 'between', 'repeated'])
})

it('detaches mixed child roots and effects in any order before stopping their owner', () => {
  const log: number[] = []
  const handles: (() => void)[] = []
  const stop = createRoot((dispose) => {
    for (let i = 0; i < 512; i++) {
      const setup = () => onCleanup(() => log.push(i))
      handles.push(
        i % 2
          ? effect(setup)
          : createRoot((release) => {
              setup()
              return release
            }),
      )
    }
    return dispose
  })
  const order = [...Array.from({ length: 256 }, (_, i) => i), 511, 352, 510, 257]
  for (const i of order) {
    handles[i]()
    handles[i]()
  }
  expect(log).toEqual(order)
  stop()
  stop()
  const remaining = handles
    .map((_, i) => i)
    .filter((i) => !order.includes(i))
    .reverse()
  expect(log).toEqual([...order, ...remaining])
})

it('reuses a scope after removing tail registrations in reverse order', () => {
  const scope = new Scope()
  const old = vi.fn()
  const current = vi.fn()
  scope.add(old)
  scope.add(old)
  scope.delete(old)
  scope.delete(old)
  scope.add(current)
  scope.clear()
  expect(old).not.toHaveBeenCalled()
  expect(current).toHaveBeenCalledOnce()
})

it('deduplicates reads and releases the last observer after sharing a dependency', () => {
  const dep = createDependency()
  const log: number[] = []
  const observe = (id: number) =>
    effect(() => {
      dep.track()
      dep.track()
      log.push(id)
    })
  const first = observe(1)
  const second = observe(2)
  const third = observe(3)
  second()
  dep.notify()
  first()
  flushSync()
  expect(log).toEqual([1, 2, 3, 3])
  expect(dep.empty).toBe(false)
  third()
  expect(dep.empty).toBe(true)
  const last = observe(4)
  dep.notify()
  flushSync()
  last()
  expect(log).toEqual([1, 2, 3, 3, 4, 4])
  expect(dep.empty).toBe(true)
})

it('keeps surviving jobs when a wide set of live observers is pruned', () => {
  const v = signal(0)
  const log: number[] = []
  const dispose = createRoot((stop) => {
    const listeners = Array.from({ length: 64 }, (_, i) =>
      effect(() => {
        if (v.value) log.push(i)
      }),
    )
    v.value++
    for (let i = 0; i < 64; i += 2) listeners[i]()
    return stop
  })
  flushSync()
  expect(log).toEqual(Array.from({ length: 32 }, (_, i) => 2 * i + 1))
  dispose()
  v.value++
  flushSync()
  expect(log).toHaveLength(32)
})

it('deduplicates frozen callbacks, cancels them and allows requeueing without binding this', async () => {
  const calls: unknown[] = []
  const job = Object.freeze(function (this: unknown) {
    calls.push(this)
    queueJob(job)
    cancelJob(job)
  })
  cancelJob(job)
  queueJob(job)
  queueJob(job)
  cancelJob(job)
  flushSync()
  expect(calls).toEqual([])
  queueJob(job)
  queueJob(job)
  await nextTick()
  expect(calls).toEqual([undefined])
})

it.each([false, true])(
  'limits reentrant callbacks to 100 executions (nested: %s)',
  async (nested) => {
    let runs = 0
    const job = () => {
      runs++
      queueJob(job)
    }
    queueJob(nested ? () => queueJob(job) : job)
    expect(flushSync).toThrow(/circular/)
    expect(runs).toBe(100)
    const after = vi.fn()
    queueJob(after)
    await nextTick()
    expect(after).toHaveBeenCalledOnce()
  },
)

it('does not charge a cancelled initial slot against the reentrant run limit', async () => {
  const later = vi.fn()
  let runs = 0
  const repeat = () => {
    runs++
    queueJob(repeat)
    if (runs === 100) queueJob(later)
  }
  queueJob(() => {
    cancelJob(repeat)
    queueJob(repeat)
  })
  queueJob(repeat)
  expect(flushSync).toThrow(/circular/)
  expect(runs).toBe(100)
  expect(later).not.toHaveBeenCalled()
  // The failed drain must release slots even for jobs beyond the overflow.
  queueJob(later)
  await nextTick()
  expect(later).toHaveBeenCalledOnce()
})

it('reports a cleanup failure in a group after all tasks have run', () => {
  const after = vi.fn()
  const stop = createRoot((dispose) => {
    onCleanup(after)
    onCleanup(() => {
      throw new Error('failed')
    })
    return dispose
  })
  expect(stop).toThrow(AggregateError)
  expect(after).toHaveBeenCalledOnce()
})

it('keeps a pair inline across reruns and reuses its subscriber set after a third reader', () => {
  const dep = createDependency()
  const index = () => Object.values(dep).find((value) => value instanceof Set)
  const log: number[] = []
  const observe = (id: number) =>
    effect(() => {
      dep.track()
      dep.track()
      log.push(id)
    })
  const first = observe(1)
  const second = observe(2)
  dep.notify()
  flushSync()
  expect(index()).toBeUndefined()
  expect(log.splice(0)).toEqual([1, 2, 1, 2])

  first()
  const replacement = observe(3)
  dep.notify()
  flushSync()
  expect(log.splice(0)).toEqual([3, 2, 3])
  expect(index()).toBeUndefined()

  const third = observe(4)
  const shared = index()
  expect(shared?.size).toBe(3)
  third()
  dep.notify()
  flushSync()
  expect(log).toEqual([4, 2, 3])
  expect(index()).toBe(shared)
  second()
  replacement()
  expect(dep.empty).toBe(true)
  expect(index()).toBeUndefined()
})

it('deduplicates, cancels and requeues both ends of a wide job queue', async () => {
  const order: number[] = []
  const jobs = Array.from({ length: 1024 }, (_, i) => ({ run: () => order.push(i) }))
  for (const job of jobs) {
    queueJob(job)
    queueJob(job)
  }
  cancelJob(jobs[0])
  cancelJob(jobs[1023])
  queueJob(jobs[1023])
  queueJob(jobs[0])
  cancelJob(jobs[1023])
  flushSync()
  expect(order).toEqual([...Array.from({ length: 1022 }, (_, i) => i + 1), 0])
  order.length = 0
  queueJob(jobs[1023])
  queueJob(jobs[0])
  cancelJob(jobs[0])
  await nextTick()
  expect(order).toEqual([1023])
})

it('detaches failed text readers from a live scope even when cleanup throws', async () => {
  class Host extends Scope {
    get count() {
      return this.tasks?.length ?? 0
    }
  }
  const scope = new Host()
  const source = signal('initial')
  const cleaned = vi.fn()
  const read = vi.fn(() => {
    void source.value
    onCleanup(() => {
      onCleanup(cleaned)
      throw new Error('cleanup')
    })
    throw new Error('setup')
  })
  scope.setup(() => {
    expect(() => element('span', null, read)).toThrow(
      expect.objectContaining({ errors: [new Error('setup'), new Error('cleanup')] }),
    )
    expect(scope.count).toBe(1)
  })
  source.value = 'retry'
  await nextTick()
  expect(read).toHaveBeenCalledOnce()
  scope.clear()
  expect(cleaned).toHaveBeenCalledOnce()
  expect(scope.count).toBe(0)
})
