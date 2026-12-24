import { checkAsyncIsland } from './check-async-island.mjs'
import { checkHydratedRows } from './check-hydrated-rows.mjs'
import { checkStreamBoundaries } from './check-stream-boundaries.mjs'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'
const production = process.argv.includes('--production')
const { start } = production
  ? await import('../examples/server/preview.mjs')
  : await import('../examples/server/dev.mjs')

const vite = await start(0)
try {
  const origin = vite.resolvedUrls.local[0]
  await mkdir('test-results', { recursive: true })
  if (production) {
    for (const route of [
      'src/boot.ts',
      'server/entry-server.mjs',
      'assets/%2e%2e%2Findex.html',
      '.vite/manifest.json',
    ]) {
      assert.equal((await fetch(origin + route)).status, 404, route)
    }
    assert.equal((await fetch(origin, { method: 'HEAD' })).status, 200)
    assert.equal((await fetch(origin, { method: 'POST' })).status, 405)
  }
  const snapshots = await Promise.all(
    ['clay', 'ink', 'unknown'].map(async (finish) => {
      const res = await fetch(origin + '?finish=' + finish)
      if (production) assert.equal(res.headers.get('transfer-encoding'), 'chunked')
      const html = await res.text()
      assert.equal(res.status, 200, html.slice(0, 600))
      return html
    }),
  )
  for (const [i, finish] of ['clay', 'ink', 'moss'].entries()) {
    const html = snapshots[i]
    assert.ok(html.includes('<header data-finish="' + finish + '">'))
    assert.ok(html.includes('<output aria-live="polite">$18</output>'))
    assert.doesNotMatch(html, /onclick|bingox\/server|\skey=/i)
  }
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await launchPinned(engine)
    try {
      await checkHydratedRows(browser)
      await checkAsyncIsland(browser)
      await checkStreamBoundaries(browser)
      const staticPage = await browser.newPage({
        javaScriptEnabled: false,
        viewport: { width: 320, height: 740 },
      })
      await staticPage.goto(origin)
      assert.equal(await staticPage.locator('h1').textContent(), 'Field Notes.')
      assert.equal(await staticPage.locator('output').textContent(), '$18')
      assert.equal(await staticPage.locator('button:disabled').count(), 2)
      await staticPage.getByText('Midnight ink', { exact: true }).click()
      await staticPage.waitForURL('**/?finish=ink')
      assert.equal(await staticPage.locator('header').getAttribute('data-finish'), 'ink')
      if (engine === chromium)
        await staticPage.screenshot({ path: 'test-results/server-mobile.png', fullPage: true })
      await staticPage.close()

      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
      page.setDefaultTimeout(6500)
      const errors = []
      const modules = []
      page.on('pageerror', (err) => errors.push(err.message))
      page.on('request', (req) => modules.push(new URL(req.url()).pathname))
      await page.goto(origin + '?finish=clay')
      const loads = () =>
        modules.filter((name) =>
          production ? /\/assets\/activate-[\w-]+\.js$/.test(name) : name.endsWith('/activate.tsx'),
        ).length
      await page.waitForLoadState('networkidle')
      assert.equal(loads(), 0)
      assert.ok(
        !modules.some(
          (name) => name.endsWith('/Quantity.tsx') || name.endsWith('/entry-server.tsx'),
        ),
      )
      const header = await page.locator('h1').elementHandle()
      const before = await page.locator('output').elementHandle()
      const plus = page.getByRole('button', { name: 'Add one' })
      const original = await plus.elementHandle()
      assert.ok(await plus.isDisabled())
      if (engine === chromium)
        await page.screenshot({ path: 'test-results/server.png', fullPage: true })
      await page.getByRole('link', { name: /Estimate a set/ }).click()
      await plus.click()
      assert.equal(await page.locator('output').textContent(), '$36')
      assert.equal(loads(), 1)
      assert.equal(await before.evaluate((node) => node === document.querySelector('output')), true)
      assert.ok(
        await original.evaluate(
          (node) => node === document.querySelector('[aria-label="Add one"]'),
        ),
      )
      assert.equal(await header.evaluate((node) => node === document.querySelector('h1')), true)
      await page.getByRole('button', { name: 'Remove one' }).click()
      assert.equal(await page.locator('output').textContent(), '$18')
      await page.setViewportSize({ width: 320, height: 740 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

      // Simulate editing static HTML before the module loads. One deliberately stale
      // sibling exercises local repair without losing the draft or the active selection.
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.goto(origin + '?finish=ink')
      const input = await page.locator('input[name="inscription"]').elementHandle()
      await input.evaluate((field) => {
        field.value = 'Draft'
        field.focus({ preventScroll: true })
        field.setSelectionRange(1, 4, 'backward')
        document.querySelector('.quantity strong').replaceWith(document.createElement('s'))
        document.getElementById('estimate').scrollIntoView()
      })
      await page.waitForFunction(() => !document.querySelector('[aria-label="Add one"]').disabled)
      assert.deepEqual(
        await input.evaluate((field) => [
          document.activeElement === field,
          field.value,
          field.selectionStart,
          field.selectionEnd,
        ]),
        [true, 'Draft', 1, 4],
      )
      assert.equal(await page.locator('.quantity strong').textContent(), '1')
      assert.equal(await page.locator('.quantity s').count(), 0)
      assert.equal(await page.locator('.inscription small').textContent(), '5 / 24')
      await page.locator('input[name="inscription"]').fill('Sample')
      assert.equal(await page.locator('.inscription small').textContent(), '6 / 24')
      assert.deepEqual(errors, [])
      console.log(
        engine.name() +
          ' server HTML, asynchronous components, progressive recovery, replay, navigation, hydration, keyed reorder, repair and form state OK',
      )
    } finally {
      await browser.close()
    }
  }
} finally {
  await vite.close()
}
