import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { compile } from '@bingox/compiler'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'

// Exercise the compiled form and its real submit handler, including after hydration.
const editor = `
function Editor() {
  let note = ''
  let cents = 250
  return <form onSubmit={event => {
    event.preventDefault()
    window.saves.push({note, cents})
  }}>
    <input id="note" bind:value={note} debounce={60000} />
    <input id="cost" bind:money={cents} currency="USD" debounce={60000} />
    <output>{note}</output><strong>{cents}</strong>
    <button>Save</button>
  </form>
}`
async function bundle(options, entry) {
  const { outputFiles } = await build({
    stdin: { contents: compile(editor, options).code + '\n' + entry, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2022',
  })
  return outputFiles[0].text
}
const server = await bundle(
  { server: true },
  `import {renderToString} from 'bingox/server'
 document.querySelector('main').innerHTML=renderToString(Editor)`,
)
const mount = await bundle(
  {},
  `import {mount} from 'bingox'
 window.dispose=mount(Editor,'main')`,
)
const hydrate = await bundle(
  { hydrate: true },
  `import {hydrate} from 'bingox/hydrate'
 window.dispose=hydrate(Editor,'main')`,
)

async function replay(page) {
  const check = await page.evaluate(() => {
    const note = document.querySelector('#note')
    const price = document.querySelector('#cost')
    const form = note.form
    const composition = (node, phase) =>
      node.dispatchEvent(new CompositionEvent('composition' + phase, { bubbles: true }))
    const input = (node, isComposing = false) =>
      node.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing }))
    for (const explicit of [true, false]) {
      note.focus()
      if (explicit) composition(note, 'start')
      note.value = 'caf'
      input(note, true)
      form.requestSubmit()
      note.value = explicit ? 'café' : 'café au lait'
      if (explicit) composition(note, 'end')
      input(note)
      form.requestSubmit()
    }
    note.focus()
    composition(note, 'start')
    note.value = 'unfinished'
    input(note, true)
    note.blur()
    form.requestSubmit()
    note.focus()
    const recovered = note.value
    const money = []
    for (const blurFirst of [true, false]) {
      price.focus()
      composition(price, 'start')
      price.value = '3.'
      input(price, true)
      if (blurFirst) price.blur()
      price.value = blurFirst ? '3.75' : '4.25'
      composition(price, 'end')
      if (!blurFirst) price.blur()
      input(price)
      money.push([price.value, price.validity.valid])
      form.requestSubmit()
    }
    return { recovered, money, saves: window.saves }
  })
  assert.deepEqual(check, {
    recovered: 'café au lait',
    money: [
      ['$3.75', true],
      ['$4.25', true],
    ],
    saves: [
      { note: 'café', cents: 250 },
      { note: 'café au lait', cents: 250 },
      { note: 'café au lait', cents: 375 },
      { note: 'café au lait', cents: 425 },
    ],
  })
}

async function hydratedCompletion(page) {
  const result = await page.evaluate(() => {
    const field = document.querySelector('#note')
    const preserved = field === window.preedit && field === document.activeElement
    field.value = 'kan'
    field.dispatchEvent(new InputEvent('input', { isComposing: true }))
    const data = '\u6f22'
    field.value = data
    field.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition', data }))
    field.dispatchEvent(new CompositionEvent('compositionend', { data }))
    const visible = field.value
    field.form.requestSubmit()
    return { preserved, visible, saves: window.saves }
  })
  assert.deepEqual(result, {
    preserved: true,
    visible: '\u6f22',
    saves: [{ note: '\u6f22', cents: 250 }],
  })
}

// Firefox sends another trusted end event synchronously during blur.
async function firefoxBlur(page) {
  const field = page.locator('#note')
  await field.evaluate((node) => {
    node.focus()
    node.select()
    window.ends = []
    node.addEventListener('compositionend', (event) => window.ends.push(event.isTrusted))
    node.addEventListener('compositionend', () => node.blur(), { once: true })
  })
  await page.keyboard.insertText('kan')
  assert.deepEqual(await page.evaluate(() => window.ends), [true, true])
  assert.equal(await field.inputValue(), 'kan')
  assert.equal(await page.locator('output').textContent(), 'kan')
}

// CDP produces trusted preedit input but may mark compositionend untrusted.
// This is still a desktop
// browser without a phone keyboard, autocorrection service or candidate UI.
async function chromiumIme(page) {
  const session = await page.context().newCDPSession(page)
  const field = page.locator('#note')
  await field.tap()
  await field.evaluate((node) => {
    window.events = []
    for (const type of ['compositionstart', 'compositionend', 'input'])
      node.addEventListener(type, (e) => window.events.push([type, e.isTrusted, !!e.isComposing]))
  })
  const preedit = (text) =>
    session.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
  await preedit('ka')
  await preedit('kana')
  await page.evaluate(() => document.querySelector('form').requestSubmit())
  const premature = await page.evaluate(() => window.saves.length)
  assert.equal(await field.inputValue(), 'kana')
  assert.equal(await page.locator('output').textContent(), '')
  const committed = String.fromCodePoint(0x304b, 0x306a)
  await session.send('Input.insertText', { text: committed })
  await page.evaluate(() => document.querySelector('form').requestSubmit())
  assert.equal(await field.inputValue(), committed)
  assert.equal(await page.locator('output').textContent(), committed)
  const events = await page.evaluate(() => window.events)
  assert.ok(events.some(([type]) => type === 'compositionend'))
  for (const required of ['compositionstart', 'input'])
    assert.ok(
      events.some(([type, trusted]) => type === required && trusted),
      required,
    )
  assert.ok(events.some(([type, trusted, draft]) => type === 'input' && trusted && draft))
  assert.equal(premature, 0)
  assert.deepEqual(await page.evaluate(() => window.saves), [{ note: committed, cents: 250 }])
  // A canceled preedit must not overwrite the preceding value.
  await preedit('x')
  await preedit('')
  await page.evaluate(() => document.querySelector('form').requestSubmit())
  assert.equal(await field.inputValue(), committed)
  assert.deepEqual(await page.evaluate(() => window.saves.map((entry) => entry.note)), [
    committed,
    committed,
  ])
  await session.detach()
}

for (const engine of [chromium, firefox, webkit]) {
  const browser = await launchPinned(engine)
  try {
    const page = await browser.newPage({
      hasTouch: true,
      isMobile: engine !== firefox,
      viewport: { width: 390, height: 844 },
    })
    page.setDefaultTimeout(7500)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    const tests = [replay, hydratedCompletion]
    if (engine === chromium) tests.unshift(chromiumIme)
    if (engine === firefox) tests.push(firefoxBlur)
    for (const test of tests) {
      for (const mode of ['mount', 'hydrate']) {
        if (test === hydratedCompletion && mode === 'mount') continue
        await page.setContent('<meta name="viewport" content="width=device-width"><main></main>')
        await page.evaluate(() => {
          window.saves = []
        })
        if (mode === 'hydrate') await page.addScriptTag({ content: server })
        if (test === hydratedCompletion)
          await page.evaluate(() => {
            window.preedit = document.querySelector('#note')
            window.preedit.focus()
            window.preedit.dispatchEvent(new CompositionEvent('compositionstart'))
          })
        await page.addScriptTag({ content: mode === 'hydrate' ? hydrate : mount })
        await test(page)
        await page.evaluate(() => window.dispose())
        assert.deepEqual(errors, [])
        console.log(engine.name(), browser.version(), mode, test.name, 'passed')
      }
    }
  } finally {
    await browser.close()
  }
}
