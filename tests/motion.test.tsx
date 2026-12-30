import { afterEach, expect, it, vi } from 'vitest'
import { mount, signal, onCleanup, nextTick, flushSync, type Child } from 'bingox'
import { Transition, TransitionGroup, onMounted, createContext } from 'bingox/components'
import { ErrorBoundary } from 'bingox/errors'
import { renderToString, renderToStringAsync } from 'bingox/server'
import { reactive } from '@bingox/store'

const stops: (() => void)[] = []
function render(view: () => Child) {
  const host = document.createElement('main')
  document.body.append(host)
  const stop = mount(view, host)
  stops.push(stop)
  return { host, stop }
}
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
function deferred() {
  let resolve!: () => void, reject!: (e: unknown) => void
  const promise = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
async function settle() {
  await Promise.resolve()
  await Promise.resolve()
  await nextTick()
}

it('diffs mutable style objects, leaving other inline declarations and unchanged properties alone', () => {
  const style = reactive<Record<string, string | number | null>>({
    color: 'red',
    backgroundColor: 'gold',
    '--itemSize': '1px',
    opacity: 1,
  })
  const { host } = render(() => <div style={style} />)
  const node = host.querySelector('div')!
  node.style.transform = 'translateX(100px)'
  node.style.opacity = '0.5'
  node.style.setProperty('--progress', '0.8')
  const set = vi.spyOn(node.style, 'setProperty')
  delete style.backgroundColor
  style['--itemSize'] = null
  style.color = 'blue'
  flushSync()
  expect(node.style.transform).toBe('translateX(100px)')
  expect(node.style.opacity).toBe('0.5')
  expect(node.style.getPropertyValue('--progress')).toBe('0.8')
  expect(node.style.backgroundColor).toBe('')
  expect(node.style.getPropertyValue('--itemSize')).toBe('')
  expect(node.style.color).toBe('blue')
  expect(set.mock.calls.map((args) => args[0])).not.toContain('opacity')
})

it('removes owned styles only on null and handles switching from raw CSS to object styles', () => {
  const style = signal<string | Record<string, string> | null>('color: red; border-top-width: 1px')
  const { host } = render(() => <div style={style.value} />)
  const node = host.querySelector('div')!
  node.style.opacity = '0.5'
  style.value = { fontSize: '14px', '--xY': 'hi' }
  flushSync()
  expect(node.style.color).toBe('')
  expect(node.style.borderTopWidth).toBe('')
  expect(node.style.fontSize).toBe('14px')
  expect(node.style.getPropertyValue('--xY')).toBe('hi')
  style.value = null
  flushSync()
  expect(node.style.fontSize).toBe('')
  expect(node.style.getPropertyValue('--xY')).toBe('')
  expect(node.style.opacity).toBe('0.5')
})

it('runs onMounted once with refs, context, untracked reads and scoped cleanup', async () => {
  const theme = createContext('outside')
  const logs: string[] = []
  const state = signal(0)
  function Panel() {
    let node!: HTMLElement
    onMounted(() => {
      logs.push('mounted ' + node.isConnected + ' ' + theme.use() + ' ' + state.value)
      onCleanup(() => logs.push('cleanup'))
      return () => logs.push('returned')
    })
    return (
      <article
        ref={(el) => {
          node = el
          logs.push('ref ' + el.isConnected)
        }}
      >
        {state.value}
      </article>
    )
  }
  const { stop } = render(() => {
    theme.provide('inside')
    return <Panel />
  })
  expect(logs).toEqual(['ref false'])
  await nextTick()
  state.value++
  await nextTick()
  expect(logs).toEqual(['ref false', 'mounted true inside 0'])
  stop()
  expect(logs.slice(2)).toEqual(['returned', 'cleanup'])
})

it('skips mount callbacks after disposal, setup failure and server snapshots', async () => {
  const hook = vi.fn()
  const view = () => {
    onMounted(hook)
    return 'ok'
  }
  render(view).stop()
  expect(() =>
    render(() => {
      onMounted(hook)
      throw Error('broken')
    }),
  ).toThrow('broken')
  expect(renderToString(view)).toBe('ok')
  expect(await renderToStringAsync(view)).toBe('ok')
  await nextTick()
  expect(hook).not.toHaveBeenCalled()
})

it('keeps the actual subtree alive through leave, supports reversal and ignores stale settlements', async () => {
  const show = signal(true)
  const jobs = [deferred(), deferred()]
  const signals: AbortSignal[] = []
  const cleaned = vi.fn()
  const entered = vi.fn()
  function Content() {
    onCleanup(cleaned)
    return <input />
  }
  const { host } = render(() => (
    <Transition
      show={show.value}
      enter={entered}
      leave={(_, s) => {
        signals.push(s)
        return jobs[signals.length - 1].promise
      }}
    >
      <Content />
    </Transition>
  ))
  const old = host.querySelector('input')!
  old.value = 'draft'
  show.value = false
  await nextTick()
  expect(old.isConnected).toBe(true)
  expect(old.hasAttribute('inert')).toBe(true)
  expect(cleaned).not.toHaveBeenCalled()
  show.value = true
  await nextTick()
  expect(signals[0].aborted).toBe(true)
  expect(old.hasAttribute('inert')).toBe(false)
  expect(entered).toHaveBeenCalledTimes(1)
  jobs[0].resolve()
  await settle()
  expect(host.querySelector('input')).toBe(old)
  expect(old.value).toBe('draft')
  show.value = false
  await nextTick()
  jobs[1].resolve()
  await settle()
  expect(old.isConnected).toBe(false)
  expect(cleaned).toHaveBeenCalledOnce()
})

it('keeps keyed rows, updates live indices, animates moves and cancels work on teardown', async () => {
  const rows = signal(['a', 'b', 'c'])
  const pending = deferred()
  const moves = vi.fn()
  const entered = vi.fn()
  let abort!: AbortSignal
  const { host, stop } = render(() => (
    <ul>
      <TransitionGroup
        each={rows.value}
        by={(item) => item}
        move={moves}
        enter={entered}
        leave={(_, signal) => {
          abort = signal
          return pending.promise
        }}
      >
        {(item, index) => (
          <li>
            {item()}
            {index()}
          </li>
        )}
      </TransitionGroup>
    </ul>
  ))
  const [a, b, c] = host.querySelectorAll('li')
  for (const el of [a, b, c])
    vi.spyOn(el, 'getBoundingClientRect').mockImplementation(
      () =>
        ({
          left: 0,
          top: Array.from(host.querySelectorAll('li')).indexOf(el) * 24,
        }) as DOMRect,
    )
  rows.value = ['c', 'a', 'd']
  await settle()
  expect(b.isConnected).toBe(true)
  expect(host.querySelector('li')).toBe(c)
  expect(c.textContent).toBe('c0')
  expect(a.textContent).toBe('a1')
  expect(entered).toHaveBeenCalledOnce()
  expect(moves).toHaveBeenCalledWith(c, { x: 0, y: 48 }, expect.any(AbortSignal))
  rows.value = ['c', 'b', 'a']
  await settle()
  expect(host.querySelectorAll('li')[1]).toBe(b)
  stop()
  expect(abort.aborted).toBe(true)
  pending.reject(Error('late'))
  await settle()
  expect(host.childNodes.length).toBe(0)
})

it('releases a node on a rejected leave and observes an animation cancellation', async () => {
  const fail = vi.fn()
  const show = signal(true)
  const leave = deferred()
  const cancel = vi.fn()
  const { host } = render(() => (
    <Transition
      show={show.value}
      onError={fail}
      leave={() => ({ finished: leave.promise, cancel }) as unknown as Animation}
    >
      <section />
    </Transition>
  ))
  show.value = false
  await nextTick()
  const error = Error('animation stopped')
  leave.reject(error)
  await settle()
  expect(fail).toHaveBeenCalledWith(error)
  expect(cancel).toHaveBeenCalledOnce()
  expect(host.children.length).toBe(0)
})
it('normalizes aliases and removes a raw CSS property set to null', () => {
  const style = signal<string | Record<string, string | null>>('color: red')
  const { host } = render(() => <div style={style.value} />)
  const node = host.querySelector('div')!
  style.value = { color: null, backgroundColor: 'gold' }
  flushSync()
  expect(node.style.color).toBe('')
  node.style.backgroundColor = 'lime'
  style.value = { 'background-color': 'gold' }
  flushSync()
  expect(node.style.backgroundColor).toBe('lime')
  style.value = { 'background-color': 'green' }
  flushSync()
  expect(node.style.backgroundColor).toBe('green')
})

it('does not run mount work in a synchronous flush inside a ref', async () => {
  const log: boolean[] = []
  function View() {
    let target!: HTMLElement
    onMounted(() => {
      log.push(target.isConnected)
    })
    return (
      <section
        ref={(el) => {
          target = el
          flushSync()
        }}
      />
    )
  }
  render(View)
  await nextTick()
  expect(log).toEqual([true])
})

it('routes mount errors through the owning boundary and cleans up the failed branch', async () => {
  const cleanup = vi.fn()
  function View() {
    onMounted(() => {
      onCleanup(cleanup)
      throw Error('measurement failed')
    })
    return <canvas />
  }
  const { host } = render(() => (
    <ErrorBoundary fallback={(e) => String(e)}>
      <View />
    </ErrorBoundary>
  ))
  await nextTick()
  expect(host.textContent).toContain('measurement failed')
  expect(cleanup).toHaveBeenCalledOnce()
})

it('removes non-reflexive keys, moves survivors on collapse and preserves existing inert', async () => {
  const rows = signal([NaN, 2])
  const left = deferred()
  const move = vi.fn()
  const { host } = render(() => (
    <TransitionGroup each={rows.value} by={(item) => item} leave={() => left.promise} move={move}>
      {(row) => <div inert>{row()}</div>}
    </TransitionGroup>
  ))
  const [first, second] = host.querySelectorAll('div')
  vi.spyOn(second, 'getBoundingClientRect').mockImplementation(
    () => ({ left: 0, top: first.isConnected ? 20 : 0 }) as DOMRect,
  )
  rows.value = [2]
  await nextTick()
  expect(first.isConnected).toBe(true)
  left.resolve()
  await settle()
  await nextTick()
  expect(first.isConnected).toBe(false)
  expect(first.hasAttribute('inert')).toBe(true)
  expect(move).toHaveBeenCalledWith(second, { x: 0, y: 20 }, expect.any(AbortSignal))
})

it('supports appear, cancels a running enter before leave and releases synchronous failures', async () => {
  const appeared = deferred()
  let current!: AbortSignal
  const fail = vi.fn()
  const show = signal(true)
  const { host } = render(() => (
    <Transition
      show={show.value}
      appear
      enter={(_, signal) => {
        current = signal
        return appeared.promise
      }}
      leave={() => {
        throw Error('cannot animate')
      }}
      onError={fail}
    >
      <section />
    </Transition>
  ))
  await nextTick()
  expect(current.aborted).toBe(false)
  show.value = false
  await nextTick()
  expect(current.aborted).toBe(true)
  appeared.reject(Error('cancelled'))
  await settle()
  expect(fail).toHaveBeenCalledOnce()
  expect(host.children).toHaveLength(0)
})

it('runs enter on the updated element when a leaving key returns with a new value and index', async () => {
  const items = signal([
    { id: 1, label: 'one' },
    { id: 2, label: 'two' },
  ])
  const pending = deferred()
  const enter = vi.fn((_text: string | null) => {})
  const leave = vi.fn((_node: Element, _signal: AbortSignal) => pending.promise)
  const { host } = render(() => (
    <TransitionGroup
      each={items.value}
      by={(item) => item.id}
      leave={leave}
      enter={(node) => enter(node.textContent)}
    >
      {(item, index) => (
        <div>
          {index()}:{item().label}
        </div>
      )}
    </TransitionGroup>
  ))
  const old = host.querySelectorAll('div')[1]
  items.value = [items.value[0]]
  await nextTick()
  items.value = [{ id: 2, label: 'fresh' }, items.value[0]]
  await nextTick()
  expect(leave.mock.calls[0][1].aborted).toBe(true)
  expect(host.querySelector('div')).toBe(old)
  expect(enter).toHaveBeenCalledOnce()
  expect(enter).toHaveBeenCalledWith('0:fresh')
  pending.resolve()
  await settle()
  expect(host.querySelector('div')).toBe(old)
})

it('cancels a queued reversal if the group unmounts during the same turn', async () => {
  const items = signal([1])
  const job = deferred()
  const enter = vi.fn()
  const { stop } = render(() => (
    <TransitionGroup each={items.value} by={(item) => item} leave={() => job.promise} enter={enter}>
      {(item) => <div>{item()}</div>}
    </TransitionGroup>
  ))
  items.value = []
  await nextTick()
  items.value = [1]
  flushSync()
  stop()
  job.resolve()
  await settle()
  expect(enter).not.toHaveBeenCalled()
})
