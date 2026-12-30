import { expect, it } from 'vitest'
import { compile } from '@bingox/compiler'
import { derived, mount, nextTick, signal } from 'bingox'

it('keeps aliased and defaulted parameters live across updates and callback replacements', async () => {
  type Props = {
    title?: string | null
    onSelect?: (value: string | null) => void
  }
  const calls: unknown[] = []
  function record(this: void, title: string | null) {
    calls.push(this, title)
  }
  const title = signal<string | null | undefined>(undefined)
  const handler = signal<Props['onSelect']>(record)
  const Item = ({ title: label = 'Guest', onSelect }: Props) => (
    <button onClick={() => onSelect?.(label)}>{String(label)}</button>
  )
  const host = document.createElement('div')
  const dispose = mount(() => <Item title={title.value} onSelect={handler.value} />, host)
  try {
    const button = host.querySelector('button')!
    expect(button.textContent).toBe('Guest')
    button.click()
    title.value = null
    await nextTick()
    expect(button.textContent).toBe('null')
    handler.value = (value) => calls.push('new', value)
    button.click()
    title.value = ''
    await nextTick()
    expect(button.textContent).toBe('')
    title.value = undefined
    await nextTick()
    expect(host.firstChild).toBe(button)
    expect(button.textContent).toBe('Guest')
    expect(calls).toEqual([undefined, 'Guest', 'new', null])
  } finally {
    dispose()
  }
})

it('keeps TypeScript callback assertions from rebinding the receiver', () => {
  const { code } = compile(
    'function Send({save}:Props) { return <button onClick={() => save!()}/> }',
  )
  expect(code).toContain('(0, _props.save)')
})

it('tracks local destructuring in shorthand objects, closures and explicit calculations', async () => {
  const name = signal('A')
  function Label(props: { text: string }) {
    const read = (props: string) => ({ title, props })
    const { text: title } = props
    const suffix = (title: string) => title.toLowerCase()
    const label = derived(() => read('!').title + suffix('X'))
    return <span>{label}</span>
  }
  const host = document.createElement('main')
  const dispose = mount(() => <Label text={name.value} />, host)
  try {
    expect(host.textContent).toBe('Ax')
    name.value = 'B'
    await nextTick()
    expect(host.textContent).toBe('Bx')
  } finally {
    dispose()
  }
})

it('infers calculations from destructured props and forwards live values through nested components', async () => {
  const amount = signal<number | undefined>(undefined)
  function Receipt({ total }: { total: number }) {
    return <output>{total}</output>
  }
  function Line(props: { count?: number }) {
    'use bingox'
    const { count = 1 } = props
    const total = count * 5
    return <Receipt total={total} />
  }
  const host = document.createElement('div')
  const dispose = mount(() => <Line count={amount.value} />, host)
  try {
    expect(host.textContent).toBe('5')
    amount.value = 3
    await nextTick()
    expect(host.textContent).toBe('15')
  } finally {
    dispose()
  }
})

it('reads a dynamic getter once per use, preserving calls and update isolation', async () => {
  const source = signal<number | undefined>(undefined)
  let reads = 0
  const input = {
    get value() {
      reads++
      return source.value
    },
  }
  function Counter({ value = 0 }: { value?: number }) {
    return <span>{value}</span>
  }
  const host = document.createElement('div')
  const dispose = mount(() => <Counter value={input.value} />, host)
  expect(reads).toBe(1)
  source.value = 1
  await nextTick()
  expect(reads).toBe(2)
  expect(host.textContent).toBe('1')
  dispose()
  source.value = 2
  await nextTick()
  expect(reads).toBe(2)
})

it('keeps callbacks, complex patterns and effectful defaults as ordinary JavaScript', () => {
  for (const pattern of [
    '{title = start()}',
    '{title, ...rest} = start()',
    '{[key]:title}',
    '{data:{title}}',
  ]) {
    const code = compile('function Card(' + pattern + ') { return <b>{title}</b> }').code
    expect(code).toContain('() => title')
  }
  const code = compile('const read = ({title}) => <b>{title}</b>').code
  expect(code).toContain('() => title')
})

it('does not project a destructured value as a stable argument', () => {
  const source = `
    function View(props) { const x = props.value; return <i>{x}</i> }
    function Outer({name}) { return <View value={name}/> }
  `
  const { code } = compile(source)
  expect(code).toContain('get "value"()')
  expect(code).toContain('return _props.name')
})

it('keeps prop reads in client, server, hydration and hot transforms', () => {
  for (const mode of [{}, { server: true }, { hydrate: true }, { hot: true }, { debug: true }]) {
    const code = compile('export default ({label:n}) => <div>{n}</div>', mode).code
    expect(code).toContain('_props.label')
    expect(code).not.toContain('() => n')
  }
})

it('diagnoses attempts to bind a read-only prop directly', () => {
  for (const tag of ['Field', 'input']) {
    for (const setup of ['({value}) {', '(p) { const {value} = p;']) {
      const source = 'function Editor' + setup + 'return <' + tag + ' bind:value={value}/> }'
      expect(() => compile(source)).toThrow(
        expect.objectContaining({
          diagnostic: expect.objectContaining({ code: 'BINGO_PROP_BINDING' }),
        }),
      )
    }
  }
})

it('keeps setup snapshots through inference, context, emit and all rendering modes on opt-out', () => {
  const source = `
    import { derived } from 'bingox'
    import { createContext, emit } from 'bingox/components'
    const Count = createContext(0)
    function Summary({ count: n = 1 }) {
      'use bingox'
      const amount = n * 2
      Count.provide(n)
      return <button onClick={() => emit('pick', n)}>{amount}</button>
    }
    function Total(props) {
      const { amount } = props
      const total = derived(() => amount * 3)
      return <span>{total} / {props.amount}</span>
    }
  `
  for (const mode of [{}, { server: true }, { hydrate: true }, { hot: true }, { debug: true }]) {
    const code = compile(source, { ...mode, reactiveProps: false }).code
    expect(code).toContain('count: n = 1')
    expect(code).toContain('const amount = n * 2')
    expect(code).toContain('Count.provide(n)')
    expect(code).toContain('() => amount * 3')
    expect(code).toContain('() => props.amount')
  }
  const live = compile(source).code
  expect(live).toContain('Count.__bingoxLive')
  expect(live).toEqual(compile(source, { reactiveProps: true }).code)
})

it('projects a forwarded setup snapshot without capturing live aliases by default', () => {
  const source = `
    function Card(props) { const text = props.title; return <i>{text}</i> }
    function Forward({title}) { return <Card title={title}/> }
  `
  expect(compile(source, { reactiveProps: false }).code).toContain('_bg_component(Card, title)')
  expect(compile(source).code).toContain('get "title"()')
})
