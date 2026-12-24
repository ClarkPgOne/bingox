import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'
import { build, preview } from 'vite'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'bingox-warehouse-'))
const root = join(scratch, 'warehouse')
const modules = join(root, 'node_modules')

function install() {
  const packages = ['bingox', 'create-bingox'].map((name) =>
    resolve('dist/development/npm', version, name + '-' + version + '.tgz'),
  )
  writeFileSync(join(scratch, 'package.json'), '{"private":true,"type":"module"}')
  const run = (cmd, args, cwd = scratch) => execFileSync(cmd, args, { cwd, stdio: 'inherit' })
  run('npm', [
    'install',
    '--offline',
    '--ignore-scripts',
    '--no-fund',
    '--no-audit',
    '--cache',
    join(scratch, 'cache'),
    ...packages,
  ])
  run(process.execPath, ['node_modules/create-bingox/index.mjs', 'warehouse'])
  cpSync('tests/fixtures/application', join(root, 'src'), { recursive: true })

  // Consume the installed runtime from the parent. Use the generated router, store
  // and plugin, linking only build tools from the locked workspace for offline use.
  mkdirSync(join(modules, '@bingox'), { recursive: true })
  for (const name of ['vite-plugin', 'router', 'store']) {
    symlinkSync(join(root, 'vendor', name), join(modules, '@bingox', name), 'dir')
  }
  symlinkSync(resolve('node_modules/vite'), join(modules, 'vite'), 'dir')
  symlinkSync(resolve('packages/compiler/node_modules/@babel'), join(modules, '@babel'), 'dir')
  run(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '--noEmit'], root)
}

async function bundle() {
  const { output } = await build({ root, logLevel: 'error' })
  const chunks = output.filter((part) => part.type === 'chunk')
  const entry = chunks.find((part) => part.isEntry)
  const editor = chunks.find(
    (part) => part.isDynamicEntry && part.facadeModuleId.endsWith('/Editor.tsx'),
  )
  assert.equal(chunks.length, 2, 'Expected just an entry and a lazy editor')
  assert.ok(entry && editor && entry.dynamicImports.includes(editor.fileName))
  assert.ok(!entry.imports.includes(editor.fileName), 'Editor must not load with the entry')
  // The installed runtime shares reactivity with optional aggregates. Rollup
  // can inline re-exports from the public entry into this private module.
  const runtime = Object.entries(entry.modules)
    .filter(([id]) => /\/node_modules\/bingox\/(index|shared-[\w-]+)\.js$/.test(id))
    .map(([, mod]) => mod)
  const retained = runtime.flatMap((mod) => mod.renderedExports)
  const removed = runtime.flatMap((mod) => mod.removedExports)
  assert.ok(retained.includes('mount'))
  for (const name of ['derived', 'computed']) {
    assert.ok(removed.includes(name) && !retained.includes(name), name + ' was not tree shaken')
  }
  for (const chunk of chunks)
    assert.ok(
      !Object.keys(chunk.modules).some((id) => /\/bingox\/(async|compute|memory)\.js$/.test(id)),
    )
  // Warehouse needs context immediately. Only Editor uses the slot, ref and
  // event bindings, even though both pages import from bingox/components.
  assert.ok(Object.keys(entry.modules).some((id) => id.endsWith('/bingox/components.js')))
  for (const name of ['forms', 'component-bindings']) {
    const module = '/bingox/' + name + '.js'
    assert.ok(
      !Object.keys(entry.modules).some((id) => id.endsWith(module)),
      name + ' loaded eagerly',
    )
    assert.ok(
      Object.keys(editor.modules).some((id) => id.endsWith(module)),
      name + ' missing from editor',
    )
  }
  for (const chunk of chunks) {
    for (const id of Object.keys(chunk.modules)) {
      if (!id.startsWith('\0'))
        assert.ok(id.startsWith(scratch + '/'), 'Unexpected workspace input: ' + id)
    }
  }
  const gzip = (chunk) => gzipSync(chunk.code, { level: 9 }).length
  const sizes = {
    entry: gzip(entry),
    editor: gzip(editor),
    total: chunks.reduce((sum, c) => sum + gzip(c), 0),
  }
  console.log('Application JS (gzip bytes)', sizes)
  // The fixture exercises the v1.6 nested router, route recovery and shared state.
  // Keep its application budget separate from the 4,608-byte browser core limit.
  assert.ok(sizes.entry <= 12.5 * 1024, 'Initial JavaScript exceeds 12.5 KiB gzip')
  assert.ok(sizes.editor <= 4 * 1024, 'Editor exceeds 4 KiB gzip')
  return { sizes, lazyPath: '/' + editor.fileName }
}

async function exercise(start) {
  const select = (selector) => document.querySelector(selector)
  const check = (ok, message) => {
    if (!ok) throw Error(message)
  }
  const frame = () => new Promise(requestAnimationFrame)
  async function open(button, target) {
    select(button).click()
    const until = performance.now() + 5000
    do {
      await frame()
      if (select(target)) return
    } while (performance.now() < until)
    throw Error('Missing ' + target + ' at ' + location.pathname)
  }
  function input(selector, value) {
    const field = select(selector)
    field.value = value
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  for (let i = start; i < start + 6; i++) {
    await open('#stock', 'ul')
    check(location.pathname === '/warehouse', 'Unexpected inventory URL')
    const product = select('li')
    check(select('ul').children.length === 2048 && product.textContent === 'SKU-0', 'Missing rows')
    check(select('h1').textContent === 'North', 'Old context leaked')
    select('#south').click()
    select('#reverse').click()
    await frame()
    check(select('li:last-child') === product, 'Keyed row lost identity')
    const shell = select('h1')
    await open('#edit', 'form')
    check(location.pathname === '/warehouse/17', 'Unexpected editor URL')
    check(shell === select('h1') && shell.textContent === 'South', 'Layout remounted')
    check(document.querySelectorAll('fieldset input').length === 128, 'Missing fields')
    check(select('#name').value === (i ? 'Item ' + i : 'Notebook'), 'Lost store edit')
    select('#clear').click()
    await frame()
    check(select('#name').value === '', 'Exposed method failed')
    const name = 'Item ' + (i + 1)
    input('#name', name)
    input('fieldset label:last-child input', name)
    window.ping()
    await frame()
    check(select('strong').textContent === 'South / 17 / ' + name, 'Slot or model stale')
    check(
      select('fieldset label:last-child small').textContent === name &&
        !select('small').textContent,
      'Field isolation',
    )
    select('#save').click()
    await open('#home', 'output')
    check(location.pathname === '/', 'Unexpected dashboard URL')
    check(select('output').textContent === name + ' / ' + (i + 1), 'Store not persisted')
    window.ping()
    await frame()
  }
  return window.audit
}

async function verify(engine, url, lazyPath) {
  const browser = await launchPinned(engine)
  try {
    const page = await browser.newPage()
    const errors = []
    let loads = 0
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === lazyPath) loads++
    })
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(url)
    await page.locator('output').waitFor()
    await page.locator('#denied').click()
    assert.equal(new URL(page.url()).pathname, '/')
    assert.equal(loads, 0, 'Editor loaded before navigation')
    const cdp = engine === chromium && (await page.context().newCDPSession(page))
    // Use extra rounds for heap profiling in Chromium. Limit rapid
    // replaceState calls in other engines to avoid navigation throttling.
    const cycles = cdp && process.argv.includes('--long') ? 120 : 30
    const samples = []
    let audit
    for (let start = 0; start < cycles; start += 6) {
      audit = await page.evaluate(exercise, start)
      const n = start + 6
      assert.deepEqual(audit, {
        layouts: n,
        rows: n * 2048,
        editors: n,
        cleanups: n * 2050,
        notifications: n * 2,
      })
      if (cdp) {
        await cdp.send('HeapProfiler.collectGarbage')
        const { usedSize } = await cdp.send('Runtime.getHeapUsage')
        const { nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters')
        samples.push({ cycles: n, usedSize, nodes, jsEventListeners })
      }
    }
    assert.equal(loads, 1, 'Expected exactly one lazy module request')
    assert.ok(
      await page.evaluate(() => {
        window.dispose()
        return !document.querySelector('#app').hasChildNodes()
      }),
    )
    assert.deepEqual(errors, [])
    console.log(engine.name(), audit, samples)
    if (cdp) {
      const first = samples[0]
      const last = samples.at(-1)
      assert.ok(last.usedSize - first.usedSize < 2 * 1024 * 1024, 'Heap growth exceeded 2 MiB')
      assert.ok(
        last.nodes - first.nodes < 128 && last.jsEventListeners - first.jsEventListeners < 32,
        'Detached controls or listeners',
      )
    }
    return { engine: engine.name(), version: browser.version(), loads, audit, samples }
  } finally {
    await browser.close()
  }
}

try {
  install()
  const { sizes, lazyPath } = await bundle()
  const server = await preview({
    root,
    configFile: false,
    logLevel: 'error',
    preview: { host: '127.0.0.1', port: 0 },
  })
  try {
    const results = []
    for (const engine of [chromium, firefox, webkit]) {
      results.push(await verify(engine, server.resolvedUrls.local[0], lazyPath))
    }
    mkdirSync('test-results', { recursive: true })
    writeFileSync(
      'test-results/application.json',
      JSON.stringify({ version, sizes, results }, null, 2) + '\n',
    )
  } finally {
    await server.close()
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
