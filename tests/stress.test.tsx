import { it, expect, vi } from 'vitest'
import { For, lazy, signal, mount, nextTick, onCleanup } from 'bingox'
import { compile } from '@bingox/compiler'

it('hoists static DOM and returns independent clones', () => {
  const code = compile('const View=()=> <div><b>fixed</b><i>{x}</i></div>').code
  expect(code).toContain('template as')
  expect(code).toContain('() => x')
  function Title() {
    return (
      <section>
        <b>static</b>
        <i>!</i>
      </section>
    )
  }
  const host = document.createElement('div')
  const dispose = mount(
    () => (
      <>
        <Title />
        <Title />
      </>
    ),
    host,
  )
  expect(host.children).toHaveLength(2)
  host.querySelector('b')!.textContent = 'changed'
  expect(host.querySelectorAll('b')[1].textContent).toBe('static')
  dispose()
})

it('preserves active rows through many insert, delete, replace and shuffle operations', async () => {
  const host = document.createElement('div')
  const values = signal<number[]>([1, 2, 3, 4])
  const setup = vi.fn(),
    cleanup = vi.fn()
  const dispose = mount(
    () => (
      <For each={values.value} by={(n) => n}>
        {(row, index) => {
          setup()
          onCleanup(cleanup)
          return (
            <b data-id={row()}>
              {row()}-{index()}
            </b>
          )
        }}
      </For>
    ),
    host,
  )
  let seed = 321
  const next = () => {
    seed = (seed * 16807) % 2147483647
    return seed
  }
  for (let i = 0; i < 100; i++) {
    const previous = new Map(Array.from(host.children, (el) => [el.getAttribute('data-id'), el]))
    const list = [...new Set(Array.from({ length: next() % 25 }, () => next() % 15))]
    values.value = list
    await nextTick()
    expect(Array.from(host.children, (el) => el.textContent)).toEqual(
      list.map((n, i) => n + '-' + i),
    )
    for (const el of host.children) {
      const old = previous.get(el.getAttribute('data-id'))
      if (old) expect(el).toBe(old)
    }
    expect(setup.mock.calls.length - cleanup.mock.calls.length).toBe(list.length)
  }
  dispose()
  expect(cleanup).toHaveBeenCalledTimes(setup.mock.calls.length)
})

it('recovers after an invalid list update and cleans partial new rows', async () => {
  const host = document.createElement('div')
  const values = signal([1])
  const cleanup = vi.fn()
  const dispose = mount(
    () => (
      <For each={values.value} by={(n) => n}>
        {(item) => {
          onCleanup(cleanup)
          return <b>{item()}</b>
        }}
      </For>
    ),
    host,
  )
  values.value = [1, 2, 2]
  await expect(nextTick()).rejects.toThrow('duplicate')
  expect(host.textContent).toBe('1')
  expect(cleanup).toHaveBeenCalledOnce()
  values.value = [3, 1]
  await nextTick()
  expect(host.textContent).toBe('31')
  dispose()
  expect(cleanup).toHaveBeenCalledTimes(3)
})

it('loads an async component once, keeps props live and releases it on unmount', async () => {
  const host = document.createElement('div')
  const value = signal(1)
  const cleanup = vi.fn()
  const load = vi.fn(async () => ({
    default: (p: { value: number }) => {
      onCleanup(cleanup)
      return <i>{p.value}</i>
    },
  }))
  const Async = lazy(load, { fallback: () => <b>loading</b> })
  const dispose = mount(
    () => (
      <>
        <Async value={value.value} />
        <Async value={value.value} />
      </>
    ),
    host,
  )
  expect(host.textContent).toBe('loadingloading')
  await vi.waitFor(() => expect(host.textContent).toBe('11'))
  expect(load).toHaveBeenCalledOnce()
  value.value++
  await nextTick()
  expect(host.textContent).toBe('22')
  dispose()
  expect(cleanup).toHaveBeenCalledTimes(2)
})

it('ignores resolutions after disposal and supports an error fallback', async () => {
  const host = document.createElement('div')
  const render = vi.fn(() => <b>late</b>)
  const Async = lazy(async () => ({ default: render }))
  mount(() => <Async />, host)()
  const Fail = lazy(
    async () => {
      throw Error('network')
    },
    { error: () => <em>offline</em> },
  )
  const dispose = mount(() => <Fail />, host)
  await vi.waitFor(() => expect(host.textContent).toBe('offline'))
  expect(render).not.toHaveBeenCalled()
  dispose()
})

it('retries a failed lazy import without treating a callable component as a promise', async () => {
  const host = document.createElement('main')
  const then = vi.fn()
  const view = Object.assign(() => <b>ready</b>, { then })
  let attempts = 0
  const Async = lazy(
    async () => {
      if (++attempts === 1) throw new Error('retry')
      return { default: view }
    },
    { error: () => 'failed' },
  )
  mount(() => <Async />, host)
  await vi.waitFor(() => expect(host.textContent).toBe('failed'))
  const stop = mount(() => <Async />, host)
  await vi.waitFor(() => expect(host.textContent).toBe('ready'))
  expect(attempts).toBe(2)
  expect(then).not.toHaveBeenCalled()
  stop()
})

it('shares a lazy retry after rejection and keeps a loaded view across remounts', async () => {
  const reason = new Error('offline')
  const error = vi.fn((cause: unknown) => (cause === reason ? 'offline' : 'unexpected'))
  const load = vi.fn(async () => {
    if (load.mock.calls.length === 1) throw reason
    return { default: () => <b>ready</b> }
  })
  const Async = lazy(load, { fallback: () => 'waiting', error })
  const a = document.createElement('main')
  const b = document.createElement('main')
  const render = () => <Async />
  const disposeA = mount(render, a)
  const disposeB = mount(render, b)
  disposeA()
  try {
    await vi.waitFor(() => expect(b.textContent).toBe('offline'))
    expect(error).toHaveBeenCalledTimes(1)
    expect(a.childNodes).toHaveLength(0)
  } finally {
    disposeB()
  }
  const retryA = mount(render, a)
  const retryB = mount(render, b)
  try {
    expect(a.textContent).toBe('waiting')
    await vi.waitFor(() => expect([a.textContent, b.textContent]).toEqual(['ready', 'ready']))
  } finally {
    retryB()
    retryA()
  }
  const cached = mount(render, a)
  try {
    expect(a.textContent).toBe('ready')
    expect(load).toHaveBeenCalledTimes(2)
  } finally {
    cached()
  }
})

it('retries a failed lazy import from its current error view', async () => {
  const host = document.createElement('main')
  const failure = new Error('offline')
  let attempts = 0
  let retry!: () => void
  const Async = lazy(
    async () => {
      if (++attempts === 1) throw failure
      return { default: () => <b>ready</b> }
    },
    {
      fallback: () => 'loading',
      error: (reason, again) => {
        retry = again
        return <button onClick={again}>{String(reason)}</button>
      },
    },
  )
  const stop = mount(() => <Async />, host)
  try {
    await vi.waitFor(() => expect(host.textContent).toBe('Error: offline'))
    expect(retry).toBeTypeOf('function')
    host.querySelector('button')!.click()
    await vi.waitFor(() => expect(host.textContent).toBe('ready'))
    expect(attempts).toBe(2)
  } finally {
    stop()
  }
})
