import assert from 'node:assert/strict'
import { cpSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, firefox, webkit } from 'playwright'
import { createServer } from 'vite'
import { launchPinned } from './pinned-browsers.mjs'
import { json, run, runtime, version } from './ecosystem.mjs'

async function exercise(engine, url) {
  const browser = await launchPinned(engine)
  try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(10000)
    await page.goto(url)
    const a = page.getByLabel('A', { exact: true })
    const b = page.getByLabel('B', { exact: true })
    const save = page.getByRole('button', { name: 'Save', exact: true })
    await page.locator('output[lang=en]').waitFor({ state: 'attached' })
    await a.fill('1.5')
    await b.fill('2')
    await page.reload()
    assert.equal(await a.inputValue(), '1.5')
    assert.equal(await b.inputValue(), '2')
    await save.click()
    await page.getByText('Invalid quantity', { exact: true }).waitFor()
    await a.fill('3')
    await save.click()
    await page.getByText('Sent 3 + 2', { exact: true }).waitFor()
    assert.equal(await a.inputValue(), '4')
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

export async function checkOrders(ui, archive) {
  const plugin = await import(pathToFileURL(join(ui, 'vendor/vite-plugin/index.js')))
  for (const linked of [true, false]) {
    const layout = linked ? 'linked' : 'installed'
    const root = join(ui, 'consumer-' + layout)
    mkdirSync(root)
    cpSync('tests/fixtures/ui-orders/main.jsx', join(root, 'main.jsx'))
    writeFileSync(
      join(root, 'index.html'),
      '<div id="app"></div><script type="module" src="/main.jsx"></script>',
    )
    const dependencies = {
      bingox: linked ? 'file:vendor/core' : 'file:' + runtime,
      '@bingox/store': 'file:vendor/store',
      '@bingox/ui': 'file:' + archive,
    }
    for (const module of ['core', 'store'])
      cpSync(join(ui, 'vendor', module), join(root, 'vendor', module), { recursive: true })
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ name: 'order-consumer', private: true, type: 'module', dependencies }),
    )
    run(
      root,
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-fund',
      '--no-audit',
      '--cache',
      join(root, '.cache'),
    )
    assert.equal(lstatSync(join(root, 'node_modules/bingox')).isSymbolicLink(), linked)
    assert.equal(json(join(root, 'node_modules/bingox/package.json')).version, version)
    assert.equal(
      json(join(root, 'node_modules/@bingox/ui/package.json')).version,
      json(join(ui, 'package.json')).version,
    )
    const server = await createServer({
      root,
      configFile: false,
      plugins: [plugin.default()],
      server: { host: '127.0.0.1', port: 0 },
    })
    try {
      await server.listen()
      for (const engine of [chromium, firefox, webkit]) {
        await exercise(engine, server.resolvedUrls.local[0])
        console.log(layout, engine.name(), 'UI provider, draft recovery and order snapshot passed')
      }
    } finally {
      await server.close()
    }
  }
}
