// Test an independent Admin checkout with its real UI tarball and locked dependencies.
// Only the disposable copy uses the candidate framework and a minimal Vite config.
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  checkDependencies,
  integrity,
  json,
  run,
  runtime,
  unpackVendor,
  version,
} from './ecosystem.mjs'

const {
  values: { project, installed },
} = parseArgs({
  options: {
    project: { type: 'string', default: '../bingox-admin' },
    installed: { type: 'boolean', default: false },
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
  const locked = packages['node_modules/@bingox/ui']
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
  if (installed) manifest.dependencies.bingox = 'file:' + runtime
  // Test only this prerelease against UI. Its stable peer range excludes development builds.
  if (version.includes('-')) {
    manifest.overrides = { ...manifest.overrides, '@bingox/ui': { bingox: '$bingox' } }
  }
  writeFileSync(join(scratch, 'package.json'), JSON.stringify(manifest, null, 2))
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
  for (const engine of ['chromium', 'firefox', 'webkit'])
    assert.match(production, new RegExp('^' + engine + ' passed$', 'm'))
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
