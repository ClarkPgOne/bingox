import assert from 'node:assert/strict'
import { chromium, firefox, webkit } from 'playwright'
import { componentFixture } from './component-fixture.mjs'
import { launchPinned } from './pinned-browsers.mjs'

const initial = 'A" data-injected="bad"><i>&'
const bundle = componentFixture(
  'model.tsx',
  `
  import { nextTick } from 'bingox'
  import { useModel } from 'bingox/forms'

  const fields = {}
  const edits = []
  function Input(p) {
    const model = useModel(p, 'value', {defaultValue: '', key: () => p.id})
    fields[p.name] = model
    return <input name={p.name} type={p.type} bind:committed={model.value} />
  }
  function Checkbox(p) {
    const model = useModel(p, 'value', { key: () => p.id })
    fields.box = model
    return <input type="checkbox" name="box" bind:checked={model.value} />
  }
  function Switch(p) {
    const model = useModel(p, 'value')
    fields.toggle = model
    return <input type="checkbox" role="switch" name="toggle" bind:checked={model.value} />
  }
  function Select(p) {
    const model = useModel(p, 'value')
    fields.pick = model
    return <select name="pick" bind:value={model.value}>
      <option value="red">Red</option>
      {p.ready && <option value="green">Green</option>}
    </select>
  }
  function App() {
    let text = ${JSON.stringify(initial)}
    let type = 'text'
    let id = 0
    let box = false
    let ready = false
    window.fixture = {
      edits, nextTick, box: () => box, load: () => {ready = true; type = 'search'},
      replace: () => {id++}, refresh: () => {text = 'Parent'}
    }
    return <form onReset={() => Object.values(fields).forEach(model => model.reset())}>
      <Input name="text" type={type} id={id} value={text} onUpdateValue={v=>{
        edits.push([id, v])
        if (v === 'advance') id++
        else if (v !== 'refuse') text = v.toUpperCase()
      }}/>
      <Input name="local" type="text" defaultValue="local" onUpdateValue={v=>edits.push(['local', v])}/>
      <Checkbox id={id} bind:value={box}/>
      <Switch value={true} onUpdateValue={v => edits.push(['toggle', v])}/>
      <Select ready={ready} value="green" onUpdateValue={v => edits.push(['pick', v])}/>
    </form>
  }
`,
)

const server = await bundle(
  { server: true },
  `
  import { renderToString } from 'bingox/server'
  document.querySelector('main').innerHTML = renderToString(App)
  window.claim = Array.from(document.querySelector('form').elements)
`,
)
const hydrate = await bundle(
  { hydrate: true },
  `
  import { hydrate } from 'bingox/hydrate'
  window.dispose = hydrate(App, 'main')
`,
)
const mount = await bundle(
  {},
  `
  import { mount } from 'bingox'
  window.dispose = mount(App, 'main')
`,
)

async function exercise(page) {
  const result = await page.evaluate(async () => {
    const form = document.querySelector('form')
    const [text, local, box, toggle, pick] = form.elements
    const api = window.fixture
    const tick = api.nextTick
    const data = () => Object.fromEntries(new FormData(form))
    const input = (node, value, isComposing = false) => {
      node.value = value
      node.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing }))
    }
    const compose = (phase) =>
      text.dispatchEvent(new CompositionEvent('composition' + phase, { bubbles: true }))
    const before = [
      text.value,
      local.value,
      toggle.checked,
      pick.selectedIndex,
      [text, local, box, toggle, pick].every(
        (el, index) => !window.claim || window.claim[index] === el,
      ),
    ]

    api.load()
    await tick()
    const loaded = [text.type, pick.value, data().pick]
    input(text, 'edit')
    input(local, 'mine')
    box.click()
    await tick()
    const accepted = [text.value, local.value, api.box(), data()]
    input(text, 'refuse')
    toggle.click()
    pick.value = 'red'
    pick.dispatchEvent(new Event('change', { bubbles: true }))
    await tick()
    const refused = [text.value, toggle.checked, pick.value, data()]

    compose('start')
    input(text, 'preedit', true)
    await tick()
    const preedit = text.value
    text.value = 'converted'
    compose('end')
    input(text, 'converted')
    await tick()
    const converted = [text.value, data().text]
    compose('start')
    input(text, 'pending', true)
    api.replace()
    await tick()
    text.value = 'late'
    compose('end')
    input(text, 'late')
    await tick()
    const replaced = [text.value, data().text]
    compose('start')
    text.value = 'advance'
    compose('end')
    text.value = 'stale conversion'
    text.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertFromComposition' }),
    )
    await tick()
    const advanced = [text.value, data().text]
    api.refresh()
    await tick()
    form.reset()
    await tick()
    const reset = [text.value, local.value, box.checked, toggle.checked, pick.value, data()]

    // A forwarded click stays in the same task as the capture listener.
    form.addEventListener('change', api.replace, { capture: true, once: true })
    box.click()
    await tick()
    const stale = [box.checked, api.box()]
    box.click()
    await tick()
    const current = [box.checked, api.box()]
    window.dispose()
    input(text, 'after')
    toggle.click()
    return {
      before,
      loaded,
      accepted,
      refused,
      preedit,
      converted,
      replaced,
      advanced,
      reset,
      stale,
      current,
      edits: api.edits,
      connected: form.isConnected,
    }
  })
  const accepted = { text: 'EDIT', local: 'mine', box: 'on', toggle: 'on', pick: 'green' }
  assert.deepEqual(result, {
    before: [initial, 'local', true, -1, true],
    loaded: ['search', 'green', 'green'],
    accepted: ['EDIT', 'mine', true, accepted],
    refused: ['EDIT', true, 'green', accepted],
    preedit: 'preedit',
    converted: ['CONVERTED', 'CONVERTED'],
    replaced: ['CONVERTED', 'CONVERTED'],
    advanced: ['CONVERTED', 'CONVERTED'],
    reset: [
      'Parent',
      'local',
      true,
      true,
      'green',
      { ...accepted, text: 'Parent', local: 'local' },
    ],
    stale: [true, true],
    current: [false, false],
    edits: [
      [0, 'edit'],
      ['local', 'mine'],
      [0, 'refuse'],
      ['toggle', false],
      ['pick', 'red'],
      [0, 'converted'],
      [1, 'advance'],
    ],
    connected: false,
  })
}

// A trusted change can flush an ancestor's record switch before target capture.
const keyed = componentFixture(
  'keyed-model.tsx',
  `
  import { flushSync, signal } from 'bingox'
  import { useModel } from 'bingox/forms'
  const id = signal(0)
  const rows = [signal(['a']),signal(['c'])]
  const edits = []
  function Tags(p) {
    const model = useModel(p, 'value', { key: () => p.id })
    return <select multiple bind:values={model.value}>
      <option value="a">A</option><option value="b">B</option>
    </select>
  }
  function App() {
    return <Tags id={id.value} value={rows[id.value].value} onUpdateValue={next=>{
      edits.push([id.value, next])
      rows[id.value].value=next
    }}/>
  }
`,
)
const keyedServer = await keyed(
  { server: true },
  `
  import { renderToString } from 'bingox/server'
  document.querySelector('main').innerHTML = renderToString(App)
`,
)
const keyedClient = (hydrating) =>
  keyed(
    { hydrate: hydrating },
    `
  import { mount } from 'bingox'
  import { hydrate } from 'bingox/hydrate'
  window.setup = mode => {
    const main = document.querySelector('main')
    const existing = main.querySelector('select')
    if (!existing) window.dispose = mount(App, main)
    const select = main.querySelector('select')
    // In hydration the page may already own a capture listener on the target.
    ;(existing || main).addEventListener('change', event=>{
      if (!event.isTrusted) throw Error('Expected a trusted change')
      id.value=1
      if (mode === 'blur') {
        select.addEventListener('blur', () => flushSync(), {once:true})
        select.blur()
      } else if (mode !== 'automatic') flushSync()
    },{capture:true, once:true})
    if (existing) {
      window.dispose = hydrate(App, main)
      if (existing !== main.querySelector('select')) throw Error('Select was replaced')
    }
  }
  window.selection = () => [id.value, rows[0].value, rows[1].value, edits]
`,
  )
const [keyedMount, keyedHydrate] = await Promise.all([keyedClient(false), keyedClient(true)])

async function checkKeyed(browser, mode) {
  const page = await browser.newPage()
  try {
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setContent('<main></main>')
    const claimed = mode === 'hydrate'
    if (claimed) await page.addScriptTag({ content: keyedServer })
    await page.addScriptTag({ content: claimed ? keyedHydrate : keyedMount })
    await page.evaluate((mode) => window.setup(mode), mode)
    const tags = page.locator('select')
    await tags.focus()
    await page.keyboard.press('ArrowDown')
    await page.waitForFunction(() => window.selection()[0] === 1)
    assert.deepEqual(await page.evaluate(() => window.selection()), [1, ['a'], ['c'], []])
    await tags.evaluate((el) => el.add(new Option('C', 'c')))
    assert.equal(await tags.inputValue(), 'c')
    await tags.selectOption('b')
    assert.deepEqual(await page.evaluate(() => window.selection()), [1, ['a'], ['b'], [[1, ['b']]]])
    await page.evaluate(() => window.dispose())
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}

for (const engine of [chromium, firefox, webkit]) {
  const browser = await launchPinned(engine)
  try {
    for (const mode of ['automatic', 'flush', 'blur', 'hydrate']) await checkKeyed(browser, mode)
    for (const hydrating of [false, true]) {
      const page = await browser.newPage()
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.setContent('<!doctype html><main></main>')
      if (hydrating) {
        await page.addScriptTag({ content: server })
        assert.deepEqual(errors, [])
        assert.equal(await page.locator('[name=text]').inputValue(), initial)
        assert.equal(await page.locator('i,[data-injected]').count(), 0)
      }
      await page.addScriptTag({ content: hydrating ? hydrate : mount })
      assert.deepEqual(errors, [])
      await exercise(page)
      assert.deepEqual(errors, [])
      await page.close()
      console.log(engine.name(), hydrating ? 'hydration' : 'mount', 'component models passed')
    }
    // Test edits made while the server HTML is visible and the client is still loading.
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setContent('<!doctype html><main></main>')
    await page.addScriptTag({ content: server })
    await page.locator('[name=text]').fill('refuse')
    await page.locator('[name=local]').fill('draft')
    await page.addScriptTag({ content: hydrate })
    const adopted = await page.evaluate(async () => {
      await window.fixture.nextTick()
      const form = document.querySelector('form')
      const data = new FormData(form)
      const result = [
        data.get('text'),
        data.get('local'),
        window.fixture.edits,
        form.elements[0] === window.claim[0],
      ]
      window.dispose()
      return result
    })
    assert.deepEqual(adopted, [
      initial,
      'draft',
      [
        [0, 'refuse'],
        ['local', 'draft'],
      ],
      true,
    ])
    assert.deepEqual(errors, [])
    await page.close()
    console.log(engine.name(), 'component model pre-hydration edits passed')
  } finally {
    await browser.close()
  }
}
