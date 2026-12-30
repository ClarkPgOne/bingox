import { expect, it } from 'vitest'
import { compile } from '@bingox/compiler'
import bingo from '@bingox/vite-plugin'
import * as core from 'bingox'
import * as components from 'bingox/components'
import * as store from '@bingox/store'

const entry = `
import {mount as start} from 'bingox'
function Child() { let count = 1; return <b>{count}</b> }
function App() {
  let count = 1, name = '', enabled = false
  let values = [], fromCall = read()
  const double = count * 2
  return <main>{name} {enabled} {double}<Child /></main>
}
start(App, '#app')`

it('keeps primitive literals scoped to the root and direct singleton children', () => {
  const hot = compile(entry, { hot: true, automatic: true }).code
  expect(hot).toContain('import.meta.hot.accept()')
  expect(hot).toContain('import.meta.hot.dispose')
  expect(hot.match(/= _bg_restore\(/g)).toHaveLength(4)
  expect(hot).toContain('_bg_deepSignal([])')
  expect(hot).toContain('_bg_computed')
  expect(hot).toContain('_bg_signal(read())')
  expect(compile(entry).code).not.toContain('import.meta.hot')
  expect(
    compile(entry.replace('function App()', 'const App = () =>'), { hot: true }).code,
  ).toContain('import.meta.hot')
})
it('follows direct fragments, local function and arrow components by binding identity', () => {
  const source = entry
    .replace(
      'function App() {',
      `const Panel = () => <><section><Child /></section></>
function App() {
  const Editor = () => {
    let name = ''
    return <input bind:value={name} />
  }`,
    )
    .replace('{double}<Child />', '{double}<Panel/><Editor />')
  const code = compile(source, { hot: true }).code
  expect(code.match(/= _bg_restore\(/g)).toHaveLength(5)
  expect(code).toContain('return _bg_control(')
  expect(code).toContain('selectionDirection')
  expect(code).toContain('setSelectionRange')
  expect(compile(source).code).not.toContain('_bg_control')
  const collision = compile(
    source.replace('function Child()', 'function _bg_component(){} function Child()'),
    { hot: true },
  ).code
  expect(collision.match(/= _bg_restore\(/g)).toHaveLength(5)
})

it('never indexes state by list position, conditional branch or ambiguous invocation order', () => {
  for (const child of [
    '<Child /><Child />',
    '<Child key={name} />',
    '{enabled && <Child />}',
    '{enabled ? <Child /> : <b/>}',
    '{values.map(() => <Child/>)}',
    '<Card><Child/></Card>',
    '<button onClick={() => Child()}>Create</button>',
    '{Child()}',
    '<Child />{Child()}',
    '<Child />{[Child].length}',
    '<For each={values} by={v => v}>{() => <Child/>}</For>',
  ]) {
    const source = "import { For } from 'bingox';" + entry.replace('<Child />', child)
    expect(compile(source, { hot: true }).code.match(/= _bg_restore\(/g), child).toHaveLength(3)
  }
  for (const source of [
    entry.replace('return <main>', 'if (enabled) return null; return <main>'),
    entry.replace('return <b>', 'if (count === 0) return <Child/>; return <b>'),
    entry
      .replace('function Child()', 'const Child = function Self()')
      .replace('return <b>', 'if (count === 0) return Self(); return <b>'),
  ]) {
    expect(compile(source, { hot: true }).code.match(/= _bg_restore\(/g), source).toHaveLength(3)
  }
})

it('leaves library exports, custom mounts, side effects and ambiguous instances alone', () => {
  for (const source of [
    entry.replace('bingox', 'somewhere-else'),
    entry.replace('function App', 'export function App'),
    entry.replace('function App', 'log(); function App'),
    entry.replace('function App', 'eval("App"); function App'),
    entry.replace("start(App, '#app')", 'start(App, selector)'),
    entry.replace('function App', 'function Other(){return <App/>} function App'),
    entry + "\nstart(App,'#another')",
    entry + '\nexport { App }',
  ])
    expect(compile(source, { hot: true }).code, source).not.toContain('import.meta.hot')
})

it('limits Vite injection to client dev mode and skips source inspection', () => {
  const plugin = bingo({ hot: true })
  const configure = plugin.configResolved as (config: object) => void
  const transform = plugin.transform as (
    source: string,
    id: string,
    context?: { ssr?: boolean },
  ) => { code: string }
  for (const config of [
    { command: 'build', server: {} },
    { command: 'serve', server: { hmr: false } },
    { command: 'serve', mode: 'test', server: {} },
    { command: 'serve', isProduction: true, server: {} },
  ]) {
    configure(config)
    expect(transform(entry, '/main.tsx').code).not.toContain('import.meta.hot')
  }
  configure({ command: 'serve', server: {} })
  expect(transform(entry, '/main.tsx').code).toContain('import.meta.hot')
  expect(transform(entry, '/main.tsx?compiled').code).not.toContain('import.meta.hot')
  expect(transform(entry, '/main.tsx', { ssr: true }).code).not.toContain('import.meta.hot')
})

function devTransform() {
  const plugin = bingo({ hot: true })
  const configure = plugin.configResolved as (config: object) => void
  configure({ command: 'serve', server: {} })
  const transform = plugin.transform as (
    source: string,
    id: string,
    context?: { ssr?: boolean },
  ) => { code: string }
  return (source: string, id = '/App.tsx', ssr = false) => transform(source, id, { ssr }).code
}

it('routes an imported root and direct children through the entry without accepting stale exports', () => {
  const dev = devTransform()
  const main = dev(
    "import {mount} from 'bingox'; import App from './App'; mount(App,'#app')",
    '/main.tsx',
  )
  expect(main).toContain('import.meta.hot.accept()')
  expect(main).toContain('.enter(')
  expect(main).toContain('virtual:bingo/hot')
  const app = dev(
    "import {Editor as Field} from '../ui/Editor'; export default function App(){return <main><Field /></main>}",
  )
  expect(app).toContain('.claim(App, import.meta.url)')
  expect(app).toContain('.enter(')
  expect(app).not.toContain('import.meta.hot')
  const child = "export const Editor = () => { let text = ''; return <input bind:value={text}/> }"
  const output = dev(child, '/ui/Editor.jsx')
  expect(output).toContain('.claim(Editor, import.meta.url)')
  expect(output).toContain('.restore(')
  expect(output).toContain('.control(')
  expect(output).not.toContain('import.meta.hot')
  const closed = dev(`export function Panel() {
    let text = ''
    function Editor() { return <input bind:value={text}/> }
    return <Editor/>
  }`)
  expect(closed).toContain('_bg_context.restore')
  expect(closed).toContain('_bg_context.control')
  expect(closed).not.toContain('_bg_context2.control')
  expect(dev(child, '/ui/Editor.jsx?compiled')).not.toContain('virtual:bingo/hot')
  expect(dev(child, '/ui/Editor.jsx', true)).not.toContain('virtual:bingo/hot')
  expect(compile(child).code).not.toContain('virtual:bingo/hot')
})

it('skips cross-module handoff for ambiguous, conditional, dynamic or shadowed components', () => {
  const dev = devTransform()
  const page = (body: string, imports = "import Child from './Child'") =>
    dev(
      imports +
        "; import {mount} from 'bingox'; function App(){return <div>" +
        body +
        "</div>} mount(App,'#app')",
    )
  expect(page('<Child/>')).toContain('.enter(')
  for (const expr of [
    '<Child/><Child/>',
    '{enabled && <Child/>}',
    '{rows.map(() => <Child/>)}',
    '<Child key={value}/>',
    '<Child key="a"/><Child/>',
    '<Child key="a"/><Child key={"a"}/>',
    '<Child key="a"/>{enabled && <Child key="b"/>}',
    '<Child key="a"/>{rows.map(() => <Child key="b"/>)}',
    '<Child/>{Child()}',
  ]) {
    expect(page(expr), expr).not.toContain('.enter(')
  }
  expect(
    page(
      '<Child/><Alias/>',
      "import Child from './Child'; import {default as Alias} from './Child'",
    ),
  ).not.toContain('.enter(')
  expect(page('<Child/>', "import Child from 'external-package'")).not.toContain('.enter(')
  for (const source of [
    'export function Child(Child) { let count = 0; return <div>{count}</div> }',
    'export function Child() { let count = 0; return count ? <Child/> : null }',
    'run(); export function Child(){ let count = 0; return <div/> }',
    'export function Child(){ let count = 0; return <div/> } export const factory = () => Child()',
  ])
    expect(dev(source), source).not.toContain('virtual:bingo/hot')
})

it('keeps explicit string and number keys separate through local and imported component calls', () => {
  const rows = '<Child key="1"></Child><aside><Child key={1}/></aside>'
  const source = entry.replace('<Child />', rows)
  const code = compile(source, { hot: true }).code
  expect(code.match(/_bg_keyed\("/g)).toHaveLength(2)
  expect(code).toContain('_bg_context.restore')
  expect(code).toContain('"key": "1"')
  expect(code).toContain('"key": 1')
  expect(code).not.toContain('virtual:bingo')
  expect(compile(source).code).not.toContain('_bg_keyed')
  const dev = devTransform()
  const page = (content: string) =>
    dev("import Child from './Child'; export function Page(){return <main>" + content + '</main>}')
  expect(page(rows).match(/\.enter\(/g)).toHaveLength(2)
  expect(page('<Child key="1"/>')).toContain('.enter(')
  expect(page('<Child key="a"/><Child key="a"/>')).not.toContain('.enter(')
  const inner = source
    .replace(
      'function Child()',
      'function Leaf() {let name = "";return <input bind:value={name}/>} function Child()',
    )
    .replace('<b>{count}</b>', '<b>{count}<Leaf/></b>')
  const nested = compile(inner, { hot: true }).code
  expect(nested.match(/\.restore\(/g)?.length).toBeGreaterThanOrEqual(2)
  expect(nested).toContain('_bg_context2.control(')
})

it('skips all local instances of a binding when even one call is ambiguous', () => {
  for (const rows of [
    '<Child key="x"/><Child key="x"/>',
    '<Child key={1}/><Child key={1.0}/>',
    '<Child key="x"/><Child/>',
    '<Child key="x"/><Child key={name}/>',
    '<Child key="x" key="y"/>',
    '<Child key="x"/>{enabled && <Child key="y"/>}',
    '<Child key="x"/>{values.map(item => <Child key={item.id}/>)}',
    '{values.map(() => <Child key="only"/>)}',
    '<Child key="x"/>{Child()}',
    '<Child key="x"/><Card><Child key="y"/></Card>',
  ]) {
    const code = compile(entry.replace('<Child />', rows), { hot: true }).code
    expect(code, rows).not.toContain('_bg_keyed')
    expect(code.match(/= _bg_restore\(/g), rows).toHaveLength(3)
  }
})

it('restores keyed direct branches with stable captures and unregisters disposed fields', () => {
  const condition = '{enabled ? <Child key="ship"/> : <Child key="bill"/>}'
  const source = entry.replace('<Child />', condition)
  const code = compile(source, { hot: true }).code
  expect(code.match(/_bg_keyed\("/g)).toHaveLength(2)
  expect(code).toContain('_bg_cleanup(')
  expect(code).toContain('_bg_slots.splice(')
  expect(compile(source).code).not.toContain('_bg_cleanup')
  const dev = devTransform()
  const page = (body: string) =>
    dev(
      "import Child from './Child'; export function Page(){let enabled=true;return <main>" +
        body +
        '</main>}',
    )
  expect(page(condition).match(/\.enter\(/g)).toHaveLength(2)
  expect(page('{enabled && <Child key={1} />}')).toContain('.enter(')
  for (const branch of [
    '{enabled ? <Child key="x"/> : <Child key="x"/>}',
    '{enabled ? <Child key="x"/> : <Child/>}',
    '{enabled && <Child key={enabled}/>}',
    '{enabled && <Child key="x"/>}{Child()}',
    '{() => enabled && <Child key="x"/>}',
    '{items.map(x => x && <Child key="x"/>)}',
  ])
    expect(page(branch), branch).not.toContain('.enter(')
})
// Run the generated client module with a fresh lexical scope per edit. The
// hot data object is the only handoff between the old and replacement modules.
function edits() {
  document.body.innerHTML = '<main id="app"></main>'
  const data: Record<string, unknown> = {}
  let dispose: ((data: Record<string, unknown>) => void) | undefined
  function stop() {
    dispose?.(data)
    dispose = undefined
    expect(document.querySelector('#app')?.childElementCount).toBe(0)
  }
  const hot = {
    data,
    accept() {},
    dispose(fn: typeof dispose) {
      dispose = fn
    },
  }
  function render(source: string, rows: unknown[], automatic = false) {
    stop()
    const js = compile(source, { hot: true, automatic })
      .code.replace(
        /import \{([^}]+)\} from ["'](bingox|bingox\/components|@bingox\/store)["'];/g,
        (_, fields: string, library: string) => {
          const local =
            library === 'bingox' ? 'core' : library === 'bingox/components' ? 'components' : 'store'
          return 'const {' + fields.replaceAll(' as ', ':') + '}=' + local + ';'
        },
      )
      .replaceAll('import.meta.hot', 'hot')
    new Function('hot', 'core', 'components', 'store', 'rows', js)(
      hot,
      core,
      components,
      store,
      rows,
    )
    expect(dispose).toBeTypeOf('function')
    return [...document.querySelectorAll('input')]
  }
  return { render, stop }
}

function typeInto(input: HTMLInputElement, text: string) {
  input.focus()
  input.value = text
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

it.each(['each', 'group'])('retains hot editor state with an ordinary %s prop', (prop) => {
  const { render, stop } = edits()
  const source = (label: string) => `import {mount} from 'bingox'
    function Editor(p) {
      let text = ''
      return <label>{p.${prop}} ${label}<input bind:value={text}/></label>
    }
    function App(){return <Editor ${prop}="orders"/>}
    mount(App, '#app')`
  try {
    const [before] = render(source('before'), [])
    typeInto(before, 'draft')
    before.setSelectionRange(1, 4, 'backward')
    const [after] = render(source('after'), [])
    expect(document.querySelector('label')!.textContent).toContain('after')
    expect(after.value).toBe('draft')
    expect(document.activeElement).toBe(after)
    expect([after.selectionStart, after.selectionEnd, after.selectionDirection]).toEqual([
      1,
      4,
      'backward',
    ])
  } finally {
    stop()
  }
})

const dynamic = `import {For, mount} from 'bingox'
function Draft(props){let text='';return <input bind:value={text}/>}
function App(){return <section>{rows.map(row=><Draft key={row.id} />)}</section>}
mount(App,'#app')`

it('matches array component drafts by typed data keys and drops ambiguous or removed instances', () => {
  const { render, stop } = edits()
  const a = { id: '1' },
    b = { id: 1 }
  const [first, second] = render(dynamic, [a, b])
  typeInto(first, 'string')
  typeInto(second, 'number')
  second.setSelectionRange(1, 3, 'backward')
  const swapped = render(dynamic, [b, a])
  expect(swapped.map((n) => n.value)).toEqual(['number', 'string'])
  expect(document.activeElement).toBe(swapped[0])
  expect(swapped[0].selectionStart).toBe(1)
  expect(swapped[0].selectionEnd).toBe(3)
  expect(swapped[0].selectionDirection).toBe('backward')
  expect(render(dynamic, [a]).map((n) => n.value)).toEqual(['string'])
  expect(render(dynamic, [a, b]).map((n) => n.value)).toEqual(['string', ''])
  expect(render(dynamic, [a, a]).map((n) => n.value)).toEqual(['', ''])
  expect(render(dynamic, [a]).map((n) => n.value)).toEqual([''])
  stop()
})

it('does not evaluate lazy key getters or restore positions and preserves map receivers', () => {
  const { render, stop } = edits()
  const [first] = render(dynamic, [{ id: 1 }])
  typeInto(first, 'secret')
  let reads = 0
  const row = {
    get id() {
      reads++
      return 1
    },
  }
  expect(render(dynamic, [row])[0].value).toBe('')
  expect(reads).toBe(0)
  const list = [{ id: 1 }]
  list.map = function (cb) {
    expect(this).toBe(list)
    expect(cb.length).toBe(1)
    return [cb(list[0], 0, list)]
  }
  typeInto(render(dynamic, [{ id: 1 }])[0], 'previous')
  expect(render(dynamic, list)[0].value).toBe('')
  expect(
    compile(dynamic.replace('row=>', '(row,index)=>').replace('row.id', 'index'), { hot: true })
      .code,
  ).not.toContain('_bg_mapRows')
  expect(compile(dynamic).code).not.toContain('_bg_mapRows')
  expect(compile('function globalThis(){}\n' + dynamic, { hot: true }).code).not.toContain(
    '_bg_mapRows',
  )
  stop()
})

it('preserves automatic proxy array keys without depending on raw item identity', () => {
  const { render, stop } = edits()
  const one = dynamic.replace(
    'return <section>',
    "let rows = [{id:'x'},{id:'y'}]; return <section>",
  )
  typeInto(render(one, [], true)[1], 'beta')
  const two = one.replace("{id:'x'},{id:'y'}", "{id:'y'},{id:'x'}")
  expect(render(two, [], true).map((n) => n.value)).toEqual(['beta', ''])
  stop()
})

it('uses the actual For key once and preserves the owner through nested branches', () => {
  const { render, stop } = edits()
  const source = dynamic.replace(
    '{rows.map(row=><Draft key={row.id} />)}',
    '<For each={rows} by={row=>row.id}>{(row,index)=><div>{index()>=0 && <section>{row().active ? <Draft key="live"/> : <Draft key="other"/>}</section>}</div>}</For>',
  )
  let reads = 0
  const a = {
      get id() {
        reads++
        return 1
      },
      active: true,
    },
    b = {
      get id() {
        reads++
        return 2
      },
      active: true,
    }
  const inputs = render(source, [a, b])
  expect(reads).toBe(2)
  typeInto(inputs[1], 'owner')
  expect(render(source, [b, a]).map((n) => n.value)).toEqual(['owner', ''])
  expect(reads).toBe(4)
  b.active = false
  expect(render(source, [b, a]).map((n) => n.value)).toEqual(['', ''])
  expect(reads).toBe(6)
  stop()
})

it('scopes repeated leaf keys by the entire recursive parent chain', () => {
  const source = `import {mount} from 'bingox'
 function Tree(props){
   let value=''
   return <section><input bind:value={value}/>
     {props.node.nodes && props.node.nodes.map(item=><Tree node={item} key={item.id}/>)}
   </section>
 }
 function App(){return <Tree node={{nodes:rows}}/>}
 mount(App,'#app')`
  const { render, stop } = edits()
  const a = { id: 1, nodes: [{ id: 1 }] },
    b = { id: 2, nodes: [{ id: 1 }] }
  const nodes = render(source, [a, b])
  typeInto(nodes[2], 'left')
  typeInto(nodes[4], 'right')
  const next = render(source, [b, a])
  expect(next.map((n) => n.value)).toEqual(['', '', 'right', '', 'left'])
  expect(document.activeElement).toBe(next[2])
  stop()
  const imported = devTransform()(
    'export ' + source.slice(source.indexOf('function Tree'), source.indexOf('function App')),
  )
  expect(imported).toContain('.claim(Tree, import.meta.url)')
  expect(imported).toContain('.enter(')
  expect(imported).not.toContain('import.meta.hot')
})
