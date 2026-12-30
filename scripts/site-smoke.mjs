import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { JSDOM } from 'jsdom'
import { chromium } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'
import { render } from '../tools/site/render.mjs'
import { start } from './site-preview.mjs'

const fixture = render(
  '# Text\n\n<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">\n\n[bad](javascript:alert) [data](data:text/html,test) [other](//example.org) [ok](https://example.org/)',
  'README.md',
  new Map(),
)
const sanitized = JSDOM.fragment(fixture.html)
assert.equal(sanitized.querySelectorAll('script, img, [onerror]').length, 0)
assert.deepEqual(
  Array.from(sanitized.querySelectorAll('a'), (a) => a.getAttribute('href')),
  ['https://example.org/'],
)
assert.throws(() => render('[ref](absent.md)', 'README.md', new Map()), /Missing page/)

const root = 'dist/site/'
assert.match(await readFile(root + 'llms.txt', 'utf8'), /^# BingoX/)
const docs = new Map()
for (const file of await readdir(root)) {
  if (!file.endsWith('.html')) continue
  const document = JSDOM.fragment(await readFile(root + file, 'utf8'))
  assert.ok(document.querySelector('article h1'), file)
  assert.equal(document.querySelector('script'), null, file)
  docs.set(file, document)
}
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
const sourceRef = version.includes('-') ? 'dev' : 'v' + version
const github = 'https://github.com/ClarkPgOne/bingox/blob/' + sourceRef + '/'
for (const [page, file] of [
  ['migration', 'tests/fixtures/upgrade/Invoice.tsx'],
  ['interactive-state', 'examples/order-editor/Orders.tsx'],
]) {
  const document = docs.get(page + '.html')
  assert.ok(existsSync(file))
  assert.ok(document.querySelector('a[href="' + github + file + '"]'), file)
  assert.equal(
    document.querySelector('footer a')?.getAttribute('href'),
    github + 'docs/' + page + '.md',
  )
}
for (const file of await readdir('docs')) {
  if (file.endsWith('.md')) assert.ok(docs.has(file.slice(0, -3) + '.html'), file)
}
for (const [file, document] of docs) {
  for (const anchor of document.querySelectorAll('a[href], link[href], img[src]')) {
    const href = anchor.getAttribute('href') ?? anchor.getAttribute('src')
    if (/^https?:/.test(href)) continue
    assert.match(href, /^(?:#|\.\/)/, file)
    const url = new URL(href, 'https://docs.invalid/' + file)
    const path = url.pathname.slice(1)
    assert.ok(existsSync(root + path), file + ' links to ' + href)
    if (url.hash) assert.ok(docs.get(path)?.getElementById(url.hash.slice(1)), file + ': ' + href)
  }
}
console.log('Verified links and anchors in ' + docs.size + ' HTML pages')

await mkdir('test-results', { recursive: true })
const server = await start(0, '/bingox/')
try {
  const origin = server.resolvedUrls.local[0]
  assert.ok(origin.endsWith('/bingox/'))
  const browser = await launchPinned(chromium)
  try {
    const page = await browser.newPage({
      javaScriptEnabled: false,
      viewport: { width: 1366, height: 840 },
    })
    page.setDefaultTimeout(6000)
    await page.goto(origin)
    await page.screenshot({ path: 'test-results/site.png' })
    await page.locator('.side').getByText('Components and APIs').click()
    await page.waitForURL(origin + 'guide.html')
    await page.locator('.outline a[href="#5-hot-updates"]').click()
    await page.waitForURL(origin + 'guide.html#5-hot-updates')
    await page.setViewportSize({ width: 320, height: 740 })
    await page.locator('summary').click()
    await page.locator('details').getByText('Routing', { exact: true }).click()
    await page.waitForURL(origin + 'router.html')
    await page.screenshot({ path: 'test-results/site-mobile.png' })
    for (const name of docs.keys()) {
      await page.goto(origin + name)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name)
    }
    await page.close()
    const app = await browser.newPage()
    app.setDefaultTimeout(6500)
    const errors = []
    app.on('pageerror', (error) => errors.push(error.message))
    app.on('request', (req) => {
      if (req.url().startsWith('http') && !req.url().startsWith(origin)) errors.push(req.url())
    })
    app.on('response', (res) => {
      if (res.status() >= 400) errors.push(res.url())
    })
    await app.goto(origin)
    await app.locator('.play').click()
    await app.getByRole('button', { name: '+', exact: true }).click()
    assert.equal(await app.getByRole('button', { name: 'Quote', exact: true }).count(), 1)
    assert.equal(await app.getByRole('button', { name: 'Props', exact: true }).count(), 1)
    assert.equal(await app.locator('.counter strong').textContent(), '1')
    await app.getByRole('button', { name: 'Quote', exact: true }).click()
    const quote = app.getByRole('form', { name: 'Print quote' })
    await quote.getByLabel('Posters price').fill('14.50')
    await quote.getByLabel('Posters quantity').fill('3')
    assert.equal(await quote.locator('.cart-summary strong').textContent(), '$58.50')
    await app.getByRole('button', { name: 'Two-way binding', exact: true }).click()
    await app.getByRole('link', { name: 'Try 1,000 fields' }).click()
    await app.waitForURL(origin + 'playground/grid.html')
    await app.locator('form').waitFor()
    assert.deepEqual(errors, [])
    console.log(
      'Documentation navigation, mobile widths, script-free guides and bundled playground OK',
    )
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
