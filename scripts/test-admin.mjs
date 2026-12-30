// Test an independent Admin checkout with its real UI tarball and locked dependencies.
// Only the disposable copy uses the candidate framework and a minimal Vite config.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  accepts,
  checkDependencies,
  integrity,
  json,
  previewArchive,
  run,
  runtime,
  unpackVendor,
  version,
} from './ecosystem.mjs'

const {
  values: { project, installed, ui: uiArchive },
} = parseArgs({
  options: {
    project: { type: 'string', default: '../bingox-admin' },
    installed: { type: 'boolean', default: false },
    ui: { type: 'string' },
  },
})
const app = resolve(project)
const manifest = json(join(app, 'package.json'))
assert.equal(manifest.name, 'bingox-admin')
const ui = manifest.dependencies['@bingox/ui']
assert.match(ui, /^file:vendor\/bingox-ui-[\w.-]+\.tgz$/)
const scratch = mkdtempSync(join(tmpdir(), 'bingox-admin-'))
try {
  for (const file of ['src', 'public', 'tests', 'tsconfig.json', 'index.html', 'package-lock.json'])
    cpSync(join(app, file), join(scratch, file), { recursive: true })

  const { packages } = json(join(scratch, 'package-lock.json'))
  let locked = packages['node_modules/@bingox/ui']
  assert.equal(packages[''].dependencies['@bingox/ui'], ui)
  assert.equal(locked.resolved, ui)
  unpackVendor(scratch)
  const file = ui.slice(5)
  cpSync(join(app, file), join(scratch, file))
  assert.equal(
    integrity(join(scratch, file)),
    locked.integrity,
    'Admin UI archive differs from lock',
  )
  // Decide whether to substitute the preview only after checking the real package.
  const original = JSON.parse(
    execFileSync('tar', ['-xOf', join(scratch, file), 'package/package.json'], {
      encoding: 'utf8',
    }),
  )
  assert.equal(original.name, '@bingox/ui')
  assert.equal(original.version, locked.version, 'Admin UI lock has a stale version')
  assert.deepEqual(
    original.peerDependencies,
    locked.peerDependencies,
    'Admin UI lock has stale peer metadata. Restore it from the pinned archive.',
  )
  if (installed) manifest.dependencies.bingox = 'file:' + runtime
  writeFileSync(join(scratch, 'package.json'), JSON.stringify(manifest, null, 2))
  // First validate the consumer's pinned archive. Select a separate compatible build
  // in the disposable app only. Never edit a package's declared peer range.
  if (uiArchive || !accepts(locked.peerDependencies.bingox)) {
    const preview = previewArchive(uiArchive)
    const name = basename(preview)
    assert.match(name, /^bingox-ui-[\w.-]+\.tgz$/)
    const dest = 'vendor/' + name
    assert.notEqual(dest, file, 'Use a distinct version for a new UI build')
    cpSync(preview, join(scratch, dest))
    run(
      scratch,
      'install',
      '--offline',
      '--package-lock-only',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      './' + dest,
    )
    const updated = json(join(scratch, 'package-lock.json')).packages
    const selected = updated['node_modules/@bingox/ui']
    assert.equal(selected.resolved, 'file:' + dest)
    assert.equal(selected.integrity, integrity(preview))
    assert.equal(updated[''].dependencies['@bingox/ui'], selected.resolved)
    assert.equal(integrity(join(scratch, file)), locked.integrity)
    console.log(
      'Admin UI baseline',
      locked.version,
      'preview',
      selected.version,
      selected.integrity,
    )
    locked = selected
  }
  assert.ok(
    accepts(locked.peerDependencies.bingox),
    'UI must declare compatibility with ' + version,
  )
  // Intentionally omit the 1.8 app's dedupe and optimizeDeps workaround.
  writeFileSync(
    join(scratch, 'vite.config.ts'),
    `
 import {defineConfig} from 'vite'
 import bingox from '@bingox/vite-plugin'
 export default defineConfig({base:'/admin/',plugins:[bingox({hot:true})]})
 `,
  )
  run(scratch, 'ci', '--ignore-scripts', '--no-fund', '--no-audit')
  checkDependencies(scratch, installed)
  const modules = join(scratch, 'node_modules')
  const library = json(join(modules, '@bingox/ui/package.json'))
  assert.equal(library.name, '@bingox/ui')
  assert.equal(library.version, locked.version)
  assert.equal(library.peerDependencies.bingox, locked.peerDependencies.bingox)
  for (const name of ['@bingox/router', '@bingox/store']) {
    const dependency = json(join(modules, name, 'package.json'))
    assert.equal(dependency.version, version, name)
    assert.equal(dependency.peerDependencies.bingox, version, name)
  }
  run(
    scratch,
    'ls',
    'bingox',
    '@bingox/ui',
    '@bingox/router',
    '@bingox/store',
    '@bingox/vite-plugin',
  )

  const domain = run(scratch, 'test')
  assert.match(domain, /\bpass [1-9]\d*\b/, 'Admin domain tests did not run')
  assert.match(domain, /\bfail 0\b/, 'Admin domain tests did not report zero failures')
  assert.match(run(scratch, 'run', 'test:dev'), /^chromium passed$/m)
  const production = run(scratch, 'run', 'test:browser')
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    assert.match(production, new RegExp('^' + engine + ' draft storage passed$', 'm'))
    assert.match(production, new RegExp('^' + engine + ' passed$', 'm'))
  }
  console.log(
    'Admin',
    manifest.version,
    'UI',
    library.version,
    'BingoX',
    version,
    installed ? 'installed' : 'linked',
    'passed',
  )
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
