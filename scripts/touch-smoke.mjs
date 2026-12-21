import assert from 'node:assert/strict'
import { chromium, devices, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'
import { preview } from 'vite'

const portrait = { width: 390, height: 844 }

function playground(address) {
  const url = new URL(address)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password
  )
    throw new Error('BINGO_TEST_URL must point to a loopback playground')
  url.hash = '/'
  return url
}

async function layout(page, width, height) {
  await page.setViewportSize({ width, height })
  await page.waitForFunction(
    ({ width, height }) => {
      const orientation = width > height ? 'landscape' : 'portrait'
      return (
        document.documentElement.clientWidth === width &&
        matchMedia('(orientation: ' + orientation + ')').matches
      )
    },
    { width, height },
  )
  const overflow = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        'html, .navbar, .tabs, .binding, .cart-demo, .cart-line, .cart-summary',
      ),
    ]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => [el.className || el.localName, el.scrollWidth, el.clientWidth]),
  )
  assert.deepEqual(
    overflow,
    [],
    'Horizontal overflow at ' + width + 'x' + height + ' ' + JSON.stringify(overflow),
  )
}

async function exercise(browser, url, device) {
  const page = await browser.newPage({
    userAgent: devices[device].userAgent,
    viewport: portrait,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    locale: 'en-US',
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === url.origin ? route.continue() : route.abort(),
  )
  await page.goto(url.href)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const tap = (name) => button(name).tap()
  const events = await page.evaluateHandle(() => {
    const counts = { buttons: 0, fields: 0 }
    document.addEventListener(
      'touchstart',
      (event) => {
        const path = event.composedPath()
        if (path.some((node) => node instanceof HTMLButtonElement)) counts.buttons++
        if (path.some((node) => node instanceof HTMLInputElement)) counts.fields++
      },
      { capture: true, passive: true },
    )
    return counts
  })

  await tap('Two-way binding')
  await tap('Clear input')
  await page.getByRole('heading', { name: 'Hello, friend!', exact: true }).waitFor()
  const name = page.getByLabel('Your name', { exact: true })
  const viewportEvents = await page.evaluateHandle(() => {
    const events = { resize: 0, visualResize: 0 }
    window.addEventListener('resize', () => events.resize++)
    window.visualViewport?.addEventListener('resize', () => events.visualResize++)
    return events
  })
  await name.tap()
  await page.locator('.binding input:focus').waitFor()
  await page.keyboard.type('Ada')
  await page.getByRole('heading', { name: 'Hello, Ada!', exact: true }).waitFor()
  assert.equal(await name.inputValue(), 'Ada')
  assert.ok(await name.evaluate((el) => el === document.activeElement))

  // A reduced visual viewport models the space left after a software keyboard opens.
  // The real keyboard is device-specific, so this check covers focus retention,
  // scrolling and responsive layout without claiming physical IME coverage.
  await page.setViewportSize({ width: portrait.width, height: 480 })
  await page.waitForFunction(() => matchMedia('(orientation: portrait)').matches)
  await name.scrollIntoViewIfNeeded()
  const focusedBox = await name.boundingBox()
  assert.ok(
    focusedBox && focusedBox.y + focusedBox.height <= 480,
    'Focused field must stay visible',
  )
  assert.ok(await name.evaluate((el) => el === document.activeElement))
  await layout(page, portrait.width, portrait.height)
  await tap('Cart')
  const cart = page.getByRole('region', { name: 'Shopping cart' })
  const total = (amount) => cart.getByText('Total $' + amount, { exact: true }).waitFor()
  await total(23)
  const notebook = cart.getByLabel('Notebook quantity', { exact: true })
  const saved = await notebook.elementHandle()
  await notebook.tap()
  await page.waitForFunction((input) => document.activeElement === input, saved)
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('2')
  await total(32)
  assert.equal(await notebook.inputValue(), '2')

  // Change orientation without reloading. Reverse the rows and keep the edited DOM node.
  await layout(page, 844, 390)
  await tap('Reverse')
  await page.waitForFunction(
    (input) => input === document.querySelectorAll('.cart-line input')[1],
    saved,
  )
  assert.equal(await notebook.inputValue(), '2')
  await tap('+ Pencil')
  await total(34)
  await layout(page, 320, 740)
  await tap('Remove Notebook')
  await total(13)
  assert.equal(await saved.evaluate((node) => node.isConnected), false)
  await saved.dispose()
  await tap('Remove Ink pen')
  await total(5)
  assert.ok(await button('Reverse').isDisabled())
  await tap('Remove Pencil')
  await total(0)
  await cart.getByText('Your cart is empty.', { exact: true }).waitFor()
  await tap('Reset')
  await total(23)
  assert.equal(await notebook.inputValue(), '1')

  const counts = await events.jsonValue()
  assert.ok(counts.buttons >= 9 && counts.fields >= 2, 'Expected touchstart on buttons and inputs')
  const viewport = await viewportEvents.jsonValue()
  assert.ok(viewport.resize >= 1, 'Expected a viewport resize during keyboard simulation')
  assert.ok(
    viewport.visualResize >= 1,
    'Expected a visual viewport resize during keyboard simulation',
  )
  assert.deepEqual(errors, [])
}

const external = process.env.BINGO_TEST_URL
const server = external
  ? null
  : await preview({
      root: 'examples/playground',
      preview: { host: '127.0.0.1', port: 0, open: false },
    })
try {
  const url = playground(external || 'http://127.0.0.1:' + server.httpServer.address().port)
  for (const [engine, device] of [
    [chromium, 'Pixel 5'],
    [webkit, 'iPhone 13'],
  ]) {
    const browser = await launchPinned(engine)
    try {
      await exercise(browser, url, device)
      console.log(
        engine.name(),
        browser.version(),
        'touch emulation passed at 390, 844 and 320 CSS pixels.',
      )
    } catch (error) {
      throw new Error(engine.name() + ' touch emulation failed', { cause: error })
    } finally {
      await browser.close()
    }
  }
} finally {
  await server?.close()
}
