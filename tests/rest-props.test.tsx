import { expect, it } from 'vitest'
import { compile } from '@bingox/compiler'
import { mount, nextTick, signal } from 'bingox'
import { createContext, emit } from 'bingox/components'

it('keeps named fields, quoted aliases, rest and automatic calculations live', async () => {
  type Props = { variant?: string; 'aria-label': string; title: string }
  const variant = signal<string | undefined>(undefined)
  const title = signal('A')
  const label = signal('first')
  const seen: string[][] = []
  function Button({ variant: type = 'plain', 'aria-label': name, ...attrs }: Props) {
    'use bingox'
    seen.push(Object.keys(attrs))
    const caption = type + ':' + attrs.title
    const local = (attrs: { title: string }) => attrs.title
    return (
      <button title={name}>
        {caption}/{local({ title: 'local' })}
      </button>
    )
  }
  const host = document.createElement('main')
  const stop = mount(
    () => <Button variant={variant.value} aria-label={label.value} title={title.value} />,
    host,
  )
  try {
    const button = host.querySelector('button')!
    expect(button.textContent).toBe('plain:A/local')
    expect(button.title).toBe('first')
    title.value = 'B'
    label.value = 'second'
    variant.value = 'quiet'
    await nextTick()
    expect(host.firstChild).toBe(button)
    expect(button.title).toBe('second')
    expect(button.textContent).toBe('quiet:B/local')
    variant.value = undefined
    await nextTick()
    expect(button.textContent).toBe('plain:B/local')
    expect(seen).toEqual([['title']])
  } finally {
    stop()
  }
})

it('preserves receivers, symbols and shadowed globals without eagerly reading any getters', () => {
  const { code } = compile(`
    const Object = null, Reflect = null
    const First = ({label, ...attrs}) => attrs
    function Second(props) {
      const { label, ...attrs } = props
      return attrs
    }
  `)
  const views = new Function(code + '\nreturn [First, Second]')()
  const token = Symbol()
  for (const view of views) {
    let reads = 0
    const source = Object.create({ inherited: 1 })
    Object.defineProperties(source, {
      label: {
        enumerable: true,
        get() {
          throw new Error('Excluded getter')
        },
      },
      title: {
        enumerable: true,
        get() {
          reads++
          expect(this).toBe(source)
          return reads
        },
      },
      hidden: { value: 'private' },
      [token]: { enumerable: true, value: 5 },
    })
    const attrs = view(source)
    expect(Reflect.ownKeys(attrs)).toEqual(['title', token])
    expect(reads).toBe(0)
    expect(attrs[token]).toBe(5)
    expect(attrs.title).toBe(1)
    expect(attrs.title).toBe(2)
  }
})

it('uses local rest views as live context providers and retains emit ownership', async () => {
  const Label = createContext('empty')
  const title = signal('before')
  const picks: string[] = []
  function Leaf() {
    const label = Label.use()
    return <span>{label}</span>
  }
  function Provider(props: { name: string; title: string }) {
    const { name, ...attrs } = props
    Label.provide(attrs.title)
    return (
      <button title={name}>
        <Leaf />
      </button>
    )
  }
  function Child({ name, ...attrs }: { name: string; title: string; onPick: (s: string) => void }) {
    return <button onClick={() => emit('pick', name + attrs.title)}>pick</button>
  }
  const host = document.createElement('main')
  const stop = mount(
    () => (
      <div>
        <Provider name="source" title={title.value} />
        <Child name="picked " title={title.value} onPick={(s) => picks.push(s)} />
      </div>
    ),
    host,
  )
  try {
    expect(host.querySelector('span')!.textContent).toBe('before')
    title.value = 'after'
    await nextTick()
    expect(host.querySelector('span')!.textContent).toBe('after')
    host.querySelectorAll('button')[1].click()
    expect(picks).toEqual(['picked after'])
  } finally {
    stop()
  }
})

it.each(['Field', 'input'])(
  'protects rest props and const aliases from direct writes on %s',
  (tag) => {
    for (const setup of ['({...attrs}) {', '(p) { const { name, ...attrs } = p;']) {
      for (const target of ['attrs.value', '(attrs as Props).value', 'copy.value']) {
        const source = `function Editor${setup} const alias = attrs!; const copy = alias; return <${tag} bind:value={${target}}/> }`
        for (const mode of [{}, { server: true }, { hydrate: true }]) {
          expect(() => compile(source, mode)).toThrow(
            expect.objectContaining({
              diagnostic: expect.objectContaining({
                code: tag === 'input' ? 'BINGO_PROP_BINDING' : 'BINGO_COMPONENT_BINDING',
              }),
            }),
          )
        }
      }
      expect(() =>
        compile(`function Editor${setup}
      const local = attrs => <${tag} bind:value={attrs.value}/>
      return <${tag} bind:value={attrs.model.value}/>
    }`),
      ).not.toThrow()
    }
  },
)

it('keeps ordinary rest snapshots on opt-out and emits no helper for simple patterns', () => {
  const plain = 'function Read({label}) { return label }'
  expect(compile(plain).code).not.toContain('bg_rest')
  const source = 'function Read({label, ...attrs}) { return () => [label, attrs.value] }'
  for (const reactiveProps of [true, false]) {
    const { code } = compile(source, { reactiveProps })
    const state = { label: 'old', value: 1 }
    const read = new Function('state', code + '\nreturn Read(state)')(state)
    state.label = 'new'
    state.value = 2
    expect(read()).toEqual(reactiveProps ? ['new', 2] : ['old', 1])
  }
})

it('rejects unsafe rest spread origins instead of matching by parameter name', () => {
  for (const source of [
    'function Button({...attrs}) { return list.map(attrs => <i {...attrs}/>) }',
    'function Button({id = makeId(), ...attrs}) { return <i {...attrs}/> }',
    'function Button({[key]: id, ...attrs}) { return <i {...attrs}/> }',
    'function Button({item: {id}, ...attrs}) { return <i {...attrs}/> }',
    'function Button({...attrs}) { attrs = read(); return <i {...attrs}/> }',
    'function Button({...attrs}) { eval("attrs"); return <i {...attrs}/> }',
  ]) {
    for (const reactiveProps of [true, false]) {
      expect(() => compile(source, { reactiveProps })).toThrow(
        expect.objectContaining({
          diagnostic: expect.objectContaining({ code: 'BINGO_SPREAD' }),
        }),
      )
    }
  }
})
