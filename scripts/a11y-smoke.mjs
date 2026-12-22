import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'
import { preview } from 'vite'

const engines = { chromium, firefox, webkit }
const selected = process.env.BINGO_TEST_ENGINE
  ? [process.env.BINGO_TEST_ENGINE]
  : ['chromium', 'firefox', 'webkit']

for (const name of selected) {
  if (!engines[name]) throw new Error('Unknown BINGO_TEST_ENGINE: ' + name)
}

function loopback(address) {
  const url = new URL(address)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password
  )
    throw new Error('BINGO_TEST_URL must point to a loopback playground')
  return url
}

function pageURL(origin, pathname) {
  const url = new URL(pathname, origin)
  url.hash = ''
  url.search = ''
  return url
}

async function waitFor(page, predicate, message) {
  await page.waitForFunction(predicate, undefined, { timeout: 8000 })
  if (message) return message
}

async function checkAccessibleNames(page, label) {
  const missing = await page.evaluate(() => {
    const visible = (element) => {
      const style = getComputedStyle(element)
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        !element.hasAttribute('hidden') &&
        !element.closest('[aria-hidden="true"]')
      )
    }
    const text = (element) => (element.textContent || '').replace(/\\s+/g, ' ').trim()
    const name = (element) => {
      const explicit = element.getAttribute('aria-label')?.trim()
      if (explicit) return explicit
      const labelled = element.getAttribute('aria-labelledby')
      if (labelled) {
        const value = labelled
          .split(/\\s+/)
          .map((id) => document.getElementById(id)?.textContent || '')
          .join(' ')
          .trim()
        if (value) return value
      }
      const id = element.getAttribute('id')
      if (id) {
        const label = document.querySelector('label[for="' + CSS.escape(id) + '"]')
        if (label && text(label)) return text(label)
      }
      const parent = element.closest('label')
      if (parent && text(parent)) return text(parent)
      const title = element.getAttribute('title')?.trim()
      return title || text(element)
    }
    return [
      ...document.querySelectorAll('a,button,input,select,textarea,[role="button"],[role="tab"]'),
    ]
      .filter(visible)
      .map((element) => ({ tag: element.localName, id: element.id, name: name(element) }))
      .filter((item) => !item.name)
  })
  assert.deepEqual(missing, [], label + ' has unnamed controls: ' + JSON.stringify(missing))
}

async function activeElement(page) {
  return page.evaluate(() => {
    const element = document.activeElement
    return {
      tag: element?.localName,
      id: element?.id || '',
      text: (element?.textContent || '').replace(/\\s+/g, ' ').trim(),
      label: element?.getAttribute('aria-label') || '',
      href: element?.getAttribute('href') || '',
    }
  })
}

async function checkNavigationFocus(page, engine) {
  const brand = page.locator('a.brand')
  await brand.focus()
  assert.equal((await activeElement(page)).href, '#/')
  const nav = page.locator('header nav a')
  assert.equal(await nav.count(), 4)
  assert.deepEqual(await nav.allTextContents(), ['Examples', 'Benchmarks', 'Guide', 'Admin'])
  for (let i = 0; i < 4; i++) {
    await nav.nth(i).focus()
    assert.ok(
      await nav.nth(i).evaluate((element) => element === document.activeElement),
      'Navigation link cannot receive focus ' + i,
    )
  }

  const examples = page.locator('.tabs[aria-label="Choose an example"] button')
  await examples.first().focus()
  assert.ok(await examples.first().evaluate((element) => element === document.activeElement))
  if (engine !== 'webkit') {
    await page.keyboard.press('Tab')
    assert.ok(
      await examples.nth(1).evaluate((element) => element === document.activeElement),
      'Tab order skipped the next example',
    )
  }
}

async function checkPlayground(page) {
  await page.goto(pageURL(page.__bingoOrigin, '/#/?a11y=1').href)
  await page.getByRole('heading', { name: 'BingoX Playground.', exact: false }).waitFor()
  await checkAccessibleNames(page, 'playground')
  await checkNavigationFocus(page, page.__bingoEngine)

  await page.getByRole('button', { name: 'Two-way binding', exact: true }).click()
  const live = page.locator('.logs[aria-live="polite"]')
  await live.waitFor()
  const beforeLive = await live.textContent()
  const name = page.getByLabel('Your name', { exact: true })
  await name.waitFor()
  await name.focus()
  await name.fill('Ada')
  await page.getByRole('heading', { name: 'Hello, Ada!', exact: true }).waitFor()
  assert.ok(await name.evaluate((element) => element === document.activeElement))
  await page.waitForFunction(
    (before) => document.querySelector('.logs[aria-live="polite"]')?.textContent !== before,
    beforeLive,
  )
  assert.notEqual(await live.textContent(), beforeLive)

  await page.setViewportSize({ width: 390, height: 480 })
  await name.scrollIntoViewIfNeeded()
  assert.ok(await name.evaluate((element) => element === document.activeElement))
  assert.ok(
    await page.evaluate(() => {
      const field = document.activeElement
      const box = field?.getBoundingClientRect()
      return (
        !!box && box.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth
      )
    }),
    'Focused input must remain visible without horizontal overflow',
  )
  await page.setViewportSize({ width: 1024, height: 768 })

  await page.getByRole('button', { name: 'Quote', exact: true }).click()
  const quote = page.getByRole('form', { name: 'Print quote', exact: true })
  await quote.waitFor()
  await checkAccessibleNames(page, 'quote')
  const save = page.getByRole('button', { name: 'Save in tab', exact: true })
  await save.focus()
  await page.evaluate(() => {
    const button = document.querySelector('[aria-label="Print quote"] button')
    const states = [button?.getAttribute('aria-busy') || 'missing']
    Object.assign(window, { __bingoBusyStates: states })
    new MutationObserver(() => states.push(button?.getAttribute('aria-busy') || 'missing')).observe(
      button,
      {
        attributes: true,
        attributeFilter: ['aria-busy'],
      },
    )
  })
  await save.click()
  await page.waitForFunction(() => (window.__bingoBusyStates || []).includes('true'))
  await page.waitForFunction(
    () =>
      document.querySelector('[aria-label="Print quote"] button')?.getAttribute('aria-busy') !==
      'true',
  )
  const busyStates = await page.evaluate(() => window.__bingoBusyStates || [])
  assert.ok(busyStates.includes('true'), 'Save action must expose aria-busy=true')
  assert.ok(busyStates.includes('false'), 'Save action must clear aria-busy')
  assert.match(await quote.getByRole('status').textContent(), /^Saved /)
}

async function checkGrid(page) {
  await page.goto(pageURL(page.__bingoOrigin, '/grid.html').href)
  const form = page.getByRole('form', { name: 'Bin quantities', exact: true })
  await form.waitFor()
  await checkAccessibleNames(page, 'large form')
  const first = page.getByRole('textbox', { name: 'Bin A-001 quantity', exact: true })
  const second = page.getByRole('textbox', { name: 'Bin A-002 quantity', exact: true })
  await first.waitFor()
  assert.equal(await first.getAttribute('aria-describedby'), 'status-A-001 rules')
  assert.equal(await page.locator('#status-A-001').count(), 1)
  await second.fill('17.5')
  await page.waitForFunction(
    () => document.querySelector('#A-002')?.getAttribute('aria-invalid') === 'true',
  )
  assert.equal(await page.locator('#status-A-002').textContent(), 'Invalid')
  assert.equal(await second.getAttribute('aria-invalid'), 'true')
  await page.getByRole('button', { name: 'Next issue', exact: true }).click()
  assert.ok(await second.evaluate((element) => element === document.activeElement))
  assert.ok(
    await page.evaluate(() => {
      const elements = [...document.querySelectorAll('.toolbar, .toolbar nav, form > label')]
      return (
        document.documentElement.scrollWidth <= innerWidth &&
        elements.every((el) => el.scrollWidth <= el.clientWidth + 1)
      )
    }),
    'Large form has no desktop overflow',
  )
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 760 })
    assert.ok(
      await page.evaluate(() => {
        const elements = [...document.querySelectorAll('.toolbar, .toolbar nav, form > label')]
        return (
          document.documentElement.scrollWidth <= innerWidth &&
          elements.every((el) => el.scrollWidth <= el.clientWidth + 1)
        )
      }),
      'Large form has no overflow at ' + width + 'px',
    )
  }
  await page.setViewportSize({ width: 1024, height: 768 })
}

async function run(name, browser, origin) {
  const page = await browser.newPage({
    viewport: { width: 1024, height: 768 },
    locale: 'en-US',
    serviceWorkers: 'block',
  })
  page.__bingoOrigin = origin
  page.__bingoEngine = name
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.route('**/*', (route) => {
    const request = new URL(route.request().url())
    request.origin === origin.origin ? route.continue() : route.abort()
  })
  try {
    await checkPlayground(page)
    await checkGrid(page)
    assert.deepEqual(errors, [], name + ' reported browser errors')
    return { engine: name, version: browser.version(), checks: 5, status: 'passed' }
  } finally {
    await page.close()
  }
}

const supplied = process.env.BINGO_TEST_URL
const server = supplied
  ? null
  : await preview({
      root: 'examples/playground',
      preview: { host: '127.0.0.1', port: 0, open: false },
    })
const origin = loopback(supplied || 'http://127.0.0.1:' + server.httpServer.address().port)
const results = []
try {
  for (const name of selected) {
    const browser = await launchPinned(engines[name])
    try {
      results.push(await run(name, browser, origin))
      console.log('Accessibility audit ' + name + ' passed')
    } finally {
      await browser.close()
    }
  }
} finally {
  await server?.close()
}
await mkdir('test-results', { recursive: true })
await writeFile(
  'test-results/accessibility.json',
  JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2) + '\n',
)
console.log('Accessibility audit passed for ' + results.length + ' pinned browser engines')
