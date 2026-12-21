import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { compile } from '@bingox/compiler'
import { chromium, devices, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'

const source = `
import { createForm } from 'bingox/forms'
function MobileForm() {
  let name = ''
  let quantity = 1
  const state = createForm(
    () => ({ name, quantity }),
    saved => {
      name = saved.name
      quantity = saved.quantity
    },
  )
  return <main>
    <form id="mobile-form" ref={state.ref} onSubmit={event => {
      event.preventDefault()
      window.mobileSaves.push({ name, quantity })
    }}>
      <label for="mobile-name">Name<input id="mobile-name" name="name" debounce={0} bind:value={name} /></label>
      <label for="mobile-quantity">Quantity<input id="mobile-quantity" name="quantity" type="number" inputmode="numeric" bind:number={quantity} /></label>
      <button type="submit">Save</button>
      <button type="reset">Reset</button>
    </form>
    <output id="mobile-output">{name}:{quantity}</output>
  </main>
}`

async function bundle(options, entry) {
  const { outputFiles } = await build({
    stdin: { contents: compile(source, options).code + '\n' + entry, resolveDir: process.cwd() },
    bundle: true,
    format: 'iife',
    target: 'es2022',
    write: false,
  })
  return outputFiles[0].text
}

const server = await bundle(
  { server: true },
  `import { renderToString } from 'bingox/server'
 document.querySelector('main').innerHTML = renderToString(MobileForm)`,
)
const mount = await bundle(
  {},
  `import { mount } from 'bingox'
 window.mobileDispose = mount(MobileForm, 'main')`,
)
const hydrate = await bundle(
  { hydrate: true },
  `import { hydrate } from 'bingox/hydrate'
 window.mobileDispose = hydrate(MobileForm, 'main')`,
)

async function checkViewport(page, width, height, orientation) {
  await page.setViewportSize({ width, height })
  await page.waitForFunction(
    ({ width, height, orientation }) =>
      document.documentElement.clientWidth === width &&
      matchMedia('(orientation: ' + orientation + ')').matches,
    { width, height, orientation },
  )
  const overflow = await page.evaluate(() =>
    [...document.querySelectorAll('html, body, main, form, label, input, button')]
      .filter((node) => node.scrollWidth > node.clientWidth + 1)
      .map((node) => [node.localName, node.id, node.scrollWidth, node.clientWidth]),
  )
  assert.deepEqual(overflow, [], `${orientation} layout overflow`)
}

async function checkMobile(browser, deviceName, engine) {
  const context = await browser.newContext({
    ...devices[deviceName],
    locale: 'en-US',
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(7500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  try {
    for (const mode of ['mount', 'hydrate']) {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.setContent(
        '<meta name="viewport" content="width=device-width, initial-scale=1"><main></main>',
      )
      await page.evaluate(() => {
        window.mobileSaves = []
        window.mobileEvents = { resize: 0, viewportResize: 0 }
        window.addEventListener('resize', () => window.mobileEvents.resize++)
        window.visualViewport?.addEventListener(
          'resize',
          () => window.mobileEvents.viewportResize++,
        )
      })
      if (mode === 'hydrate') await page.addScriptTag({ content: server })
      await page.addScriptTag({ content: mode === 'hydrate' ? hydrate : mount })
      await checkViewport(page, 390, 844, 'portrait')

      const name = page.locator('#mobile-name')
      const quantity = page.locator('#mobile-quantity')
      await name.tap()
      await page.evaluate(() => {
        const node = document.querySelector('#mobile-name')
        node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        node.value = 'ni'
        node.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
        node.form.requestSubmit()
      })
      assert.equal(await page.locator('#mobile-output').textContent(), ':1')
      await page.evaluate(() => {
        const node = document.querySelector('#mobile-name')
        node.value = 'kana'
        node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
        node.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: false }))
      })
      await page.locator('button[type="submit"]').tap()
      assert.deepEqual(await page.evaluate(() => window.mobileSaves), [
        { name: 'kana', quantity: 1 },
      ])

      const before = await page.evaluate(() => ({
        innerHeight: window.innerHeight,
        visualHeight: window.visualViewport?.height ?? window.innerHeight,
        focused: document.activeElement?.id,
      }))
      await checkViewport(page, 390, 520, 'portrait')
      await name.focus()
      await name.scrollIntoViewIfNeeded()
      const keyboardState = await page.evaluate(() => ({
        focused: document.activeElement?.id,
        innerHeight: window.innerHeight,
        visualHeight: window.visualViewport?.height ?? window.innerHeight,
        bottom: document.querySelector('#mobile-name').getBoundingClientRect().bottom,
      }))
      assert.equal(keyboardState.focused, 'mobile-name')
      assert.ok(
        keyboardState.bottom <= keyboardState.innerHeight + 1,
        'focused field is visible after viewport shrink',
      )
      assert.ok(keyboardState.innerHeight <= before.innerHeight, 'viewport shrink was observed')

      await checkViewport(page, 844, 390, 'landscape')
      assert.equal(await name.inputValue(), 'kana')
      await quantity.fill('3')
      await page.locator('button[type="submit"]').tap()
      assert.deepEqual(await page.evaluate(() => window.mobileSaves), [
        { name: 'kana', quantity: 1 },
        { name: 'kana', quantity: 3 },
      ])
      await page.locator('button[type="reset"]').tap()
      await page.waitForFunction(() => {
        const name = document.querySelector('#mobile-name')
        const quantity = document.querySelector('#mobile-quantity')
        return name?.value === '' && quantity?.value === '1'
      })
      assert.equal(await name.inputValue(), '')
      assert.equal(await quantity.inputValue(), '1')
      const events = await page.evaluate(() => window.mobileEvents)
      assert.ok(events.resize >= 1, engine + ' resize event')
      assert.deepEqual(errors, [])
      await page.evaluate(() => window.mobileDispose())
      console.log(
        engine,
        deviceName,
        mode,
        'composition, viewport resize, rotation, form reset passed',
      )
    }
  } finally {
    await context.close()
  }
}

for (const [engine, deviceName] of [
  [chromium, 'Pixel 5'],
  [webkit, 'iPhone 13'],
]) {
  const browser = await launchPinned(engine)
  try {
    await checkMobile(browser, deviceName, engine.name())
  } finally {
    await browser.close()
  }
}
