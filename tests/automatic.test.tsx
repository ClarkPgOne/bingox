import { describe, expect, it, vi } from 'vitest'
import { compile } from '@bingox/compiler'
import {
  signal as makeSignal,
  computed as makeComputed,
  derived,
  effect,
  mount,
  nextTick,
  untrack,
} from 'bingox'
import { deepSignal, reactive } from '@bingox/store'
import bingo from '@bingox/vite-plugin'

describe('automatic state', () => {
  it('batches nested writes and follows a replacement array through two calculations', async () => {
    const seen: number[] = []
    const setup = vi.fn()
    const immediate = vi.fn()
    type Item = { price: number; quantity: number }
    function Shop() {
      'use bingox'
      setup()
      let products: Item[] = [] as Item[]
      let discount = 1
      const subtotal = products.reduce((sum, item) => sum + item.price * item.quantity, 0)
      const price = subtotal * discount
      const label = `Total ${price}`
      effect(() => {
        seen.push(price)
      })
      return (
        <main>
          <button
            onClick={() => {
              products.push({ price: 4, quantity: 2 }, { price: 10, quantity: 1 })
              discount = 0.5
              immediate(price)
            }}
          >
            Add
          </button>
          <button
            onClick={() => {
              products[1].quantity++
              products.splice(0, 1)
            }}
          >
            Edit
          </button>
          <button
            onClick={() => {
              products = [{ price: 7, quantity: 2 }]
            }}
          >
            Replace
          </button>
          <button onClick={() => products[0].quantity++}>More</button>
          <p>{label}</p>
        </main>
      )
    }
    const host = document.createElement('div')
    const dispose = mount(Shop, host)
    const buttons = host.querySelectorAll('button')
    const p = host.querySelector('p')!
    const totals = [0, 9, 10, 7, 10.5]
    for (const [i, button] of buttons.entries()) {
      expect(p.textContent).toBe('Total ' + totals[i])
      button.click()
      if (i === 0) expect(immediate).toHaveBeenCalledWith(9)
      await nextTick()
    }
    expect(p.textContent).toBe('Total 10.5')
    expect(setup).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(totals)
    dispose()
    buttons[3].click()
    await nextTick()
    expect(seen).toEqual(totals)
  })

  it('changes branches, preserves aliases and respects shadowed parameter bindings', async () => {
    const seen: number[] = []
    function Page() {
      'use bingox'
      let first = { user: { n: 1 } } satisfies { user: { n: number } }
      const other = { user: { n: 5 } }
      let useFirst = true
      const snapshot = first
      const selected = useFirst ? first.user.n : other.user.n
      const double = derived(() => selected * 2)
      const extra = double + 1
      const original = untrack(() => selected)
      const shadow = (selected: number) => selected + 1
      effect(() => {
        seen.push(extra)
      })
      return (
        <main>
          <button
            onClick={() => {
              first = { user: { n: 2 } }
            }}
          >
            Replace
          </button>
          <button onClick={() => first.user.n++}>Increment</button>
          <button
            onClick={() => {
              useFirst = false
            }}
          >
            Switch
          </button>
          <button onClick={() => other.user.n++}>Other</button>
          <p>
            {snapshot.user.n} {original} {extra} {shadow(4)}
          </p>
        </main>
      )
    }
    const host = document.createElement('div')
    const dispose = mount(Page, host)
    const buttons = host.querySelectorAll('button')
    for (const index of [0, 1, 2, 1, 3]) {
      buttons[index].click()
      await nextTick()
    }
    expect(seen).toEqual([3, 5, 7, 11, 13])
    expect(host.querySelector('p')!.textContent).toBe('1 1 13 5')
    dispose()
  })

  it('retains ordinary snapshots and leaves impure calls in setup', async () => {
    const run = vi.fn((n: number) => n * 2)
    function Counter() {
      'use bingox'
      let count = 1
      const snapshot = count
      const result = run(count)
      const label = count + 1
      return (
        <button onClick={() => count++}>
          {snapshot} {result} {label}
        </button>
      )
    }
    const host = document.createElement('div')
    const dispose = mount(Counter, host)
    host.querySelector('button')!.click()
    await nextTick()
    expect(host.textContent).toBe('1 2 3')
    expect(run).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('preserves canonical proxy identity and handles non-object replacements', async () => {
    const source = { n: 1 }
    const ref = deepSignal<typeof source | null>(source)
    const seen: (number | undefined)[] = []
    const stop = effect(() => {
      seen.push(ref.value?.n)
    })
    expect(ref.value).toBe(reactive(source))
    ref.value = reactive(source)
    await nextTick()
    expect(seen).toEqual([1])
    ref.value = null
    await nextTick()
    ref.value = { n: 2 }
    await nextTick()
    reactive(source).n = 3
    await nextTick()
    expect(seen).toEqual([1, undefined, 2])
    stop()
  })
})

const sample = 'function App(){let x = [2];const n=x[0]*2;return <div>{n}</div>}'
it.each(['use bingox', 'use bingo'])('recognizes %s at module and function scope', (name) => {
  const other = sample.replace('App()', 'Other()')
  const both = compile(`'use strict';'${name}';${sample}${other}`).code
  expect(both.match(/_bg_deepSignal\(/g)).toHaveLength(2)
  expect(both).toContain('use strict')
  expect(both).not.toContain(name)

  const scoped = compile(sample.replace('App(){', `App(){'${name}';`) + other).code
  expect(scoped.match(/_bg_deepSignal\(/g)).toHaveLength(1)
  expect(scoped).not.toContain(name)
})

it('scopes directives to a component or module and supports custom helper paths', () => {
  const normal = compile(sample).code
  expect(normal).not.toMatch(/@bingox\/store|computed/)
  expect(normal).toContain('x.value[0] * 2')
  const scoped = compile(sample + sample.replace('App(){', "Other(){'use bingox';")).code
  expect(scoped.match(/_bg_deepSignal\(/g)).toHaveLength(1)
  expect(scoped.match(/_bg_computed\(/g)).toHaveLength(1)
  const enabled = compile("'use strict';'use bingox';" + sample, {
    runtime: 'my-ui',
    store: 'my-data',
  }).code
  expect(enabled).toContain('use strict')
  expect(enabled).not.toMatch(/use bingo|\bbingox\b/)
  expect(enabled).toContain('my-ui')
  expect(enabled).toContain('my-data')
  expect(compile(sample, { automatic: true }).code).toContain('deepSignal')
  expect(
    compile('function A(){let n=2; const x=n*2; return <i>{x}</i>}', { automatic: true }).code,
  ).not.toContain('@bingox/store')
})

it('skips calls, mutations, callback blocks, module declarations and forward references', () => {
  const code = compile(`'use bingox'
    const global = {n:0}
    function App(){
      let n = 1
      const rows = [2]
      let custom = {reduce: save}
      const notAnArray = custom.reduce((a,b)=>a+b,0)
      const snap = n
      const value = ++n
      const log = save(n)
      const later = n * rate
      const rate = 2
      const block = rows.reduce((a,b)=>{return a+b},0)
      const call = rows.reduce((a,b)=>a+get(b),0)
      const write = rows.reduce((a,b)=>n+=b,0)
      const other = global.n + n
      const nested = () => { const row = {}; return row }
      return <div>{n}</div>
    }`).code
  expect(code).not.toContain('computed')
  expect(code.match(/_bg_reactive\(/g)).toHaveLength(1)
})

it.each([
  ['n++', 'BINGO_DERIVED_WRITE'],
  ['return <input bind:value={n}/>', 'BINGO_DERIVED_BINDING'],
])('rejects %s on inferred calculations', (statement, code) => {
  expect(() =>
    compile("function App(){'use bingox';let x=1; const n=x*2;" + statement + '}'),
  ).toThrowError(expect.objectContaining({ diagnostic: expect.objectContaining({ code }) }))
})

it('passes the option and located errors through the Vite transform', () => {
  const diagnostics: unknown[] = []
  const plugin = bingo({
    automatic: true,
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  })
  const transform = plugin.transform as (src: string, id: string) => { code: string } | null
  expect(transform(sample, '/App.tsx')?.code).toContain('deepSignal')
  expect(transform(sample, '/App.tsx?raw')).toBeNull()
  const error = vi.fn(() => {
    throw Error('stopped')
  })
  expect(() =>
    transform.call({ error }, 'const A = () => <input\n bind:bad={x}/>', '/App.tsx'),
  ).toThrow('stopped')
  expect(error).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringMatching(/BINGO_BINDING[\s\S]*writable/) }),
    { line: 2, column: 1 },
  )
  expect(diagnostics).toEqual([
    expect.objectContaining({ code: 'BINGO_BINDING', filename: '/App.tsx', line: 2, column: 1 }),
  ])
})

it('tracks filtered, projected and short-circuit reads through edits and replacements', async () => {
  function Inventory() {
    'use bingox'
    let rows = [{ price: 2 }, { price: 5 }]
    let minimum = 3
    const subtotal = rows
      .filter((row) => row.price >= minimum)
      .map((row) => row.price)
      .reduce((sum, price) => sum + price, 0)
    const first = rows.find((row) => row.price >= minimum)?.price ?? 0
    const index = rows.findIndex((row) => row.price >= minimum)
    const any = rows.some((row) => row.price >= minimum)
    const all = rows.every((row) => row.price >= minimum)
    const prices = rows.map((row) => row.price + minimum)
    const summary = `${subtotal}/${first}/${index}/${any}/${all}/${prices[0]}`
    return (
      <section>
        <button onClick={() => (rows[0].price = 4)}>Change</button>
        <button onClick={() => (minimum = 6)}>Threshold</button>
        <button onClick={() => rows.push({ price: 9 })}>Add</button>
        <button onClick={() => (rows = [{ price: 7 }])}>Replace</button>
        <output>{summary}</output>
      </section>
    )
  }
  const host = document.createElement('div')
  const dispose = mount(Inventory, host)
  const output = host.querySelector('output')!
  expect(output.textContent).toBe('5/5/1/true/false/5')
  const expected = [
    '9/4/0/true/true/7',
    '0/0/-1/false/false/10',
    '9/9/2/true/false/10',
    '7/7/0/true/true/13',
  ]
  for (const [i, button] of host.querySelectorAll('button').entries()) {
    button.click()
    await nextTick()
    expect(output.textContent).toBe(expected[i])
  }
  dispose()
})

it('keeps side effects, unknown receivers and shadowed array methods out of calculations', () => {
  const { code } = compile(`function Inventory(){
    'use bingox'
    const rows = [1, 2]
    const other = { map: run }
    const side = rows.filter(x => record(x)).map(x => x + 1)
    const changed = rows.some(x => x++)
    const writes = rows.map(x => rows.push(x))
    const later = rows.map(x => x + tax)
    const tax = 2
    const shadowed = rows.filter(rows => rows.map(x => x))
    const unknown = rows.find(x => x).map(x => x)
    const fake = other.map(x => x)
    const computed = rows['map'](x => x)
    const provided = rows.map(x => x, context)
    const asyncValue = rows.map(async x => x)
    const inBlock = rows.every(x => { return x })
    const sorted = rows.sort((a,b) => a - b)
    return <p>{side}</p>
  }`)
  expect(code).not.toContain('_bg_computed')
})

it('does not defer directly overridden array methods', () => {
  const { code } = compile(`function View(){
    'use bingox'
    const rows = [1]
    rows.map = record
    rows['filter'] = custom
    const projected = rows.map(x => x + 1)
    const filtered = rows.filter(x => x > 0).map(x => x + 1)
    const ready = rows.some(x => x > 0)
    return <i>{ready}</i>
  }`)
  expect(code.match(/_bg_computed\(/g)).toHaveLength(1)
  expect(code).toMatch(/_bg_computed\(\(\) => rows.some/)
})

it('follows named array views, search operations and explicit signal reads', async () => {
  function Inventory() {
    'use bingox'
    let rows = [1, 2, 3, 4]
    const min = makeSignal(1)
    const start = makeComputed(() => min.value - 1)
    const selected = rows.filter((x) => x >= min.value)
    const visible = selected.slice(start.value, 3)
    const labels = visible.map((x) => x * 2).join('/')
    const hit = visible.includes(3)
    const idx = visible.indexOf(3)
    const last = visible.at(-1)
    const reversed = visible.reduceRight((s, x) => s + x, '')
    const threshold = min.value + 1
    const from = start.value
    return (
      <section>
        <button onClick={() => min.value++}>Bump</button>
        <button onClick={() => (rows[2] = 5)}>Edit</button>
        <button onClick={() => (rows = [9, 8, 7])}>Replace</button>
        <output>{`${labels}:${hit}:${idx}:${last}:${reversed}:${threshold}:${from}`}</output>
      </section>
    )
  }
  const host = document.createElement('div')
  const dispose = mount(Inventory, host)
  try {
    const buttons = host.querySelectorAll('button')
    expect(host.querySelector('output')!.textContent).toBe('2/4/6:true:2:3:321:2:0')
    for (const [i, result] of [
      '6/8:true:0:4:43:3:1',
      '10/8:false:-1:4:45:3:1',
      '16/14:false:-1:7:78:3:1',
    ].entries()) {
      buttons[i].click()
      await nextTick()
      expect(host.querySelector('output')!.textContent).toBe(result)
    }
  } finally {
    dispose()
  }
})

it('distinguishes array index writes from custom methods', () => {
  const code = compile(
    "function Page(){'use bingox';const list=[1];const label=list.join(',');return <button onClick={()=>list[0]++}>{label}</button>}",
  ).code
  expect(code).toContain('_bg_computed(() => list.join(')
})

it('limits new array inference to safe receivers and read-only arguments', () => {
  const { code } = compile(`
  import {signal as s} from 'bingox'
  function View(){
    'use bingox'
    const x=s(1)
    const list=[1,2,3]
    const result=list.slice(0,2)
    const last=result.findLast(item=>item>x.value)
    const at=result.findLastIndex(item=>item>0)
    const index=result.lastIndexOf(1)
    const a=list.join(custom())
    const b=list.slice(0,1,extra)
    const c=list.indexOf(...args)
    const d=list.at(0).map(n=>n)
    const e=list.includes(side())
    const f=list.join().slice(1)
    const g=x.peek()
    const h=list.map(x=>x.someThing())
    const notSignal = s
    const opaque=notSignal(2)
    const j=opaque.value+1
    return <p>{index}</p>
  }`)
  expect(code.match(/_bg_computed\(/g)).toHaveLength(4)
  expect(
    compile(
      `function App(){'use bingox';const list=[1];list[key]=custom;const x=list.at(0);return <i>{x}</i>}`,
    ).code,
  ).not.toContain('_bg_computed')
})

it('infers safe object and array destructuring in pure callbacks', () => {
  const { code } = compile(`
    function View(){
      'use bingox'
      const rows = [{ price: 2, meta: { tax: 1 } }]
      const points = [[3]]
      const arrayValue = points.map(([value]) => value * 2)
      const doubled = rows.map(({ price }) => price * 2)
      const taxed = rows.map(({ meta: { tax: rate } }) => rate + 1)
      const first = rows.find(({ price }) => price > 0)
      const blocked = rows.map(({ price = fallback }) => price)
      return <p>{arrayValue[0]}:{doubled[0]}:{taxed[0]}:{first?.price}:{blocked[0]}</p>
    }
  `)
  expect(code.match(/_bg_computed\(/g)).toHaveLength(4)
  expect(code).toContain('const blocked = rows.map')
})
