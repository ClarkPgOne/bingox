import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'
import { build, createServer } from 'vite'

// Keep the watcher filter local to the three fixture files. A save is a new
// revision even if it retries the same bytes or reverts to a previous source.
// Unrelated modules and unexpected content must reach Vite normally.
function fixtureUpdates() {
  const writes = new Map()
  const filtered = new EventEmitter()
  const counts = { saves: 0, notifications: 0, duplicates: 0, updates: 0 }
  return {
    counts,
    save(file, source) {
      writes.set(file, { source, delivered: false })
      counts.saves++
      writeFileSync(file, source)
    },
    plugin: {
      name: 'bingox-smoke-fixture-updates',
      enforce: 'pre',
      handleHotUpdate({ file }) {
        const revision = writes.get(file)
        if (!revision) return
        counts.notifications++
        if (readFileSync(file, 'utf8') !== revision.source) return
        if (revision.delivered) {
          counts.duplicates++
          filtered.emit(file)
          return []
        }
        revision.delivered = true
      },
    },
    async duplicate(server, file) {
      const seen = once(filtered, file, { signal: AbortSignal.timeout(10000) })
      server.watcher.emit('change', file)
      await seen
    },
  }
}

async function exercise(page, server, changes, file, source, panelFile, leafFile) {
  const { counts, save } = changes
  page.on('websocket', (socket) => {
    socket.on('framereceived', ({ payload }) => {
      if (
        typeof payload === 'string' &&
        payload.startsWith('{') &&
        JSON.parse(payload).type === 'update'
      )
        counts.updates++
    })
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.setDefaultTimeout(10000)
  await Promise.all([
    page.waitForEvent('console', (message) => message.text().includes('[vite] connected.')),
    page.goto(server.resolvedUrls.local[0]),
  ])
  const counter = page.getByRole('button', { name: /^Clicks:/ })
  const input = page.getByRole('textbox', { name: '', exact: true })
  const checkbox = page.getByRole('checkbox')
  const nested = page.getByRole('button', { name: /^Nested:/ })
  const repeated = page.getByRole('button', { name: /^Repeated:/ })
  const selection = () =>
    input.evaluate((node) => [
      node.ownerDocument.activeElement === node,
      node.selectionStart,
      node.selectionEnd,
      node.selectionDirection,
    ])
  await page.evaluate(() => {
    document.body.dataset.cleanups = '0'
  })
  await counter.click()
  await counter.click()
  await input.fill('Ada')
  await checkbox.check()
  await nested.click()
  await repeated.nth(1).click()
  assert.deepEqual(await repeated.allTextContents(), ['Repeated: 0', 'Repeated: 1'])
  await input.focus()
  await input.evaluate((node) => node.setSelectionRange(1, 3, 'backward'))

  async function check(count, cleanups, child = 1) {
    // Vite can dispose a module before the replacement finishes loading.
    // A same-source retry has no new heading to identify the fresh instance.
    await page.waitForFunction((n) => Number(document.body.dataset.mounts) >= n, cleanups + 1)
    assert.equal(await page.locator('body').getAttribute('data-cleanups'), String(cleanups))
    assert.deepEqual(
      await page.evaluate(() => {
        const { mounts, disposals } = document.body.dataset
        return [Number(mounts), Number(disposals)]
      }),
      [cleanups + 1, cleanups],
    )
    assert.equal(counts.updates, cleanups)
    assert.equal(counts.saves, cleanups)
    assert.equal(await counter.innerText(), 'Clicks: ' + count)
    assert.equal(
      await page.getByText(/^Double the count is/).innerText(),
      'Double the count is ' + count * 2,
    )
    assert.equal(await nested.innerText(), 'Nested: ' + child)
    assert.equal(await input.inputValue(), 'Ada')
    assert.ok(await checkbox.isChecked())
    if (cleanups > 0)
      assert.deepEqual(await repeated.allTextContents(), ['Repeated: 0', 'Repeated: 0'])
    assert.deepEqual(errors, [])
  }

  await check(2, 0)
  assert.deepEqual(await selection(), [true, 1, 3, 'backward'])
  source = source
    .replace('Hello, BingoX!', 'Edited heading')
    .replace('import { Editor, Repeated, Draft }', 'import { Editor as Profile, Repeated, Draft }')
    .replace('<Editor />', '<div><Profile /></div>')
  save(file, source)
  await page.getByRole('heading', { name: 'Edited heading' }).waitFor()
  await check(2, 1)
  assert.deepEqual(await selection(), [true, 1, 3, 'backward'])
  // A leaf edit must propagate through both importers. No full reload or stale module exports.
  let leaf = readFileSync(leafFile, 'utf8').replace('Leaf one', 'Leaf two')
  save(leafFile, leaf)
  await page.getByText('Leaf two', { exact: true }).waitFor()
  await check(2, 2)
  assert.deepEqual(await selection(), [true, 1, 3, 'backward'])

  const panel = readFileSync(panelFile, 'utf8').replace('Panel one', 'Panel two')
  save(panelFile, panel)
  await page.getByText('Panel two', { exact: true }).waitFor()
  await check(2, 3)
  assert.deepEqual(await selection(), [true, 1, 3, 'backward'])

  source = source
    .replace('Edited heading', 'Changed default')
    .replace('let count = 0', 'let count = 7')
  save(file, source)
  await page.getByRole('heading', { name: 'Changed default' }).waitFor()
  await changes.duplicate(server, file)
  await check(7, 4)
  assert.deepEqual(await selection(), [true, 1, 3, 'backward'])
  await counter.click()
  await check(8, 4)
  await nested.click()
  await check(8, 4, 2)

  // A changed child default resets only that slot. A second binding makes focus ambiguous.
  await input.focus()
  leaf = leaf
    .replace('Leaf two', 'Changed child default')
    .replace('let count = 0', 'let count = 9')
    .replace(
      '<input bind:value={name} />',
      '<input bind:value={name} /><input type="hidden" bind:value={name} />',
    )
  save(leafFile, leaf)
  await page.getByText('Changed child default', { exact: true }).waitFor()
  await check(8, 5, 9)
  assert.equal((await selection())[0], false)

  // State follows the keys of both the imported pair and the local pair through a reorder.
  const left = page.getByRole('textbox', { name: 'left', exact: true })
  const right = page.getByRole('textbox', { name: 'right', exact: true })
  const local = page.getByRole('button', { name: /^Local / })
  await left.fill('Apple')
  await local.nth(1).click()
  await right.fill('Berry')
  await right.evaluate((node) => node.setSelectionRange(1, 4, 'backward'))
  const initial = '<Draft key="left"/><Draft key="right"/><Counter key={1}/><Counter key={2}/>'
  const reordered = '<Counter key={2}/><Draft key="right"/><Counter key={1}/><Draft key="left"/>'
  const remaining = '<Counter key={1}/><Draft key="left"/>'
  source = source.replace('Changed default', 'Moved keys').replace(initial, reordered)
  save(file, source)
  await page.getByRole('heading', { name: 'Moved keys' }).waitFor()
  await check(8, 6, 9)
  assert.deepEqual(await local.allTextContents(), ['Local 2: 1', 'Local 1: 0'])
  assert.equal(await left.inputValue(), 'Apple')
  assert.equal(await right.inputValue(), 'Berry')
  assert.deepEqual(
    await right.evaluate((node) => [
      node.ownerDocument.activeElement === node,
      node.selectionStart,
      node.selectionEnd,
      node.selectionDirection,
    ]),
    [true, 1, 4, 'backward'],
  )

  // Returning an instance after an intervening edit starts it with a fresh value.
  source = source.replace('Moved keys', 'Removed keys').replace(reordered, remaining)
  save(file, source)
  await page.getByRole('heading', { name: 'Removed keys' }).waitFor()
  await check(8, 7, 9)
  assert.equal(await right.count(), 0)
  assert.equal(await left.inputValue(), 'Apple')
  source = source.replace('Removed keys', 'Added keys').replace(remaining, initial)
  save(file, source)
  await page.getByRole('heading', { name: 'Added keys' }).waitFor()
  await check(8, 8, 9)
  assert.deepEqual(await local.allTextContents(), ['Local 1: 0', 'Local 2: 0'])
  assert.equal(await left.inputValue(), 'Apple')
  assert.equal(await right.inputValue(), '')
  assert.equal(await right.evaluate((node) => node.ownerDocument.activeElement === node), false)

  // Toggle imported and nested local branches before an edit. Dormant controls
  // must neither retain drafts nor capture focus from the currently visible one.
  const shipping = page.getByRole('textbox', { name: 'shipping' })
  const billing = page.getByRole('textbox', { name: 'billing' })
  const first = page.getByRole('textbox', { name: 'first' })
  const second = page.getByRole('textbox', { name: 'second' })
  await shipping.fill('discarded')
  await checkbox.uncheck()
  await billing.fill('also discarded')
  await checkbox.check()
  assert.equal(await shipping.inputValue(), '')
  for (const label of ['first', 'second']) {
    await page.getByRole('button', { name: 'Toggle ' + label }).click()
  }
  await first.fill('one')
  await second.fill('two')
  await shipping.fill('fresh')
  await shipping.evaluate((node) => node.setSelectionRange(1, 3))
  source = source.replace('Added keys', 'Edited conditional branches')
  save(file, source)
  await page.getByRole('heading', { name: 'Edited conditional branches' }).waitFor()
  await changes.duplicate(server, file)
  await check(8, 9, 9)
  assert.equal(await first.inputValue(), 'one')
  assert.equal(await second.inputValue(), 'two')
  assert.equal(await shipping.inputValue(), 'fresh')
  assert.deepEqual(
    await shipping.evaluate((node) => [
      node.ownerDocument.activeElement === node,
      node.selectionStart,
      node.selectionEnd,
    ]),
    [true, 1, 3],
  )
  await checkbox.uncheck()
  assert.equal(await billing.inputValue(), '')

  // The imported For row and recursive child each have a stable parent path.
  // Change both orders in one real module update, preserving the focused draft.
  await checkbox.check()
  const north = page.getByRole('textbox', { name: 'Row north' })
  const south = page.getByRole('textbox', { name: 'Row south' })
  const a = page.getByRole('textbox', { name: 'Outline left' })
  const b = page.getByRole('textbox', { name: 'Outline right' })
  await north.fill('tundra')
  await south.fill('desert')
  await a.fill('west')
  await b.fill('east')
  await b.evaluate((node) => node.setSelectionRange(1, 3, 'backward'))
  const beforeReorder = source
  source = source
    .replace('Edited conditional branches', 'Moved list and tree')
    .replace("['north', 'south']", "['south', 'north']")
    .replace("[{id: 'left'}, {id: 'right'}]", "[{id: 'right'}, {id: 'left'}]")
  save(file, source)
  await page.getByRole('heading', { name: 'Moved list and tree' }).waitFor()
  await check(8, 10, 9)
  assert.deepEqual(
    await page.locator('[aria-label^="Row "]').evaluateAll((nodes) => nodes.map((n) => n.value)),
    ['desert', 'tundra'],
  )
  assert.deepEqual(
    await page
      .locator('[aria-label^="Outline "]')
      .evaluateAll((nodes) => nodes.map((n) => n.value)),
    ['', 'east', 'west'],
  )
  assert.deepEqual(
    await b.evaluate((node) => [
      node.ownerDocument.activeElement === node,
      node.selectionStart,
      node.selectionEnd,
      node.selectionDirection,
    ]),
    [true, 1, 3, 'backward'],
  )
  // A revert and an explicit same-source retry must each reach the browser.
  save(file, beforeReorder)
  await page.getByRole('heading', { name: 'Edited conditional branches' }).waitFor()
  await check(8, 11, 9)
  save(file, source)
  await page.getByRole('heading', { name: 'Moved list and tree' }).waitFor()
  await check(8, 12, 9)
  save(file, source)
  await check(8, 13, 9)
  assert.ok(counts.duplicates >= 2)
  assert.equal(counts.notifications, counts.saves + counts.duplicates)
}

// Vite excludes test-results from its file watcher.
mkdirSync('dist', { recursive: true })
const temp = mkdtempSync(resolve('dist/hot-'))
const root = join(temp, 'starter')
try {
  execFileSync(process.execPath, ['packages/create-bingox/index.mjs', root])
  // Use the starter's portable packages and the compiler's installed Babel dependencies offline.
  for (const pkg of ['core', 'router', 'store', 'vite-plugin']) {
    const name = pkg === 'core' ? 'bingox' : '@bingox/' + pkg
    cpSync(join(root, 'vendor', pkg), join(root, 'node_modules', name), { recursive: true })
  }
  symlinkSync(
    resolve('packages/compiler/node_modules/@babel'),
    join(root, 'node_modules/@babel'),
    'junction',
  )
  const file = join(root, 'src/main.tsx')
  const panelFile = join(root, 'src/Panel.tsx')
  const leafFile = join(root, 'src/Field.jsx')
  const configFile = join(root, 'tsconfig.json')
  const config = JSON.parse(readFileSync(configFile, 'utf8'))
  config.compilerOptions.allowJs = true
  writeFileSync(configFile, JSON.stringify(config))
  writeFileSync(
    panelFile,
    `import Field from './Field'
export function Editor() {
  return <div><p>Panel one</p><Field /></div>
}
export function Draft(props: { key: string }) {
  let text = ''
  return <input aria-label={props.key} bind:value={text} />
}
export function Branch(props: { key: string }) {
  let detail = ''
  return <input aria-label={props.key} bind:committed={detail} />
}
export function RowDraft(props: { key: string; label: string }) {
  let draft = ''
  return <input aria-label={'Row ' + props.label} bind:value={draft}/>
}
export function Repeated() {
  let count = 0
  return <button onClick={() => count++}>Repeated: {count}</button>
}
`,
  )
  writeFileSync(
    leafFile,
    `export default function Field() {
  let name = ''
  let count = 0
  return (
    <section>
      <p>Leaf one</p>
      <input bind:value={name} />
      <button onClick={() => count++}>Nested: {count}</button>
    </section>
  )
}
`,
  )
  const source = readFileSync(file, 'utf8')
    .replace(
      'function App()',
      `import { onMounted } from 'bingox/components'
import { Editor, Repeated, Draft } from './Panel'
import { Branch, RowDraft } from './Panel'
type Item = { id: string; children?: Item[] }
function Outline(props: { key: string; item: Item }): JSX.Element {
  let draft = ''
  return <section>
    <input aria-label={'Outline ' + props.item.id} bind:value={draft}/>
    {props.item.children && props.item.children.map(child => <Outline key={child.id} item={child}/>)}
  </section>
}
function Conditional(props: { key: string }) {
  let open = false
  return <div>
    <button onClick={() => open = !open}>Toggle {props.key}</button>
    {open && <LocalDraft key="draft" label={props.key} />}
  </div>
}
function LocalDraft(props: { key: string; label: string }) {
  let detail = ''
  return <input aria-label={props.label} bind:value={detail} />
}
function Counter(props: { key: number }) {
  let score = 0
  return <button onClick={() => score++}>Local {props.key}: {score}</button>
}
function App()`,
    )
    .replace('{ mount }', '{ mount, For, onCleanup }')
    .replace(
      'let count = 0',
      `let count = 0
  let enabled = false
  onMounted(() => {
    const data = document.body.dataset
    if (Number(data.mounts ?? 0) !== Number(data.disposals ?? 0))
      throw Error('Previous mount still active')
    data.mounts = String(Number(data.mounts ?? 0) + 1)
    data.disposals ??= '0'
    return () => {
      data.disposals = String(Number(data.disposals) + 1)
    }
  })
  onCleanup(() => {
    const data = document.body.dataset
    data.cleanups = String(Number(data.cleanups) + 1)
  })`,
    )
    .replace(
      '</h1>',
      `</h1>
      <Editor />
      <For each={['north', 'south']} by={id=>id}>{id=>
        <div>{enabled && <section>{enabled ? <RowDraft key="draft" label={id()}/> : null}</section>}</div>
      }</For>
      <Outline key="root" item={{id:'root', children:[{id: 'left'}, {id: 'right'}]}}/>
      <Repeated /><Repeated />
      {enabled ? <Branch key="shipping" /> : <Branch key="billing" />}
      <Conditional key="first" /><Conditional key="second" />
      <Draft key="left"/><Draft key="right"/><Counter key={1}/><Counter key={2}/>
      <input type="checkbox" bind:checked={enabled} />`,
    )
  writeFileSync(file, source)

  const changes = fixtureUpdates()
  const server = await createServer({
    plugins: [changes.plugin],
    root,
    logLevel: 'error',
    server: {
      host: '127.0.0.1',
      port: 0,
      // The watcher suppresses repeat changes to one path within 50 ms. On fast Linux
      // runners the next edit can arrive during that window even after the DOM updated.
      // Deliver each finished write separately while still exercising real Vite HMR.
      watch: { awaitWriteFinish: { stabilityThreshold: 75, pollInterval: 10 } },
    },
    optimizeDeps: { noDiscovery: true, include: [] },
  })
  let browser
  try {
    await server.listen()
    browser = await launchPinned(chromium)
    await exercise(await browser.newPage(), server, changes, file, source, panelFile, leafFile)
  } finally {
    console.log('Fixture HMR', JSON.stringify(changes.counts))
    await Promise.all([browser?.close(), server.close()])
  }

  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
  execFileSync(process.execPath, [tsc, '--noEmit'], { cwd: root, stdio: 'inherit' })
  process.env.NODE_ENV = 'production'
  const result = await build({ root, logLevel: 'error', build: { write: false, minify: false } })
  const code = result.output
    .filter((item) => item.type === 'chunk')
    .map((item) => item.code)
    .join('\n')
  assert.match(code, /Changed child default/)
  assert.doesNotMatch(
    code,
    /import\.meta\.hot|@vite\/client|bg_restore|bg_control|bg_slots|bg_context|bg_mapRows|bg_forRows|virtual:bingo|data\.bingo/,
  )
  console.log(
    'Cross-module, keyed, nested and recursive updates, selection, cleanup, type checking and production build passed.',
  )
} finally {
  rmSync(temp, { recursive: true, force: true })
}
