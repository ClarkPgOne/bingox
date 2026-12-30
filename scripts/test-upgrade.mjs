import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'
import { restoreArchive } from './baseline-archive.mjs'
import { baselines, consumersThrough } from './upgrade-baselines.mjs'

const sha512 = (bytes) => createHash('sha512').update(bytes).digest('base64')
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const { version } = json('package.json')
const {
  values: { from },
} = parseArgs({ options: { from: { type: 'string' } } })
if (from !== undefined && !Object.hasOwn(baselines, from))
  throw Error('Unknown upgrade baseline: ' + from)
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

// Compare bytes and link targets without walking npm's unrelated dependency tree.
function inventory(dir, includeInstall = false) {
  const result = {}
  function visit(file) {
    const path = join(dir, file)
    const entry = lstatSync(path)
    if (entry.isDirectory()) {
      result[file] = null
      for (const child of readdirSync(path)) visit(file + '/' + child)
    } else result[file] = entry.isSymbolicLink() ? readlinkSync(path) : sha512(readFileSync(path))
  }
  for (const file of readdirSync(dir)) if (file !== 'node_modules' && file !== 'dist') visit(file)
  if (includeInstall) {
    visit('node_modules/.package-lock.json')
    for (const name of starterPackages) visit('node_modules/' + name)
    if (result.widget !== undefined) visit('node_modules/order-widget')
    if (result['archive-widget'] !== undefined) visit('node_modules/archive-widget')
  }
  return result
}

// Save the application revision, leaving the installed candidate in place for npm ci to replace.
function snapshot(dir) {
  const original = inventory(dir)
  const saved = dir + '-original'
  const files = readdirSync(dir).filter((file) => file !== 'node_modules' && file !== 'dist')
  mkdirSync(saved)
  for (const file of files) cpSync(join(dir, file), join(saved, file), { recursive: true })
  return () => {
    for (const file of files) {
      rmSync(join(dir, file), { recursive: true })
      cpSync(join(saved, file), join(dir, file), { recursive: true })
    }
    assert.deepEqual(inventory(dir), original, 'Rollback did not restore ' + dir)
  }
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
  if (!upgrading && baselines[previous].large) {
    execFileSync(process.execPath, [cli, 'large', '--template', 'large'], { cwd: root })
    // A real widget may support both releases. Its peers and lock entries must survive.
    const large = join(root, 'large')
    addWidget(large, 'peerDependencies', previous + ' || ' + version)
    if (baselines[previous].archives) addWidget(large, 'archive', previous + ' || ' + version)
    // Dashboard is shared by the main and admin entries.
    for (const name of ['Recovery', 'OrderNote']) {
      if (!consumersThrough(previous).some(({ component }) => component === name)) continue
      const folder = join(large, 'src/features/dashboard')
      const dashboard = join(folder, 'Dashboard.tsx')
      copyFileSync('tests/fixtures/upgrade/' + name + '.tsx', join(folder, name + '.tsx'))
      writeFileSync(
        dashboard,
        `import { ${name} } from './${name}'\n` +
          readFileSync(dashboard, 'utf8').replace('</Section>', `<${name} /></Section>`),
      )
    }
    cpSync(large, join(root, 'large-copied'), { recursive: true })
  }
}

async function checkBrowser(engine, live, dir, components, large) {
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
    if (components.includes('RouteCache')) {
      await expectText('Cache: empty')
      await click('Load route data')
      await expectText('Cache: ready')
      await click('Invalidate route data')
      await expectText('Cache: empty')
    }
    if (components.includes('DraftDiscard')) {
      const field = page.getByLabel('Raw draft', { exact: true })
      const reopen = async () => {
        await click('Toggle raw draft')
        await field.waitFor({ state: 'detached' })
        await click('Toggle raw draft')
      }
      await field.fill('restored')
      await reopen()
      assert.equal(await field.inputValue(), 'restored')
      await click('Discard raw draft')
      await expectText('Raw field: clean')
      await click('Reset raw draft')
      assert.equal(await field.inputValue(), 'base')
      await reopen()
      assert.equal(await field.inputValue(), 'base')
    }
    const checkSharedFixtures = async () => {
      if (components.includes('OrderNote')) {
        const field = page.getByLabel('Order note', { exact: true })
        await page.locator('input[name=note][data-mounted=yes]').waitFor()
        await field.fill('priority')
        await expectText('Accepted note: PRIORITY')
        assert.equal(await field.inputValue(), 'PRIORITY')
        await click('Toggle note')
        await field.waitFor({ state: 'detached' })
        await click('Toggle note')
        await page.locator('input[name=note][data-mounted=yes]').waitFor()
        assert.equal(await field.inputValue(), 'PRIORITY')
      }
      if (!components.includes('Recovery')) return
      await expectText('Recovery caption: idle')
      await click('Recover invoice')
      await expectText('Recovery: ready')
      await expectText('Recovery caption: ' + (live ? 'ready' : 'idle'))
    }
    await checkSharedFixtures()
    if (large) {
      await page.unrouteAll()
      await page.route('**/*', (route) => {
        const path = new URL(route.request().url()).pathname
        if (!/^\/((admin|index)\.html|assets\/[\w.-]+\.(js|css))$/.test(path)) return route.abort()
        return route.fulfill({ path: join(large, 'dist', path) })
      })
      for (const file of ['index.html', 'admin.html']) {
        await page.goto('http://127.0.0.1/' + file)
        await expectText('Dashboard')
        await expectText('Session: Ready to build')
        await checkSharedFixtures()
        assert.equal(await page.locator('h1').count(), file === 'index.html' ? 1 : 0)
      }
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

function addWidget(project, group, range) {
  const app = json(join(project, 'package.json'))
  const packed = group === 'archive'
  const name = packed ? 'archive-widget' : 'order-widget'
  const folder = packed ? name : 'widget'
  mkdirSync(join(project, folder))
  writeFileSync(
    join(project, folder, 'package.json'),
    JSON.stringify({
      name,
      version: '1.0.0',
      [packed ? 'peerDependencies' : group]: { bingox: range },
    }),
  )
  // A tarball dependency must agree with both npm locks and the installed peer.
  const file = packed
    ? execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--silent'], {
        cwd: join(project, folder),
        encoding: 'utf8',
      }).trim()
    : ''
  app.dependencies[name] = 'file:' + (packed ? folder + '/' + file : folder)
  writeFileSync(join(project, 'package.json'), JSON.stringify(app))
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
  copyFileSync(join(source, 'package.json'), join(project, 'package.json'))
  // Keep the exact build dependencies already installed for this baseline.
  // Resolving fresh ranges offline can select a tarball missing from the cache.
  copyFileSync(join(source, 'package-lock.json'), join(project, 'package-lock.json'))
  addWidget(project, group, previous)
  install(project, '--offline', mode)
  verifyInstall(project, previous, copies)
  const checkGraph = () =>
    execFileSync('npm', ['ls', mode, 'bingox', '--all'], { cwd: project, stdio: 'inherit' })
  checkGraph()
  checkRejected(cli, project, (issue) =>
    group === 'archive'
      ? issue ===
        `node_modules/archive-widget requires peer bingox@${previous} which does not accept ${version}`
      : issue.includes('order-widget') && issue.includes('bingox@' + previous),
  )
  checkGraph()
  reinstall(project, mode)
  verifyInstall(project, previous, copies)
  checkGraph()
  console.log('Rejected incompatible widget ' + group + ' before changes, install-links=' + copies)
}

function checkRejected(cli, project, matches) {
  const before = inventory(project, true)
  for (const args of [['doctor'], ['upgrade', '--dry-run'], ['upgrade', '--apply']]) {
    const result = spawnSync(process.execPath, [cli, ...args, project, '--json'], {
      cwd: project,
      encoding: 'utf8',
    })
    assert.equal(result.status, 1, result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(report.applied, false)
    assert.ok(report.issues.some(matches), result.stdout)
    assert.deepEqual(inventory(project, true), before)
  }
}

function checkStarterConflicts(cli, project) {
  // Exercise both real npm locks separately. A valid second lock must not hide a stale one.
  for (const name of ['package-lock.json', 'node_modules/.package-lock.json']) {
    const file = join(project, name)
    const original = readFileSync(file)
    const lock = json(file)
    const { packages } = lock
    const key = packages['node_modules/bingox'].link ? 'vendor/core' : 'node_modules/bingox'
    packages[key].version = '1.0.0'
    writeFileSync(file, JSON.stringify(lock))
    try {
      checkRejected(cli, project, (issue) => issue === 'Stale bingox in ' + name)
    } finally {
      writeFileSync(file, original)
    }
  }
  const workspace = join(project, '../package.json')
  writeFileSync(workspace, JSON.stringify({ private: true, workspaces: [basename(project)] }), {
    flag: 'wx',
  })
  try {
    checkRejected(cli, project, (issue) => issue.includes('workspace member'))
  } finally {
    rmSync(workspace)
  }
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
  const before = inventory(dir, true)
  const diagnosis = inspect('doctor')
  assert.deepEqual(inventory(dir, true), before)
  assert.equal(diagnosis.applied, false)
  assert.deepEqual(
    diagnosis.versions,
    Object.fromEntries(starterPackages.map((name) => [name, previous])),
  )
  assert.deepEqual(diagnosis.issues, [])
  assert.equal(diagnosis.mode, copies ? 'copied' : 'linked')
  assert.equal(diagnosis.target, version)
  const preview = inspect('upgrade', '--dry-run')
  assert.equal(preview.applied, false)
  assert.deepEqual(preview.changes, diagnosis.changes)
  const vendor = ['vendor/core', 'vendor/router', 'vendor/store', 'vendor/vite-plugin']
  const installed = copies ? starterPackages.map((name) => 'node_modules/' + name) : []
  const locks = ['package-lock.json', 'node_modules/.package-lock.json']
  assert.deepEqual(preview.changes.toSorted(), [...vendor, ...installed, ...locks].sort())
  const unaffectedLocks = () =>
    locks.map((file) => {
      const data = json(join(dir, file))
      for (const path of [...vendor, ...installed]) delete data.packages[path]
      return data
    })
  const unrelated = unaffectedLocks()
  assert.deepEqual(inventory(dir, true), before)
  verifyInstall(dir, previous, copies)
  const applied = inspect('upgrade', '--apply')
  assert.equal(applied.applied, true)
  assert.deepEqual(applied.changes, preview.changes)
  const after = inventory(dir, true)
  const unmanaged = (files) =>
    Object.fromEntries(
      Object.entries(files).filter(
        ([file]) => !preview.changes.some((path) => file === path || file.startsWith(path + '/')),
      ),
    )
  assert.deepEqual(unmanaged(after), unmanaged(before))
  assert.deepEqual(unaffectedLocks(), unrelated)
  assert.deepEqual(inspect('doctor').changes, [])
  assert.equal(inspect('upgrade', '--apply').applied, false)
  assert.deepEqual(inventory(dir, true), after)
}

async function buildApp(root, previous, components, upgrading) {
  const expected = upgrading ? version : previous
  for (const copies of [false, true]) {
    const dir = join(root, copies ? 'copied' : 'app')
    const mode = linkMode(copies)
    const large = baselines[previous].large
      ? join(root, copies ? 'large-copied' : 'large')
      : undefined
    const projects = large ? [dir, large] : [dir]
    const restore = upgrading && projects.map(snapshot)
    // Every generation uses the same path as an end user. No manual copy or
    // install may silently repair the CLI's lockfile before verification.
    if (upgrading) {
      if (large) {
        const cli = join(root, 'runtime/node_modules/create-bingox/index.mjs')
        for (const project of projects) checkStarterConflicts(cli, project)
        console.log(
          'Rejected stale locks and workspace membership in both starters, install-links=' + copies,
        )
      }
      if (previous === '1.2.0' || previous === '1.3.0' || large) {
        for (const group of ['peerDependencies', 'dependencies', 'optionalDependencies'])
          checkWidgetConflict(root, previous, copies, group)
        if (baselines[previous].archives) checkWidgetConflict(root, previous, copies, 'archive')
      }
    }
    for (const project of projects) {
      if (upgrading) upgradeStarter(root, project, previous, copies)
      else install(project, '--prefer-offline', mode)
      verifyInstall(project, expected, copies)
      if (upgrading) {
        // Only older starters need an extra check for the form entry introduced in 1.3.
        if (!components.includes('Editor'))
          writeFileSync(
            join(project, 'src/candidate.ts'),
            "export { createForm } from 'bingox/forms'\n",
          )
        reinstall(project, mode)
        verifyInstall(project, expected, copies)
      }
    }
    const build = (cwd) => execFileSync('npm', ['run', 'build'], { cwd, stdio: 'inherit' })
    const verify = async (stage, live) => {
      for (const project of projects) build(project)
      for (const engine of [chromium, firefox, webkit])
        await checkBrowser(engine, live, dir, components, large)
      console.log(
        `Verified ${previous} ${large ? 'default and large starters' : 'starter'} ${stage} in Chromium, Firefox and WebKit, reactiveProps=${live}, install-links=${copies}`,
      )
    }
    async function verifyModes(stage, supportsLive) {
      await verify(stage, supportsLive)
      if (!supportsLive) return
      // Preserve the original source and build configuration for rollback.
      const configs = projects.map((project) => {
        const config = join(project, 'vite.config.ts')
        const original = readFileSync(config, 'utf8')
        assert.ok(original.includes('hot: true'))
        return { config, original }
      })
      try {
        for (const { config, original } of configs)
          writeFileSync(config, original.replace('hot: true', 'hot: true, reactiveProps: false'))
        await verify(stage, false)
      } finally {
        for (const { config, original } of configs) writeFileSync(config, original)
      }
    }
    const live = components.includes('Invoice')
    await verifyModes(upgrading ? 'after upgrade to ' + version : 'as published', upgrading || live)
    if (restore) {
      for (const reset of restore) reset()
      for (const project of projects) {
        reinstall(project, mode)
        verifyInstall(project, previous, copies)
      }
      await verifyModes('after rollback', live)
      console.log(`Restored and rebuilt ${previous} starter, install-links=${copies}`)
    }
  }
}

async function upgrade(previous) {
  assert.notEqual(previous, version, 'Upgrade target must differ from the published baseline')
  await Promise.all(
    Object.keys(baselines[previous].integrity).map((name) =>
      restoreArchive(scratch, previous, name),
    ),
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
  for (const previous of from ? [from] : Object.keys(baselines)) await upgrade(previous)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
