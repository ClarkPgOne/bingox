import { expect, it, vi } from 'vitest'
import { createRoot, effect, mount, nextTick, signal } from 'bingox'
import { action, type Action, type ActionContext } from 'bingox/async'
import { compile } from '@bingox/compiler'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

it('renders button state, blocks duplicate starts, preserves disabled and releases listeners', async () => {
  const request = deferred<string>()
  const run = vi.fn(() => request.promise)
  function Editor() {
    const save = action(run)
    let locked = false
    return (
      <form>
        <button action={save} pending="Saving" disabled={locked}>
          Save
        </button>
        <button type="button" onClick={() => (locked = true)}>
          Lock
        </button>
        <output>{save.data}</output>
      </form>
    )
  }
  const host = document.createElement('div')
  const stop = mount(Editor, host)
  const [save, lock] = host.querySelectorAll('button')
  expect(save.type).toBe('button')
  save.click()
  save.click()
  await nextTick()
  expect(save.disabled).toBe(true)
  expect(save.getAttribute('aria-busy')).toBe('true')
  expect(save.textContent).toBe('Saving')
  expect(run).toHaveBeenCalledTimes(1)
  expect(run).toHaveBeenCalledWith()
  lock.click()
  request.resolve('OK')
  await request.promise
  await nextTick()
  expect(host.querySelector('output')!.textContent).toBe('OK')
  expect(save.textContent).toBe('Save')
  expect(save.disabled).toBe(true)
  expect(save.getAttribute('aria-busy')).toBe('false')
  stop()
  save.disabled = false
  save.click()
  expect(run).toHaveBeenCalledTimes(1)
  expect(() => compile('function A(){return <button onClick={run} action={run}/>}')).toThrow(
    /button action/,
  )
})

it('reports failures and retries with the original arguments', async () => {
  const { save, stop } = createRoot((stop) => {
    let attempts = 0
    return {
      stop,
      save: action((value: number) => {
        if (++attempts === 1) throw new Error('retry')
        return value
      }),
    }
  })
  const first = save(12)
  expect(save(99)).toBe(first)
  await first
  expect(save.error).toBeInstanceOf(Error)
  expect(save.pending).toBe(false)
  expect(await save.retry()).toBe(12)
  expect(save.success).toBe(true)
  save.reset()
  expect(save.data).toBeUndefined()
  expect(await save.retry()).toBeUndefined()
  stop()
})

it('ends a self-joining exclusive validation and accepts the next field value', async () => {
  const { stop, validate } = createRoot((stop) => {
    const validate: Action<[string], boolean | undefined> = action((code: string) =>
      code === code.trim() ? !!code : validate(code.trim()),
    )
    return { stop, validate }
  })
  try {
    const first = validate(' PRODUCT ')
    expect(validate('PRODUCT')).toBe(first)
    await Promise.resolve()
    expect(validate.pending).toBe(false)
    expect(await first).toBeUndefined()
    expect(validate.error).toBeInstanceOf(TypeError)
    expect(validate.success).toBe(false)
    expect(await validate('PRODUCT')).toBe(true)
    expect(validate.error).toBeUndefined()
    expect(validate.success).toBe(true)
  } finally {
    stop()
  }
})

it('aborts stale work immediately and ignores late failures even when the task ignores abort', async () => {
  const signals: AbortSignal[] = []
  const jobs = [deferred<number>(), deferred<number>(), deferred<number>()]
  const { stop, search } = createRoot((stop) => ({
    stop,
    search: action(
      function (i: number) {
        signals.push(this.signal)
        return jobs[i].promise
      },
      { mode: 'latest' },
    ),
  }))
  const first = search(0)
  const second = search(1)
  expect(await first).toBeUndefined()
  expect(signals[0].aborted).toBe(true)
  expect(search.pending).toBe(true)
  jobs[1].resolve(22)
  expect(await second).toBe(22)
  jobs[0].reject(new Error('stale'))
  await Promise.resolve()
  expect(search.data).toBe(22)
  expect(search.error).toBeUndefined()
  const last = search(2)
  stop()
  expect(await last).toBeUndefined()
  expect(signals[2].aborted).toBe(true)
  expect(await search(0)).toBeUndefined()
  expect(signals.length).toBe(3)
})

it('queues in order, continues after failures and drops waiting work on cancel', async () => {
  const jobs = [deferred<number>(), deferred<number>()]
  const run = vi.fn((i: number) => jobs[i].promise)
  const { save, stop } = createRoot((stop) => ({ stop, save: action(run, { mode: 'queue' }) }))
  const calls = [save(0), save(1), save(2)]
  expect(run).toHaveBeenCalledTimes(1)
  jobs[0].reject(new Error('failed'))
  await calls[0]
  expect(save.pending).toBe(true)
  expect(run).toHaveBeenLastCalledWith(1)
  save.cancel()
  expect(await Promise.all(calls)).toEqual([undefined, undefined, undefined])
  expect(run).toHaveBeenCalledTimes(2)
  expect(save.pending).toBe(false)
  stop()
})

it('parallel jobs resolve separately and publish the newest invocation', async () => {
  const jobs = [deferred<number>(), deferred<number>()]
  const { load, stop } = createRoot((stop) => ({
    stop,
    load: action((n: number) => jobs[n].promise, { mode: 'parallel' }),
  }))
  const a = load(0)
  const b = load(1)
  jobs[1].resolve(2)
  expect(await b).toBe(2)
  expect(load.pending).toBe(true)
  jobs[0].resolve(1)
  expect(await a).toBe(1)
  expect(load.data).toBe(2)
  expect(load.pending).toBe(false)
  stop()
})
it('aborts before starting the latest callback and respects synchronous replacements during abort', async () => {
  const events: string[] = []
  const { search, stop } = createRoot((stop) => {
    const search = action(
      function (name: string) {
        events.push('start ' + name)
        this.signal.addEventListener('abort', () => {
          events.push('abort ' + name)
          if (name === 'one') void search('three')
        })
        return name
      },
      { mode: 'latest' },
    )
    return { search, stop }
  })
  const first = search('one')
  const second = search('two')
  expect(await Promise.all([first, second])).toEqual([undefined, undefined])
  expect(events).toEqual(['start one', 'abort one', 'start three'])
  expect(search.data).toBe('three')
  expect(search.pending).toBe(false)
  stop()
})
it('rejects unknown concurrency policies instead of allowing duplicate starts', () => {
  expect(() => action(() => 1, { mode: 'typo' as never })).toThrow(/action mode/)
})

it('settles every queued caller even when an abort listener immediately starts another job', async () => {
  const { save, stop } = createRoot((stop) => {
    const save = action(
      function (id: number) {
        if (!id)
          this.signal.addEventListener('abort', () => {
            void save(42)
          })
        return id
      },
      { mode: 'queue' },
    )
    return { save, stop }
  })
  const requests = Array.from({ length: 1000 }, (_, id) => save(id))
  save.cancel()
  expect((await Promise.all(requests)).every((value) => value === undefined)).toBe(true)
  expect(save.pending).toBe(false)
  expect(save.data).toBe(42)
  stop()
})

it.each(['exclusive', 'queue', 'latest', 'parallel'] as const)(
  'checks live disabled and pending state before dispatching a %s button',
  async (mode) => {
    const request = deferred<number>()
    const run = vi.fn(() => request.promise)
    const locked = signal(false)
    function Editor() {
      const save = action(run, { mode })
      return (
        <button type="submit" action={save} disabled={locked.value} pending="Saving">
          Submit
        </button>
      )
    }
    const host = document.createElement('main')
    const stop = mount(Editor, host)
    const button = host.querySelector('button')!
    const click = () => button.dispatchEvent(new MouseEvent('click', { cancelable: true }))
    locked.value = true
    expect(click()).toBe(false)
    expect(run).not.toHaveBeenCalled()
    locked.value = false
    expect(click()).toBe(true)
    expect(click()).toBe(false)
    await nextTick()
    expect(button.textContent).toBe('Saving')
    expect(button.disabled).toBe(true)
    request.resolve(1)
    await request.promise
    await nextTick()
    expect(button.disabled).toBe(false)
    expect(button.textContent).toBe('Submit')
    expect(run).toHaveBeenCalledTimes(1)
    stop()
  },
)

it.each(['action={other}', 'disabled={locked} disabled', 'pending="Save" pending="Wait"'])(
  'rejects ambiguous action button state with %s',
  (conflict) => {
    expect(() => compile('function A(){return <button action={save} ' + conflict + '/>}')).toThrow(
      /button action/,
    )
  },
)

it.each(['latest', 'parallel'] as const)(
  'guards user writes from an older %s response even after the newer response settled',
  async (mode) => {
    const requests = [deferred<string>(), deferred<string>()]
    const writes: string[] = []
    const contexts: ActionContext[] = []
    const { load, stop } = createRoot((stop) => ({
      stop,
      load: action(
        async function (id: number) {
          contexts.push(this)
          const value = await requests[id].promise
          if (this.isCurrent()) writes.push(value)
          return value
        },
        { mode },
      ),
    }))
    const older = load(0)
    expect(contexts[0].isCurrent()).toBe(true)
    const newer = load(1)
    expect(contexts[0].isCurrent()).toBe(false)
    expect(contexts[0].signal.aborted).toBe(mode === 'latest')
    requests[1].resolve('new')
    expect(await newer).toBe('new')
    expect(contexts[1].isCurrent()).toBe(false)
    requests[0].resolve('old')
    expect(await older).toBe(mode === 'latest' ? undefined : 'old')
    expect(writes).toEqual(['new'])
    expect(load.data).toBe('new')
    expect(load.pending).toBe(false)
    stop()
  },
)

it('transfers ownership when a queued job starts and clears it before abort listeners run', async () => {
  const jobs = [deferred<string>(), deferred<string>()]
  const contexts: ActionContext[] = []
  const aborts: boolean[] = []
  const { save, stop } = createRoot((stop) => ({
    stop,
    save: action(
      function (id: number) {
        contexts.push(this)
        this.signal.addEventListener('abort', () => aborts.push(this.isCurrent()))
        return jobs[id].promise
      },
      { mode: 'queue' },
    ),
  }))
  const first = save(0)
  const second = save(1)
  const queued = save(2)
  expect(contexts.map((job) => job.isCurrent())).toEqual([true])
  jobs[0].resolve('saved')
  expect(await first).toBe('saved')
  expect(contexts.map((job) => job.isCurrent())).toEqual([false, true])
  stop()
  expect(aborts).toEqual([false])
  expect(await Promise.all([second, queued, save.retry()])).toEqual([
    undefined,
    undefined,
    undefined,
  ])
  jobs[1].reject(new Error('late failure'))
  await Promise.resolve()
  expect(contexts).toHaveLength(2)
  expect(save.success).toBe(false)
  expect(save.error).toBeUndefined()
  expect(save.pending).toBe(false)
})

it('does not subscribe a cancelling effect to the reads of an abort listener', async () => {
  const incidental = signal('unrelated')
  const requests: string[] = []
  const stop = createRoot((stop) => {
    const save = action(function () {
      this.signal.addEventListener('abort', () => requests.push(incidental.value))
      return new Promise<void>(() => {})
    })
    effect(() => {
      void save()
      save.cancel()
    })
    return stop
  })
  incidental.value = 'changed'
  await nextTick()
  expect(requests).toEqual(['unrelated'])
  stop()
})

it('keeps thenable inspection from subscribing the caller to request state', async () => {
  const incidental = signal(0)
  const response = Promise.resolve(7)
  const run = vi.fn(() => ({
    get then() {
      void incidental.value
      return response.then.bind(response)
    },
  }))
  const { stop, first } = createRoot((stop) => {
    const load = action(run)
    let first!: Promise<number | undefined>
    effect(() => {
      first = load()
    })
    return { stop, first }
  })
  try {
    expect(await first).toBe(7)
    incidental.value++
    await nextTick()
    expect(run).toHaveBeenCalledTimes(1)
  } finally {
    stop()
  }
})

it('disables a pending replacement when an abort listener disposes the action owner', async () => {
  const request = deferred<string>()
  const calls: string[] = []
  const load = createRoot((stop) =>
    action(
      function (name: string) {
        calls.push(name)
        this.signal.addEventListener('abort', stop)
        return request.promise
      },
      { mode: 'latest' },
    ),
  )
  const first = load('one')
  const next = load('two')
  request.reject(new Error('discarded'))
  expect(await Promise.all([first, next, load.retry(), load('three')])).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ])
  expect(calls).toEqual(['one'])
  expect(load.pending).toBe(false)
  expect(load.error).toBeUndefined()
  expect(load.success).toBe(false)
})
