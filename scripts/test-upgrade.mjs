import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'
import { baselines, consumersThrough } from './upgrade-baselines.mjs'

const sha512 = (bytes) => createHash('sha512').update(bytes).digest('base64')
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const { version } = json('package.json')
const scratch = mkdtempSync(join(tmpdir(), 'bingox-upgrade-'))
const candidate = resolve('dist/development/npm', version)
const starterPackages = ['bingox', '@bingox/router', '@bingox/store', '@bingox/vite-plugin']
const linkMode = (copies) => (copies ? '--install-links' : '--no-install-links')
const install = (cwd, ...files) =>
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', ...files], {
    cwd,
    stdio: 'inherit',
  })

const reinstall = (cwd, ...flags) =>
  execFileSync(
    'npm',
    ['ci', ...flags, '--offline', '--no-audit', '--no-fund', '--ignore-scripts'],
    {
      cwd,
      stdio: 'inherit',
    },
  )

// Save the application revision, leaving the installed candidate in place for npm ci to replace.
function snapshot(dir) {
  const saved = dir + '-original'
  const files = readdirSync(dir).filter((file) => file !== 'node_modules' && file !== 'dist')
  mkdirSync(saved)
  for (const file of files) cpSync(join(dir, file), join(saved, file), { recursive: true })
  return () => {
    for (const file of files) {
      rmSync(join(dir, file), { recursive: true })
      cpSync(join(saved, file), join(dir, file), { recursive: true })
    }
  }
}

async function baseline(previous, name) {
  const file = name + '-' + previous + '.tgz'
  let bytes
  if (process.env.BINGOX_BASELINE_DIR) {
    bytes = readFileSync(join(process.env.BINGOX_BASELINE_DIR, file))
  } else {
    const response = await fetch('https://registry.npmjs.org/' + name + '/-/' + file, {
      signal: AbortSignal.timeout(30000),
    })
    assert.ok(response.ok, file + ' HTTP ' + response.status)
    bytes = Buffer.from(await response.arrayBuffer())
  }
  assert.equal(sha512(bytes), baselines[previous].integrity[name], file)
  writeFileSync(join(scratch, file), bytes)
}

function testRuntime(root, previous, stage) {
  const upgrading = stage === 'upgrade'
  const runtime = join(root, 'runtime')
  const dir = upgrading ? candidate : scratch
  const expected = upgrading ? version : previous
  const names = Object.keys(baselines[previous].integrity)
  const file = (name) => join(dir, name + '-' + expected + '.tgz')
  if (stage !== 'rollback') install(runtime, '--offline', ...names.map(file))
  if (stage !== 'baseline') reinstall(runtime)
  execFileSync('npm', ['ls', ...names], { cwd: runtime, stdio: 'inherit' })
  const lock = json(join(runtime, 'package-lock.json')).packages
  for (const name of names) {
    const path = 'node_modules/' + name
    assert.equal(json(join(runtime, path, 'package.json')).version, expected)
    // A checkout can still have the published version number. Check the actual tarball.
    assert.equal(lock[path].integrity, 'sha512-' + sha512(readFileSync(file(name))), name)
  }
  const run = (fixture) =>
    execFileSync(process.execPath, [fixture], { cwd: runtime, stdio: 'inherit' })
  for (const consumer of consumersThrough(previous)) run(consumer.runtime)
  if (stage === 'rollback') {
    console.log(`Restored ${previous} runtime and verified the original consumers`)
    return
  }
  const cli = join(runtime, 'node_modules/create-bingox/index.mjs')
  execFileSync(process.execPath, [cli, upgrading ? 'fresh' : 'app'], { cwd: root })
}

async function checkBrowser(engine, live, dir, components) {
  const browser = await launchPinned(engine)
  try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(7500)
    await page.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/') return route.fulfill({ path: join(dir, 'dist/index.html') })
      if (!/^\/assets\/[\w.-]+\.(js|css)$/.test(path)) return route.abort()
      return route.fulfill({ path: join(dir, 'dist', path) })
    })
    await page.goto('http://127.0.0.1/#/')
    const click = (name) => page.getByRole('button', { name, exact: true }).click()
    const expectText = (text) => page.getByText(text, { exact: true }).waitFor()
    await click('Clicks: 0')
    await expectText('Double the count is 2')
    await click('Reset')
    await expectText('Double the count is 0')
    await expectText('Guest owes 5')
    await expectText('Reminder: Guest owes 5')
    await expectText('Seats: 2')
    await page.getByLabel('Customer').fill('Ada')
    await click('Apply')
    await click('Add unit')
    await expectText('Ada owes 10')
    assert.equal(await page.locator('output').getAttribute('data-initial'), 'Guest owes 5')
    // Only destructured reads change. Explicit setup reads and props.text stay consistent.
    await expectText(live ? 'Reminder: Ada owes 10' : 'Reminder: Guest owes 5')
    await expectText(live ? 'Seats: 4' : 'Seats: 2')
    const paper = await page.getByText('Paper', { exact: true }).elementHandle()
    await click('Reverse')
    assert.deepEqual(await page.locator('li').allTextContents(), ['Ink', 'Paper'])
    assert.ok(await paper.evaluate((node) => node === document.querySelector('li:last-child')))
    await expectText('All orders')
    await click('Details')
    await expectText('Order 42 for Ada')
    await click('Back')
    await expectText('All orders')
    if (components.includes('Invoice')) {
      await expectText('Standard rate: 9')
      await expectText('Invoice total: 5')
      await click('Increase quantity')
      await expectText('Invoice total: 10')
      await click('Discount')
      await expectText('Invoice total: 8')
      await click('Increase quantity')
      await expectText('Retry Error: Limit exceeded')
      await click('Reset quantity')
      await expectText('Quantity: 1')
      await click('Retry Error: Limit exceeded')
      await expectText('Invoice total: 4')
      await expectText('Standard rate: 9')
    }
    if (components.includes('Quote')) {
      await expectText('Quote total: 275')
      await page.getByLabel('Quote search').fill('paper')
      await page.waitForFunction(() => location.hash === '#/?item=paper')
      const units = page.getByLabel('Quote units')
      const note = page.getByLabel('Quote note')
      await units.fill('5')
      assert.equal(await units.evaluate((input) => input.checkValidity()), false)
      await click('Save quote')
      await expectText('Saved quote: none')
      await units.fill('2')
      await page.getByLabel('Quote price').fill('3.25')
      await expectText('Quote total: 725')
      await note.fill('Ready')
      // Submit while focused to exercise the debounce flush rather than blur.
      await note.evaluate((input) => input.form.requestSubmit())
      await expectText('Saved quote: Ready / 725')
      await click('Switch quote account')
      await expectText('Quote total: 275')
      assert.equal(await note.inputValue(), '')
      await click('Switch quote account')
      await expectText('Quote total: 725')
      assert.equal(await note.inputValue(), 'Ready')
    }
    if (components.includes('Editor')) {
      const note = page.getByLabel('Editor note')
      await expectText('Editor: clean')
      await note.fill('Accepted')
      await expectText('Editor: edited')
      await click('Accept note')
      await expectText('Editor: clean')
      await note.fill('Later')
      await expectText('Editor: edited')
      await click('Discard note')
      await expectText('Editor: clean')
      assert.equal(await note.inputValue(), 'Accepted')
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

function verifyInstall(dir, expected, copiedPackages) {
  execFileSync('npm', ['ls', linkMode(copiedPackages), ...starterPackages], {
    cwd: dir,
    stdio: 'inherit',
  })
  const lock = json(join(dir, 'package-lock.json')).packages
  const manifest = json(join(dir, 'package.json'))
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies }
  for (const name of starterPackages) {
    const dependency = dependencies[name]
    assert.match(dependency, /^file:vendor\//)
    const path = 'node_modules/' + name
    const entry = lock[path]
    const vendor = dependency.slice('file:'.length)
    assert.equal(Boolean(entry.link), !copiedPackages, name + ' lock layout')
    assert.equal(entry.resolved, copiedPackages ? dependency : vendor, name + ' source')
    assert.equal((entry.link ? lock[vendor] : entry).version, expected, name + ' lock version')
    assert.equal(
      json(join(dir, path, 'package.json')).version,
      expected,
      name + ' installed version',
    )
    if (copiedPackages) {
      // A file: dependency may be cached with the right version but stale implementation.
      const source = join(dir, vendor)
      for (const file of readdirSync(source, { recursive: true })) {
        if (!/\.(js|d\.ts|css)$/.test(file)) continue
        assert.ok(
          readFileSync(join(dir, path, file)).equals(readFileSync(join(source, file))),
          name + ' stale copy of ' + file,
        )
      }
    }
  }
}

// A new third-party dependency can invalidate the replacement before a single
// vendor file is touched. Exercise the portable CLI and npm's real lock format.
function checkWidgetConflict(root, previous, copies, group) {
  const project = join(root, group + (copies ? '-copied' : '-linked'))
  const mode = linkMode(copies)
  const cli = join(root, 'runtime/node_modules/create-bingox/index.mjs')
  const source = join(root, copies ? 'copied' : 'app')
  mkdirSync(project)
  cpSync(join(source, 'vendor'), join(project, 'vendor'), { recursive: true })
  const app = json(join(source, 'package.json'))
  app.dependencies['order-widget'] = 'file:widget'
  writeFileSync(join(project, 'package.json'), JSON.stringify(app))
  mkdirSync(join(project, 'widget'))
  writeFileSync(
    join(project, 'widget/package.json'),
    JSON.stringify({
      name: 'order-widget',
      version: '1.0.0',
      [group]: { bingox: previous },
    }),
  )
  install(project, '--offline', mode)
  verifyInstall(project, previous, copies)
  const checkGraph = () =>
    execFileSync('npm', ['ls', mode, 'bingox', '--all'], { cwd: project, stdio: 'inherit' })
  checkGraph()
  const files = [
    'package.json',
    'package-lock.json',
    'node_modules/.package-lock.json',
    'widget/package.json',
    'vendor/core/index.js',
    'node_modules/bingox/index.js',
  ]
  const before = files.map((file) => readFileSync(join(project, file)))
  for (const args of [['doctor'], ['upgrade', '--dry-run'], ['upgrade', '--apply']]) {
    const result = spawnSync(process.execPath, [cli, ...args, project, '--json'], {
      cwd: root,
      encoding: 'utf8',
    })
    assert.equal(result.status, 1, result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(report.applied, false)
    assert.ok(
      report.issues.some(
        (issue) => issue.includes('order-widget') && issue.includes('bingox@' + previous),
      ),
      result.stdout,
    )
    for (const [index, file] of files.entries())
      assert.deepEqual(readFileSync(join(project, file)), before[index])
  }
  checkGraph()
  reinstall(project, mode)
  verifyInstall(project, previous, copies)
  checkGraph()
  console.log('Rejected incompatible widget ' + group + ' before changes, install-links=' + copies)
}

// Exercise the maintenance command on the original project for each published starter.
function upgradeStarter(root, dir, previous, copies) {
  const cli = join(root, 'runtime/node_modules/create-bingox/index.mjs')
  const inspect = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args, dir, '--json'], {
        cwd: root,
        encoding: 'utf8',
      }),
    )
  const diagnosis = inspect('doctor')
  assert.deepEqual(diagnosis.issues, [])
  assert.equal(diagnosis.mode, copies ? 'copied' : 'linked')
  assert.equal(diagnosis.target, version)
  const preview = inspect('upgrade', '--dry-run')
  assert.equal(preview.applied, false)
  assert.deepEqual(preview.changes, diagnosis.changes)
  verifyInstall(dir, previous, copies)
  const applied = inspect('upgrade', '--apply')
  assert.equal(applied.applied, true)
  assert.deepEqual(applied.changes, preview.changes)
  assert.deepEqual(inspect('doctor').changes, [])
}

async function buildApp(root, previous, components, upgrading) {
  const expected = upgrading ? version : previous
  for (const copies of [false, true]) {
    const dir = join(root, copies ? 'copied' : 'app')
    const mode = linkMode(copies)
    const restore = upgrading && snapshot(dir)
    // Every generation uses the same path as an end user. No manual copy or
    // install may silently repair the CLI's lockfile before verification.
    if (upgrading) {
      if (previous === '1.2.0' || previous === '1.3.0') {
        for (const group of ['peerDependencies', 'dependencies', 'optionalDependencies'])
          checkWidgetConflict(root, previous, copies, group)
      }
      upgradeStarter(root, dir, previous, copies)
    } else install(dir, '--prefer-offline', mode)
    verifyInstall(dir, expected, copies)
    if (upgrading) {
      // Only older starters need an extra check for the form entry introduced in 1.3.
      if (!components.includes('Editor'))
        writeFileSync(join(dir, 'src/candidate.ts'), "export { createForm } from 'bingox/forms'\n")
      reinstall(dir, mode)
      verifyInstall(dir, expected, copies)
    }
    const build = () => execFileSync('npm', ['run', 'build'], { cwd: dir, stdio: 'inherit' })
    const verify = async (stage, live) => {
      build()
      for (const engine of [chromium, firefox, webkit])
        await checkBrowser(engine, live, dir, components)
      console.log(
        `Verified ${previous} starter ${stage} in Chromium, Firefox and WebKit, reactiveProps=${live}, install-links=${copies}`,
      )
    }
    async function verifyModes(stage, supportsLive) {
      await verify(stage, supportsLive)
      if (!supportsLive) return
      // Preserve the original source and build configuration for rollback.
      const config = join(dir, 'vite.config.ts')
      const original = readFileSync(config, 'utf8')
      assert.ok(original.includes('hot: true'))
      writeFileSync(config, original.replace('hot: true', 'hot: true, reactiveProps: false'))
      await verify(stage, false)
      writeFileSync(config, original)
    }
    const live = components.includes('Invoice')
    await verifyModes(upgrading ? 'after upgrade to ' + version : 'as published', upgrading || live)
    if (restore) {
      restore()
      reinstall(dir, mode)
      verifyInstall(dir, previous, copies)
      await verifyModes('after rollback', live)
      console.log(`Restored and rebuilt ${previous} starter, install-links=${copies}`)
    }
  }
}

async function upgrade(previous) {
  await Promise.all(
    Object.keys(baselines[previous].integrity).map((name) => baseline(previous, name)),
  )
  execFileSync(
    process.execPath,
    ['scripts/verify-api.mjs', '--baseline=' + scratch, '--version=' + previous],
    {
      stdio: 'inherit',
    },
  )
  const root = join(scratch, previous)
  const runtime = join(root, 'runtime')
  mkdirSync(runtime, { recursive: true })
  writeFileSync(join(runtime, 'package.json'), '{"private":true,"type":"module"}')
  const fixture = (file) => join('tests/fixtures/upgrade', file)
  const consumers = consumersThrough(previous)
  for (const entry of consumers) copyFileSync(fixture(entry.runtime), join(runtime, entry.runtime))
  testRuntime(root, previous, 'baseline')

  // Extend the actual published starter once, then keep its sources during the upgrade.
  const app = join(root, 'app')
  const main = join(app, 'src/main.tsx')
  const components = consumers.map(({ component }) => component)
  let source = readFileSync(main, 'utf8')
  for (const name of components) {
    copyFileSync(fixture(name + '.tsx'), join(app, 'src', name + '.tsx'))
    source =
      `import { ${name} } from './${name}'\n` + source.replace('</main>', `<${name} /></main>`)
  }
  writeFileSync(main, source)
  cpSync(app, join(root, 'copied'), { recursive: true })
  await buildApp(root, previous, components, false)

  const restoreRuntime = snapshot(runtime)
  if (!components.includes('Editor'))
    appendFileSync(join(runtime, 'consumer.mjs'), "\nimport { createForm } from 'bingox/forms'\n")
  testRuntime(root, previous, 'upgrade')
  await buildApp(root, previous, components, true)
  restoreRuntime()
  testRuntime(root, previous, 'rollback')
}

try {
  for (const previous of Object.keys(baselines)) await upgrade(previous)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
