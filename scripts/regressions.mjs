// Run a production-like compiled view in each engine. Unit tests cover the
// diagnostics and the forced-GC check in retention.mjs covers a pending loader.
import assert from 'node:assert/strict'
import { compile } from '@bingox/compiler'
import { build } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'
import { checkOwnership } from './check-ownership.mjs'
import { launchPinned } from './pinned-browsers.mjs'

const source = `
import { computed, createRoot, effect, For, mount, nextTick, signal } from 'bingox'
import { reactive } from '@bingox/store'
import { Choice } from 'fixture:context'
import { createContext, traceContext } from 'bingox/components'
import { ErrorBoundary } from 'bingox/errors'

const Profile = createContext({count:0,nested:{label:''}})
const input = signal('1')
const number = computed(() => JSON.parse(input.value))
const events = []
function parse() {
  try { return number.value } catch { return 'invalid' }
}
function Edit() {
  const profile = Profile.use()
  const set = Profile.useSetter()
  return <button onClick={() => set({...profile,count:profile.count+1})}>{profile.count}</button>
}
function A() {return <b>A</b>}
function B() {return <b>B</b>}
function Header({View,title}) {return <header><View/>{title}</header>}
function validInput() {
  if (input.value === '{') throw Error('Bad input')
  return input.value
}
function Card() { return <strong>{validInput()}</strong> }
let load, rename, switchView
function App() {
  traceContext(event => events.push(event.kind))
  let data = {count:1,nested:{label:'one'}}
  Profile.provide(data, next=>{data=next})
  let choice = 'b'
  let options = []
  let title = 'One'
  let View = A
  let bare = function(){return this}
  load = ()=>{options=['a','b']}
  rename = ()=>{data.nested.label='two';title='Two'}
  switchView = ()=>{View=B}
  return <section>
    <Edit/><output>{data.nested.label}</output>
    <select bind:value={choice}>{options.map(v=><option value={v}>{v}</option>)}</select>
    <header><View/></header><Header View={View} title={title}/>
    <i>{String(bare() === undefined)}</i>
    <em>{parse()}</em>
    <ErrorBoundary fallback={(error,retry)=><button class="retry" onClick={retry}>{error.message}</button>}>
      <Card/>
    </ErrorBoundary>
  </section>
}
function Reader(){
  const View = Choice.use()
  return <View/>
}
async function verifySelectors(host) {
  let switchAll
  function Views(){
    'use bingox'
    let current=A
    Choice.provide(current)
    const record={View:A}
    const explicit=reactive({View:A})
    const handle=signal(A)
    switchAll=()=>{current=B;record.View=B;explicit.View=B;handle.value=B}
    return <article><Reader/><record.View/><explicit.View/><handle.value/></article>
  }
  const stop=mount(Views,host)
  const before=host.textContent
  switchAll()
  await nextTick()
  const after=host.textContent
  stop()
  return [before,after]
}
async function verifySelect(host) {
  const writes=[]
  const color=signal('missing')
  function Form(){
    let fruit='a'
    return <form>
      <select name="color" onChange={()=>writes.push(color.value)} bind:value={color.value}>
        <option value="">None</option><option>red</option>
      </select>
      <select bind:value={fruit} onChange={()=>writes.push(fruit)}>
        <option>a</option><option>b</option>
      </select>
    </form>
  }
  const stop=mount(Form,host)
  const form=host.firstElementChild
  const [first,second]=form.querySelectorAll('select')
  const value=()=>new FormData(form).get('color')
  const missing=value()
  color.value=''
  await nextTick()
  const empty=value()
  for(const field of [first,second]){
    field.selectedIndex=1
    field.dispatchEvent(new Event('change',{bubbles:true}))
  }
  await nextTick()
  stop()
  return {missing, empty, writes}
}
async function verifyDetached(host) {
  const trigger=signal(false)
  let release
  function Child(){
    createRoot(stop=>{
      release=stop
      effect(()=>{if(trigger.value) throw Error('detached')})
    },true)
    return <span/>
  }
  const stop=mount(()=><ErrorBoundary fallback={String}><Child/></ErrorBoundary>,host)
  stop()
  trigger.value=true
  try {await nextTick();return 'swallowed'}
  catch(error){return error.message}
  finally{release()}
}
async function verifyInitialDisposal(host) {
  const data = signal('before')
  let reads = 0
  const dispose = createRoot(stop=>mount(()=>{
    stop()
    return ()=>{reads++;return data.value}
  },host))
  data.value = 'after'
  await nextTick()
  const result = [reads, host.childNodes.length]
  dispose()
  return result
}

async function verifyFocus(host) {
  const ids = signal(['a','b','c'])
  const stop = mount(() => For({
    get each(){return ids.value},
    by: key=>key,
    children: row => <label><input value={row()}/></label>
  }), host)
  const field=host.querySelector('input')
  let blurs=0
  field.onblur=()=>blurs++
  field.focus()
  field.value='draft'
  field.setSelectionRange(1,4)
  ids.value=['c','b','a']
  await nextTick()
  const result = [host.lastElementChild.firstChild===field,
    document.activeElement===field,field.value,field.selectionStart,field.selectionEnd,blurs]
  stop()
  return result
}

async function verifyDefaultProps(host) {
  const Name=createContext('unknown')
  function Consumer() {
    const label=Name.use()
    return <span>{label}</span>
  }
  function Wrapper(props = {}) {
    const alias=props
    Name.provide(alias.title)
    return <div><alias.View/><Consumer/></div>
  }
  let change
  function Parent() {
    let title='one'
    change=()=>{title='two'}
    return <Wrapper title={title} View={title==='one'?A:B}/>
  }
  const stop=mount(Parent,host)
  const before=host.textContent
  change()
  await nextTick()
  const after=host.textContent
  stop()
  return [before,after]
}

export async function verify() {
  const dispose=mount(App,document.body)
  const text=selector=>document.querySelector(selector)?.textContent
  const initial=text('section > header + header')
  document.querySelector('button').click()
  await nextTick()
  rename()
  load()
  input.value='{'
  await nextTick()
  const partial=[text('header + header'),text('em'),text('.retry')]
  input.value='2'
  switchView()
  document.querySelector('.retry').click()
  await nextTick()
  const end=[text('button'),text('output'),document.querySelector('select').value,
    text('header'),text('header + header'),text('i'),text('em'),text('strong')]
  dispose()
  const host=document.createElement('main')
  document.body.append(host)
  const selectors=await verifySelectors(host)
  const selection=await verifySelect(host)
  const detached=await verifyDetached(host)
  const disposal=await verifyInitialDisposal(host)
  const focus=await verifyFocus(host)
  const defaults=await verifyDefaultProps(host)
  const empty=host.childNodes.length===0
  host.remove()
  return {initial,partial,end,events,selectors,selection,detached,disposal,focus,defaults,empty:empty&&document.body.childNodes.length===0}
}
`
const { outputFiles } = await build({
  stdin: {
    contents: compile(source, { filename: 'Regression.jsx' }).code,
    resolveDir: process.cwd(),
  },
  plugins: [
    {
      name: 'context-fixture',
      setup(builder) {
        builder.onResolve({ filter: /^fixture:context$/ }, () => ({
          path: 'context',
          namespace: 'fixture',
        }))
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents:
            "import {createContext} from 'bingox/components'; export const Choice=createContext(undefined)",
          resolveDir: process.cwd(),
        }))
      },
    },
  ],
  bundle: true,
  write: false,
  target: 'es2022',
  format: 'iife',
  globalName: 'checks',
  banner: { js: '"use strict";' },
  minify: true,
})
for (const engine of [chromium, firefox, webkit]) {
  const browser = await launchPinned(engine)
  try {
    const errors = []
    const page = await browser.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    await page.addScriptTag({ content: outputFiles[0].text })
    const result = await page.evaluate(() => checks.verify())
    assert.deepEqual(errors, [])
    assert.deepEqual(result, {
      initial: 'AOne',
      partial: ['ATwo', 'invalid', 'Bad input'],
      end: ['2', 'two', 'b', 'B', 'BTwo', 'true', '2', '2'],
      events: ['provide', 'consume', 'setter', 'update'],
      selectors: ['AAAA', 'BBBB'],
      selection: { missing: null, empty: '', writes: ['red', 'b'] },
      detached: 'detached',
      disposal: [0, 0],
      focus: [true, true, 'draft', 1, 4, 0],
      defaults: ['Aone', 'Btwo'],
      empty: true,
    })
    await checkOwnership(browser)
    console.log(engine.name(), '512 shadow transfers disposed without residual input callbacks')
    console.log(engine.name(), 'composition, form validity, SSR handoff and stream replacement OK')
    console.log(
      engine.name(),
      'reactivity, context, selection, dynamic JSX, boundary retry, root disposal and list focus OK',
    )
  } finally {
    await browser.close()
  }
}
