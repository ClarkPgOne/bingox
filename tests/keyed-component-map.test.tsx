import { expect, it, vi } from 'vitest'
import { compile, type CompilerDiagnostic, type CompileOptions } from '@bingox/compiler'
import bingo from '@bingox/vite-plugin'
import * as BX from 'bingox'
import { For as BarrelRows } from './fixtures/list-owner'
import { For, mount, nextTick, onCleanup, signal, type Child } from 'bingox'
import * as components from 'bingox/components'
import * as server from 'bingox/server'
import * as client from 'bingox/hydrate'
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript'

it('reuses keyed components in ordinary JSX and refreshes live props, events and positions', async () => {
  const host = document.body.appendChild(document.createElement('main'))
  const setup = vi.fn()
  const stopped = vi.fn()
  const pick = vi.fn()
  type Product = { id: number; title: string }
  function ProductCard({
    item,
    position,
    onPick,
  }: {
    item: Product
    position: number
    onPick: () => void
  }) {
    setup(item.id)
    onCleanup(() => stopped(item.id))
    let draft = ''
    return (
      <article>
        <input bind:value={draft} />
        <button onClick={onPick}>
          {position}/{item.title}/{draft}
        </button>
      </article>
    )
  }
  function Cart() {
    let items = [
      { id: 1, title: 'A' },
      { id: 2, title: 'B' },
      { id: 3, title: 'C' },
    ]
    return (
      <section>
        <button id="remove" onClick={() => (items = items.slice(0, -1))} />
        <button id="replace" onClick={() => (items = [{ id: 2, title: 'New' }, items[0]])} />
        <button id="change" onClick={() => (items = [{ id: 9, title: 'Other' }])} />
        {items.map((item, index) => (
          <ProductCard
            key={item.id}
            item={item}
            position={index}
            onPick={() => pick({ item, index })}
          />
        ))}
      </section>
    )
  }
  const stop = mount(Cart, host)
  try {
    const [first, second, third] = host.querySelectorAll('article')
    const input = second.querySelector('input')!
    input.focus()
    input.value = 'draft'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.setSelectionRange(1, 4, 'backward')
    host.querySelector<HTMLButtonElement>('#remove')!.click()
    await nextTick()
    expect([...host.querySelectorAll('article')]).toEqual([first, second])
    expect(stopped.mock.calls).toEqual([[3]])
    expect(second.textContent).toBe('1/B/draft')
    expect(document.activeElement).toBe(input)
    host.querySelector<HTMLButtonElement>('#replace')!.click()
    await nextTick()
    expect(host.querySelector('article')).toBe(second)
    expect(second.textContent).toBe('0/New/draft')
    expect(first.textContent).toBe('1/A/')
    expect(setup).toHaveBeenCalledTimes(3)
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([
      1,
      4,
      'backward',
    ])
    second.querySelector('button')!.click()
    third.querySelector('button')!.click()
    expect(pick.mock.calls).toEqual([[{ item: { id: 2, title: 'New' }, index: 0 }]])
    host.querySelector<HTMLButtonElement>('#change')!.click()
    await nextTick()
    expect(host.querySelector('input')).not.toBe(input)
    expect(host.querySelector('input')!.value).toBe('')
    expect(setup).toHaveBeenCalledTimes(4)
    expect(stopped).toHaveBeenCalledTimes(3)
  } finally {
    stop()
    host.remove()
  }
  expect(stopped).toHaveBeenCalledTimes(4)
})

it('keeps component keys visible and binds edits to the current object in automatic mode', async () => {
  function Editor(props: { key: string; value: string; onUpdateValue: (value: string) => void }) {
    return (
      <button onClick={() => props.onUpdateValue('edited')}>
        {props.key}/{props.value}
      </button>
    )
  }
  const original = { meta: { id: 'a' }, title: 'A' }
  function Page() {
    'use bingox'
    let items = [original, { meta: { id: 'b' }, title: 'B' }]
    return (
      <main>
        <button id="reverse" onClick={() => items.reverse()} />
        <button id="refresh" onClick={() => (items = [{ meta: { id: 'a' }, title: 'New' }])} />
        <section>
          {items.map((item) => (
            <Editor key={item.meta.id} bind:value={item.title} />
          ))}
        </section>
      </main>
    )
  }
  const host = document.createElement('main')
  const stop = mount(Page, host)
  try {
    const first = host.querySelector<HTMLButtonElement>('section button')!
    host.querySelector<HTMLButtonElement>('#reverse')!.click()
    await nextTick()
    expect(host.querySelectorAll('section button')[1]).toBe(first)
    host.querySelector<HTMLButtonElement>('#refresh')!.click()
    await nextTick()
    expect(host.querySelector('section button')).toBe(first)
    expect(first.textContent).toBe('a/New')
    first.click()
    await nextTick()
    expect(first.textContent).toBe('a/edited')
    expect(original.title).toBe('A')
  } finally {
    stop()
  }
})

it('distinguishes primitive keys, rejects duplicates and preserves shadowed callback names', async () => {
  const rows = signal<Array<string | number>>(['1', 1])
  const pick = vi.fn()
  const Row = (props: { onPick: () => void }) => <button onClick={props.onPick} />
  const host = document.createElement('main')
  const stop = mount(
    () => (
      <section>
        {rows.value.map((item, index) => (
          <Row
            key={item}
            onPick={() =>
              pick(
                item,
                index,
                [9].map((index) => index + 1),
              )
            }
          />
        ))}
      </section>
    ),
    host,
  )
  try {
    const [stringRow, numberRow] = host.querySelectorAll('button')
    rows.value = ['1', '1']
    await expect(nextTick()).rejects.toThrow(/duplicate key/)
    expect(host.querySelector('button')).toBe(stringRow)
    rows.value = [1, '1']
    await nextTick()
    expect(host.querySelector('button')).toBe(numberRow)
    stringRow.click()
    expect(pick).toHaveBeenCalledWith('1', 1, [10])
  } finally {
    stop()
  }
})

it('claims server component rows by key and keeps the edited control on subsequent moves', async () => {
  const source = `
    function Row(props) { return <label>{props.item.title}<input /></label> }
    function App(items) {
      return <section>{items.value.map(item => <Row key={item.id} item={item}/>)}</section>
    }
  `
  const items = signal([
    { id: 'a', title: 'First' },
    { id: 'b', title: 'Second' },
  ])
  function app(options: CompileOptions): () => Child {
    const { code } = compile(source, options)
    const js = transpileModule(code, {
      compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
    }).outputText
    const modules = {
      'bingox/hydrate': client,
      'bingox/server': server,
      'bingox/components': components,
    }
    return new Function('exports', 'require', 'items', js + '\nreturn () => App(items)')(
      {},
      (name: keyof typeof modules) => modules[name],
      items,
    )
  }
  const host = document.body.appendChild(document.createElement('main'))
  host.innerHTML = server.renderToString(app({ server: true }), { keyed: true })
  const [first, second] = host.querySelectorAll('input')
  second.focus()
  second.value = 'unsaved'
  second.setSelectionRange(1, 4)
  items.value = [items.value[1], items.value[0]]
  const stop = client.hydrate(app({ hydrate: true }), host, { keyed: true })
  try {
    expect(host.querySelector('input')).toBe(second)
    expect(document.activeElement).toBe(second)
    items.value = [items.value[1], { id: 'b', title: 'Updated' }]
    await nextTick()
    expect(host.querySelector('input')).toBe(first)
    expect(host.querySelectorAll('input')[1]).toBe(second)
    expect(host.textContent).toBe('FirstUpdated')
    expect(document.activeElement).toBe(second)
    expect(second.value).toBe('unsaved')
    expect([second.selectionStart, second.selectionEnd]).toEqual([1, 4])
  } finally {
    stop()
    host.remove()
  }
})

const view = `import Row from './row'
function Page(props) {
  return <ul>{props.items.map((item, index) => <Row key={item.id} item={item} position={index} />)}</ul>
}`

it('uses the target runtime and preserves existing guards for unsupported map shapes', () => {
  const onWarning = vi.fn<(diagnostic: CompilerDiagnostic) => void>()
  for (const options of [
    {},
    { automatic: true },
    { hot: true },
    { hydrate: true },
    { server: true },
    { runtime: 'custom' },
  ]) {
    const { code } = compile(view, { ...options, onWarning })
    expect(code).toContain('listBlock as')
    expect(code).not.toContain('BingoFor')
    if (options.runtime) expect(code).not.toContain('bingox')
  }
  for (const setup of [
    'const items = props.items',
    'const items = props.items.filter(Boolean)',
    'const items = reactive([{id:1}])',
    'const items = derived(() => props.items)',
  ]) {
    const source =
      "import {reactive} from '@bingox/store'; import {derived} from 'bingox';" +
      view.replace('props.items.map', 'items.map').replace('return <ul>', setup + '; return <ul>')
    expect(compile(source, { onWarning }).code, setup).toContain('listBlock as')
  }
  expect(onWarning).not.toHaveBeenCalled()
  for (const source of [
    view.replace('key={item.id}', 'key={index}'),
    view.replace('key={item.id}', 'key={select(item)}'),
    view.replace('key={item.id}', 'key={item.id} key={item.other}'),
    view.replace('item={item}', 'item={item++}'),
    view.replace('position={index}', 'position={index++}'),
    view.replace('props.items.map', 'props.items?.map'),
    view.replace('props.items.map', 'load().map'),
    view.replace('props.items.map', '[,item].map'),
    view
      .replace('props.items.map', 'items.map')
      .replace('return <ul>', 'const items = {map: custom}; return <ul>'),
    view
      .replace('props.items.map', 'items.map')
      .replace('return <ul>', 'const items = []; items.map = custom; return <ul>'),
    view.replace('props.items.map', 'unknown.items.map'),
    view
      .replace('props.items.map', 'items.map')
      .replace('return <ul>', 'const items = alias, alias = items; return <ul>'),
    view
      .replace('props.items.map', 'items.map')
      .replace('return <ul>', 'const items = load(); return <ul>'),
    view.replace('<Row', '<item.Row'),
    view.replace("import Row from './row'", 'let Row = SomeView'),
    view.replace('=> <Row', '=> {return <Row').replace('/>)', '/>})'),
    view.replace('<ul>', '<svg>').replace('</ul>', '</svg>'),
  ]) {
    onWarning.mockClear()
    const { code } = compile(source, { filename: 'src/Page.tsx', onWarning })
    expect(code, source).not.toContain('listBlock as')
    expect(onWarning, source).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        code: 'BINGO_KEYED_MAP',
        filename: 'src/Page.tsx',
        line: 3,
        column: expect.any(Number),
        hint: expect.stringContaining('<For>'),
      }),
    )
  }
})

it('warns in the Vite client dev transform only and leaves ordinary HTML keys intact', () => {
  const plugin = bingo()
  const configure = plugin.configResolved as (config: object) => void
  const transform = plugin.transform as (
    source: string,
    id: string,
    context?: { ssr: boolean },
  ) => { code: string }
  const warn = vi.fn()
  const run = (source: string, suffix = '', ssr = false) =>
    transform.call({ warn }, source, '/src/Page.tsx' + suffix, { ssr }).code
  const invalid = view.replace('key={item.id}', 'key={index}')
  configure({ command: 'serve', mode: 'development', root: '/', server: {} })
  run(view)
  run(invalid, '', true)
  run(invalid, '?compiled')
  run(view.replace('key={item.id}', ''))
  expect(warn).not.toHaveBeenCalled()
  expect(run(invalid)).toContain('.map(')
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    { message: expect.stringMatching(/BINGO_KEYED_MAP[\s\S]*independent of the index/) },
    { line: 3, column: expect.any(Number) },
  )
  const html = run(view.replace('<Row', '<li'))
  expect(html).toContain('"key"')
  expect(html).not.toContain('listBlock as')
  expect(warn).toHaveBeenCalledTimes(2)
  configure({ command: 'build', mode: 'production', root: '/', server: {} })
  run(invalid)
  expect(warn).toHaveBeenCalledTimes(2)
})

it('disposes removed rows before they can index a shortened source after resubscribing', async () => {
  function Name(p: { name: string; key: number }) {
    return <span>{p.name}</span>
  }
  const items = signal([{ id: 1, name: 'Joe' }])
  const limit = signal(5)
  const host = document.createElement('main')
  const stop = mount(
    () => (
      <section>
        {items.value.slice(0, limit.value).map((x, i) => (
          <Name key={x.id} name={items.value[i].name} />
        ))}
      </section>
    ),
    host,
  )
  try {
    const child = host.querySelector('span')
    limit.value = 10
    await nextTick()
    expect(host.querySelector('span')).toBe(child)
    items.value = []
    await nextTick()
    expect(host.textContent).toBe('')
  } finally {
    stop()
  }
})

it('checks every key before updating stable rows and recovers from a duplicate without replacing editors', async () => {
  type Item = { id: number | string; label: string }
  const count = 256
  const labels = Array.from({ length: count }, (_, i) => ({ id: i - 128, label: String(i) }))
  const items = signal<Item[]>(labels)
  const host = document.createElement('main')
  let setups = 0
  let stops = 0
  function Row(p: { item: Item; key: Item['id']; index: number }) {
    setups++
    onCleanup(() => stops++)
    return (
      <label>
        <input />
        {p.index}/{p.item.label}
      </label>
    )
  }
  const stop = mount(
    () => (
      <section>
        {items.value.map((item, i) => (
          <Row key={item.id} index={i} item={item} />
        ))}
      </section>
    ),
    host,
  )
  try {
    const middle = host.querySelectorAll('input')[128]
    middle.value = 'unsaved'
    const update = items.value.slice()
    update[128] = { id: 0, label: 'replaced' }
    items.value = update
    await nextTick()
    expect(middle.parentElement!.textContent).toBe('128/replaced')
    const invalid = update.slice()
    invalid[128] = { id: 0, label: 'tentative' }
    invalid[count - 1] = invalid[0]
    items.value = invalid
    await expect(nextTick()).rejects.toThrow(/duplicate key/)
    expect(middle.parentElement!.textContent).toBe('128/replaced')
    const rotated = [...update.slice(1), update[0]]
    items.value = rotated
    await nextTick()
    expect(host.querySelectorAll('input')[127]).toBe(middle)
    expect(middle.parentElement!.textContent).toBe('127/replaced')
    items.value = rotated.map((row, i) => (i === 127 ? { ...row, label: 'live' } : row))
    await nextTick()
    expect(middle.parentElement!.textContent).toBe('127/live')
    expect(middle.value).toBe('unsaved')
    expect([setups, stops]).toEqual([count, 0])
  } finally {
    stop()
  }
  expect(stops).toBe(count)
})

it('uses the same item for key validation and publication when reordering accessor-backed rows', async () => {
  const ids = signal([1, 2, 3])
  const host = document.createElement('main')
  function Row(p: { key: number; id: number; index: number }) {
    return (
      <li>
        {p.id}/{p.index}
      </li>
    )
  }
  const stop = mount(
    () => (
      <ul>
        {ids.value.map((id, i) => (
          <Row key={id} id={id} index={i} />
        ))}
      </ul>
    ),
    host,
  )
  try {
    const nodes = Array.from(host.querySelectorAll('li'))
    const incoming = [3, 2, 1]
    let reads = 0
    Object.defineProperty(incoming, 2, {
      get() {
        if (++reads > 1) throw new Error('inconsistent second read')
        return 1
      },
    })
    ids.value = incoming
    await nextTick()
    expect(reads).toBe(1)
    expect(host.textContent).toBe('3/02/11/2')
    expect(host.querySelector('li')).toBe(nodes[2])
    ids.value = [3, 2, 1]
    await nextTick()
    expect(host.lastElementChild!.lastElementChild).toBe(nodes[0])
  } finally {
    stop()
  }
})

it.each(['explicit', 'mapped', 'namespace', 'alias', 'barrel', 'rest', 'direct-rest'] as const)(
  'reconciles the %s parent before branches and nested keyed rows read their positions',
  async (kind) => {
    const rows = signal([
      { id: 1, active: true, children: [{ id: 'A' }] },
      { id: 2, active: false, children: [{ id: 'B' }] },
    ])
    const opened: number[] = []
    const closed: string[] = []
    function Editor(p: { id: number }) {
      opened.push(p.id)
      return <input />
    }
    function Badge(p: { key: string }) {
      const id = p.key
      onCleanup(() => closed.push(id))
      return <span>{id}</span>
    }
    function Row(p: { id: number; index: number; key?: number }) {
      return (
        <li>
          {rows.value[p.index].active && <Editor id={p.id} />}
          {rows.value[p.index].children.map((child) => (
            <Badge key={child.id} />
          ))}
        </li>
      )
    }
    function Wrapper({ children, ...rest }: BX.ForProps<(typeof rows.value)[number]>) {
      if (kind === 'direct-rest')
        return (
          <ul>
            <For {...rest}>{(row, i) => children(row, i)}</For>
          </ul>
        )
      return <BarrelRows {...rest}>{children}</BarrelRows>
    }
    function List() {
      if (kind === 'mapped')
        return (
          <ul>
            {rows.value.map((row, i) => (
              <Row key={row.id} id={row.id} index={i} />
            ))}
          </ul>
        )
      if (kind === 'alias') {
        const Rows = For
        return (
          <Rows each={rows.value} by={(row) => row.id}>
            {(row, i) => <Row id={row().id} index={i()} />}
          </Rows>
        )
      }
      if (kind === 'rest' || kind === 'direct-rest')
        return (
          <Wrapper each={rows.value} by={(row) => row.id}>
            {(row, i) => <Row id={row().id} index={i()} />}
          </Wrapper>
        )
      if (kind === 'barrel')
        return (
          <BarrelRows each={rows.value} by={(row) => row.id}>
            {(row, i) => <Row id={row().id} index={i()} />}
          </BarrelRows>
        )
      if (kind === 'namespace')
        return (
          <BX.For each={rows.value} by={(row) => row.id}>
            {(row, i) => <Row id={row().id} index={i()} />}
          </BX.For>
        )
      return (
        <ul>
          <For each={rows.value} by={(row) => row.id}>
            {(row, i) => <Row id={row().id} index={i()} />}
          </For>
        </ul>
      )
    }
    const host = document.createElement('main')
    const stop = mount(List, host)
    try {
      const input = host.querySelector('input')!
      input.value = 'draft'
      expect(host.textContent).toBe('AB')
      rows.value = [rows.value[1], rows.value[0]]
      await nextTick()
      expect(host.textContent).toBe('BA')
      expect(opened).toEqual([1])
      expect(closed).toEqual([])
      expect(host.querySelector('input')).toBe(input)
      expect(input.value).toBe('draft')
      rows.value = []
      await nextTick()
      expect(host.textContent).toBe('')
      expect(closed.sort()).toEqual(['A', 'B'])
    } finally {
      stop()
    }
  },
)

it('keeps selector priority specific to client list owners', () => {
  const view =
    'import {For as Rows} from "bingox"; function List(items){ return <Rows each={items} by={r=>r.id}>{(r,i)=><Editor index={i()}/>}</Rows> }'
  expect(compile(view).code).toContain('selectSource as')
  expect(compile(view, { hydrate: true }).code).toContain('selectSource as')
  expect(compile(view, { server: true }).code).not.toContain('selectSource as')
  const indirect = view.replace('"bingox"', '"other"')
  expect(compile(indirect, { server: true }).code).not.toContain('selectSource as')
  expect(compile(indirect, { hydrate: true }).code).toContain('selectSource as')
  expect(compile(indirect, { runtime: 'custom' }).code).not.toContain('selectSource as')
  // Another package may re-export the real For. Check the actual call rather
  // than the presence of the guarded import in the generated module.
  const selectSource = vi.fn()
  const modules = {
    bingox: BX,
    'bingox/components': { selectSource },
    other: { For: (props: { each: unknown }) => props.each },
  }
  const js = transpileModule(compile(indirect).code, {
    compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
  }).outputText
  const list = new Function('exports', 'require', js + '\nreturn List')(
    {},
    (name: keyof typeof modules) => modules[name],
  )
  const items = [{ id: 1 }]
  expect(list(items)).toBe(items)
  expect(selectSource).not.toHaveBeenCalled()
  const projected = compile(
    'import {For} from "bingox"; function List(p){return <ul><For each={p.items} by={r=>r.id}>{r=><li>{r().id}</li>}</For></ul>}',
  ).code
  expect(projected).toContain('listBlock as')
  expect(projected).not.toContain('selectSource as')
})
