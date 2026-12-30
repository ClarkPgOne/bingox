import { afterEach, expect, it, vi } from 'vitest'
import { mount, signal, nextTick } from 'bingox'
import { createElementRef, onDOMUpdate } from 'bingox/components'
import { renderToString } from 'bingox/server'
import { compile } from '@bingox/compiler'
import { trace, traceList, signal as named } from 'bingox/debug'
import { connectDevtools, type DevtoolsSnapshot } from 'bingox/devtools'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('scopes native listeners, observers and timers to the live ref and explicit dependencies', async () => {
  vi.useFakeTimers()
  const calls: string[] = []
  const el = createElementRef<HTMLInputElement>()
  const visible = signal(true),
    label = signal('a'),
    incidental = signal(0)
  const resized = vi.fn()
  const disconnected = vi.fn()
  const seen = vi.fn()
  let deliver!: () => void
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        deliver = callback
      }
      observe = seen
      disconnect = disconnected
    },
  )
  function App() {
    onDOMUpdate(
      () => [el.current, label.value] as const,
      ([node, name], scope) => {
        if (!node) return
        calls.push(node.value + incidental.value)
        scope.listen(node, 'click', (e) => calls.push(name + e.button), { capture: true })
        scope.timeout(() => calls.push(name + ' timeout'), 10)
        scope.resize(node, resized)
        return () => calls.push('stop ' + name)
      },
    )
    return <main>{visible.value && <input ref={el} value={label.value} />}</main>
  }
  const root = document.createElement('main')
  const stop = mount(App, root)
  const input = el.current!
  expect(calls).toEqual([])
  await nextTick()
  expect(seen).toHaveBeenCalledWith(input)
  input.click()
  incidental.value++
  await nextTick()
  expect(calls).toEqual(['a0', 'a0'])
  label.value = 'b'
  label.value = 'c'
  await nextTick()
  expect(disconnected).toHaveBeenCalledOnce()
  input.click()
  deliver()
  expect(resized).toHaveBeenCalledOnce()
  visible.value = false
  await nextTick()
  expect(el.current).toBeNull()
  expect(disconnected).toHaveBeenCalledTimes(2)
  input.click()
  deliver()
  vi.runAllTimers()
  expect(resized).toHaveBeenCalledOnce()
  expect(calls).toEqual(['a0', 'a0', 'stop a', 'c1', 'c0', 'stop c'])
  visible.value = true
  await nextTick()
  expect(el.current).not.toBe(input)
  vi.runAllTimers()
  stop()
  expect(calls.slice(-3)).toEqual(['c1', 'c timeout', 'stop c'])
  expect(el.current).toBeNull()
})

it('skips DOM observers during a server snapshot and after early disposal', async () => {
  const read = vi.fn(),
    apply = vi.fn()
  function Demo() {
    onDOMUpdate(read, apply)
    return 'demo'
  }
  expect(renderToString(Demo)).toBe('demo')
  mount(Demo, document.createElement('div'))()
  await nextTick()
  expect(read).not.toHaveBeenCalled()
  expect(apply).not.toHaveBeenCalled()
})

it('reports successful keyed map rebuilds only when tracing is enabled', async () => {
  const source =
    'function View(props){return <main>{props.items.map((x,i)=><b key={i}>{x}</b>)}</main>}'
  const debug = compile(source, { filename: '/private/site/Orders.tsx', debug: true }).code
  expect(debug).toContain('List rebuild Orders.tsx:')
  expect(debug).not.toContain('/private/site')
  expect(compile(source).code).not.toContain('traceList')
  const logs: DevtoolsSnapshot[] = []
  let update!: () => void
  const stop = mount(() => {
    const record = connectDevtools('Orders', {
      transport: { publish: (snapshot) => logs.push(snapshot) },
    })
    return trace(() => {
      const page = named(0, 'page')
      update = () => page.value++
      return traceList('List rebuild Orders.tsx:1', () => [String(page.value)])
    }, record)
  }, document.createElement('main'))
  expect(logs.at(-1)?.entries).toHaveLength(0)
  update()
  await nextTick()
  expect(logs.at(-1)?.entries[0]).toMatchObject({
    kind: 'computed',
    name: 'List rebuild Orders.tsx:1',
    inputs: ['page'],
    before: '[hidden]',
    after: '[hidden]',
  })
  stop()
  const count = logs.length
  update()
  await nextTick()
  expect(logs).toHaveLength(count)
})
