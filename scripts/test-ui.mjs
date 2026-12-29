// Exercise the independently versioned UI library against the packed framework.
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { checkDependencies, json, run, unpackVendor, version } from './ecosystem.mjs'
import { checkUiMetadata } from './check-ui-metadata.mjs'
import { checkServer } from './check-ui-server.mjs'
import { checkOrders } from './check-ui-orders.mjs'

const {
  values: { project },
} = parseArgs({
  options: { project: { type: 'string', default: '../bingox-ui' } },
})
const source = resolve(project)
const pkg = json(join(source, 'package.json'))
assert.equal(pkg.name, '@bingox/ui')
const lock = json(join(source, 'package-lock.json'))
assert.equal(lock.packages[''].version, pkg.version)
assert.equal(lock.packages[''].peerDependencies.bingox, pkg.peerDependencies.bingox)

const root = mkdtempSync(join(tmpdir(), 'bingox-ui-'))
try {
  for (const file of [
    'src',
    'public',
    'scripts',
    'tsconfig.json',
    'tsconfig.lib.json',
    'vite.config.ts',
    'index.html',
    'LICENSE',
    'README.md',
  ]) {
    cpSync(join(source, file), join(root, file), {
      recursive: true,
      filter: (path) =>
        file !== 'public' || !/(?:\.tgz$|^(?:blocks|components)\.json$)/.test(basename(path)),
    })
  }
  unpackVendor(root)
  for (const name of ['vendor/core', 'vendor/vite-plugin']) {
    const candidate = json(join(root, name, 'package.json'))
    const entry = lock.packages[name]
    assert.equal(entry.name, candidate.name)
    assert.deepEqual(entry.dependencies, candidate.dependencies)
    assert.deepEqual(entry.peerDependencies, candidate.peerDependencies)
    entry.version = version
  }
  // The UI package test performs an offline install in its own fresh consumer.
  // Allow this precise prerelease in the disposable UI package only.
  if (version.includes('-') && !pkg.peerDependencies.bingox.split(' || ').includes(version)) {
    pkg.peerDependencies.bingox += ' || ' + version
    lock.packages[''].peerDependencies.bingox = pkg.peerDependencies.bingox
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify(pkg, null, 2))
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify(lock, null, 2))
  run(root, 'ci', '--ignore-scripts', '--no-audit', '--no-fund')
  checkDependencies(root, false)
  run(root, 'run', 'build')
  const catalog = json(join(root, 'public/components.json'))
  assert.equal(catalog.version, pkg.version)
  assert.ok(catalog.components.length > 0)
  checkUiMetadata(root, catalog)
  await checkServer(root)
  const samples = run(root, 'run', 'test:package')
  assert.match(samples, /compiled with all [1-9]\d* localized examples/)
  const archive = join(root, 'public', 'bingox-ui-' + pkg.version + '.tgz')
  await checkOrders(root, archive)
  const output = run(root, 'test')
  for (const engine of ['chromium', 'firefox', 'webkit'])
    assert.ok(
      output.includes(engine + ' all component routes and responsive checks OK'),
      engine + ' UI checks missing',
    )
  console.log('UI', pkg.version, 'BingoX', version, catalog.components.length, 'components passed')
} finally {
  rmSync(root, { recursive: true, force: true })
}
