// Exercise an independent Motion checkout using the actual packed CLI, including rollback.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { checkDependencies, integrity, json, previewArchive, run, version } from './ecosystem.mjs'

const {
  values: { project, ui: uiArchive },
} = parseArgs({
  options: {
    project: { type: 'string', default: '../bingox-motion-public' },
    ui: { type: 'string' },
  },
})
const source = resolve(project)
const projectFile = json(join(source, 'package.json'))
assert.equal(projectFile.name, 'bingox-motion')
const catalog = json(join(source, 'catalog.json'))
const count = catalog.length
assert.ok(count > 0)
assert.equal(new Set(catalog.map((item) => item.id)).size, count, 'Duplicate Motion id')
const archive = resolve('dist/development/npm', version, 'create-bingox-' + version + '.tgz')
const lock = 'package-lock.json'
const ui = projectFile.dependencies['@bingox/ui']
assert.match(ui, /^file:public\/bingox-ui-[\w.-]+\.tgz$/)
const installed = 'node_modules/@bingox/ui'
const original = json(join(source, lock)).packages[installed]
assert.equal(original.resolved, ui)
const scratch = mkdtempSync(join(tmpdir(), 'bingox-gallery-'))
const app = join(scratch, 'app')
const cli = join(scratch, 'package/index.mjs')
const framework = ['core', 'router', 'store', 'vite-plugin']
const install = () => run(app, 'ci', '--ignore-scripts', '--no-fund', '--no-audit')
// Fingerprint both locks and each managed and unmanaged vendor file, including
// the frame helpers carried by the gallery. Changes to the fixture are isolated.
function snapshot() {
  const files = [
    'package.json',
    lock,
    'node_modules/.package-lock.json',
    ui.slice(5),
    'catalog.json',
  ]
  function visit(directory) {
    for (const entry of readdirSync(join(app, directory), { withFileTypes: true })) {
      assert.ok(!entry.isSymbolicLink(), 'Expected ordinary vendor files')
      const path = directory + '/' + entry.name
      if (entry.isDirectory()) visit(path)
      else files.push(path)
    }
  }
  visit('vendor')
  return Object.fromEntries(files.sort().map((file) => [file, integrity(join(app, file))]))
}

const inspect = (flag) =>
  JSON.parse(
    execFileSync(process.execPath, [cli, 'upgrade', flag, '--json'], {
      cwd: app,
      encoding: 'utf8',
    }),
  )
// Exercise the same explicit installation used by a consumer. Keep the stable
// download in public/ untouched and pin the candidate UI only in this copy.
function prepareUI(baseline) {
  const saved = snapshot()
  for (const flag of ['--dry-run', '--apply']) {
    try {
      const result = inspect(flag)
      assert.equal(flag, '--dry-run', 'Applied an upgrade after an incompatible preview')
      assert.deepEqual(result.issues, [])
      assert.deepEqual(snapshot(), saved)
      return original
    } catch (error) {
      if (error.status !== 1 || !error.stdout) throw error
      const rejected = JSON.parse(error.stdout)
      const conflict = installed + ' requires peer bingox@' + original.peerDependencies.bingox
      assert.equal(rejected.applied, false)
      assert.deepEqual(rejected.issues, [conflict + ' which does not accept ' + version])
      assert.deepEqual(snapshot(), saved, 'Incompatible UI must leave project files unchanged')
    }
  }
  const preview = previewArchive(uiArchive)
  const file = basename(preview)
  assert.match(file, /^bingox-ui-[\w.-]+\.tgz$/)
  assert.ok(
    existsSync(preview),
    'Build the compatible UI package or pass --ui=/path/to/archive.tgz',
  )
  const dest = 'vendor/' + file
  assert.ok(!existsSync(join(app, dest)), 'Refusing to overwrite ' + dest)
  cpSync(preview, join(app, dest))
  run(app, 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', './' + dest)
  const selected = json(join(app, lock)).packages[installed]
  assert.equal(selected.resolved, 'file:' + dest)
  assert.equal(selected.integrity, integrity(preview))
  verify(baseline, selected)
  console.log('Rejected incompatible UI', original.version, 'and installed', selected.version)
  return selected
}

function verify(expected, library = original) {
  for (const name of framework)
    assert.equal(json(join(app, 'vendor', name, 'package.json')).version, expected)
  assert.equal(integrity(join(app, ui.slice(5))), original.integrity)
  const packages = json(join(app, lock)).packages
  assert.deepEqual(packages[installed], library)
  assert.equal(json(join(app, 'package.json')).dependencies['@bingox/ui'], library.resolved)
  assert.equal(integrity(join(app, library.resolved.slice(5))), library.integrity)
  const manifest = json(join(app, installed, 'package.json'))
  assert.equal(manifest.name, '@bingox/ui')
  assert.equal(manifest.version, library.version)
  assert.deepEqual(manifest.peerDependencies, library.peerDependencies)
  console.log(
    'UI archive',
    library.resolved,
    library.integrity,
    'peer',
    manifest.peerDependencies.bingox,
  )
  assert.deepEqual(
    Object.keys(packages).filter((p) => p.endsWith('node_modules/bingox')),
    ['node_modules/bingox'],
  )
  run(app, 'ls', '--all', 'bingox', '@bingox/ui')
}

// A starter upgrade preserves application-owned helper copies. Check them as
// shipped, then remove them and exercise the installed optional module directly.
function frameExports() {
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "console.log(JSON.stringify(Object.keys(await import('bingox/frame'))))",
      ],
      { cwd: app, encoding: 'utf8' },
    ),
  )
}

function usePackedFrame() {
  const exports = frameExports()
  const folder = join(app, 'vendor/frame')
  const copies = readdirSync(folder).sort()
  console.log(
    'Candidate bingox/frame exports',
    exports.join(', '),
    'vendor copies',
    copies.join(', '),
  )
  const changes = new Map()
  for (const [path, helper, name] of [
    ['src/App.tsx', 'grid-window', 'createGridWindow'],
    ['src/GalleryPlayer.tsx', 'selection', 'selectSignal'],
  ]) {
    if (!copies.includes(helper + '.ts')) continue
    assert.ok(exports.includes(name), 'Missing bingox/frame export ' + name)
    const file = join(app, path)
    const before = readFileSync(file, 'utf8')
    const after = before.replaceAll('../vendor/frame/' + helper, 'bingox/frame')
    assert.notEqual(after, before, 'Expected a local ' + helper + ' import in ' + path)
    changes.set(file, before)
    writeFileSync(file, after)
  }
  assert.equal(changes.size, copies.length, 'Unexpected Motion helper layout')
  assert.ok(changes.size > 0, 'Expected the legacy copied helper baseline')
  rmSync(folder, { recursive: true })
  console.log('Testing imports from the installed bingox/frame package without vendor/frame')
  return () => {
    for (const [file, body] of changes) writeFileSync(file, body)
  }
}

try {
  execFileSync('tar', ['-xzf', archive, '-C', scratch])
  for (const file of [
    'package.json',
    lock,
    'index.html',
    'vendor',
    'public',
    'src',
    'tests',
    'scripts',
    'catalog.json',
    'tsconfig.json',
    'vite.config.ts',
    'LICENSE',
    'README.md',
    ...['open-source.json', 'retired-open.json'].filter((file) => existsSync(join(source, file))),
  ])
    cpSync(join(source, file), join(app, file), { recursive: true })
  const baseline = json(join(app, 'vendor/core/package.json')).version
  assert.notEqual(baseline, version, 'Select a stable checkout for the upgrade and rollback tests')
  assert.equal(integrity(join(app, ui.slice(5))), original.integrity)
  assert.deepEqual(json(join(app, 'package.json')), projectFile)
  assert.deepEqual(json(join(app, 'catalog.json')), catalog)
  install()
  verify(baseline)
  const saved = snapshot()
  console.log(
    'Motion baseline',
    projectFile.version,
    count,
    'catalog',
    saved['catalog.json'],
    'runtime',
    baseline,
    'frame exports',
    frameExports().join(', '),
    'CLI',
    integrity(archive),
  )
  for (const file of ['package.json', lock, 'vendor'])
    cpSync(join(app, file), join(scratch, file), { recursive: true })
  const library = prepareUI(baseline)
  const before = snapshot()
  const plan = inspect('--dry-run')
  assert.equal(plan.applied, false)
  assert.equal(plan.target, version)
  assert.deepEqual(plan.issues, [])
  assert.deepEqual(snapshot(), before)
  const updated = inspect('--apply')
  assert.equal(updated.applied, true)
  assert.deepEqual(updated.changes, plan.changes)
  install()
  checkDependencies(app, false)
  verify(version, library)
  const upgraded = snapshot()
  for (const key of Object.keys(saved).filter((key) => key.startsWith('vendor/frame/')))
    assert.equal(upgraded[key], saved[key], 'Starter upgrade touched ' + key)
  for (const flag of ['--dry-run', '--apply']) {
    const result = inspect(flag)
    assert.deepEqual(result.changes, [])
    assert.equal(result.applied, false)
    assert.deepEqual(snapshot(), upgraded)
  }
  console.log(
    'Upgraded',
    count,
    'Motion exports to',
    version,
    'and verified a clean repeat dry run',
  )
  run(app, 'run', 'build')
  console.log('Verified candidate build with the original copied frame helpers')
  const restoreSource = usePackedFrame()
  const output = run(app, 'test')
  assert.ok(output.includes('Verified ' + count + ' standalone TSX components.'))
  const result = run(app, 'run', 'test:browser')
  for (const name of ['chromium', 'firefox', 'webkit']) {
    assert.ok(
      result.includes(name + ' catalog, icons, export, deep links and language passed') ||
        result
          .split('\n')
          .some(
            (line) =>
              line.startsWith(name + ' ') &&
              line.endsWith('desktop, mobile, reduced motion passed'),
          ),
      'Missing Motion browser result for ' + name,
    )
  }
  restoreSource()
  rmSync(join(app, 'vendor'), { recursive: true })
  for (const file of ['package.json', lock, 'vendor'])
    cpSync(join(scratch, file), join(app, file), { recursive: true })
  install()
  verify(baseline)
  assert.deepEqual(snapshot(), saved, 'Rollback must restore the original vendor and lock files')
  run(app, 'run', 'build')
  console.log(
    'Motion',
    projectFile.version,
    count,
    'exports passed',
    baseline,
    '->',
    version,
    '->',
    baseline,
  )
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
