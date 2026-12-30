// Exercise the independently versioned UI library against the packed framework.
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import {
  accepts,
  checkDependencies,
  integrity,
  json,
  run,
  unpackVendor,
  version,
} from './ecosystem.mjs'
import { restoreArchive } from './baseline-archive.mjs'
import { checkUiMetadata } from './check-ui-metadata.mjs'
import { checkServer } from './check-ui-server.mjs'
import { checkOrders } from './check-ui-orders.mjs'

const {
  values: { project, historical },
} = parseArgs({
  options: {
    historical: { type: 'boolean', default: false },
    project: { type: 'string', default: '../bingox-ui' },
  },
})
const source = resolve(project)
const pkg = json(join(source, 'package.json'))
assert.equal(pkg.name, '@bingox/ui')
const lock = json(join(source, 'package-lock.json'))
assert.equal(lock.packages[''].version, pkg.version)
assert.equal(lock.packages[''].peerDependencies.bingox, pkg.peerDependencies.bingox)

// An old source checkout can be compiled with the new plugin. Its published
// dependency range still governs the separate package-consumer test.
const peer = pkg.peerDependencies.bingox
if (historical) {
  assert.ok(['0.1.0', '0.5.2-dev.0.7'].includes(pkg.version), 'Unexpected historical UI')
  assert.ok(accepts(peer, '1.9.0'), 'Historical UI must accept the published control')
  await verify('1.9.0', true)
}
assert.ok(historical || accepts(peer), 'UI peer ' + peer + ' excludes ' + version)
await verify(version, false)

async function verify(target, control) {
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
    const starter = control ? await restoreArchive(root, target, 'create-bingox') : undefined
    unpackVendor(root, starter)
    for (const name of ['vendor/core', 'vendor/vite-plugin']) {
      const candidate = json(join(root, name, 'package.json'))
      const entry = lock.packages[name]
      assert.equal(entry.name, candidate.name)
      assert.deepEqual(entry.dependencies, candidate.dependencies)
      assert.deepEqual(entry.peerDependencies, candidate.peerDependencies)
      entry.version = target
    }
    writeFileSync(join(root, 'package.json'), JSON.stringify(pkg, null, 2))
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify(lock, null, 2))
    run(root, 'ci', '--ignore-scripts', '--no-audit', '--no-fund')
    checkDependencies(root, false, target)
    run(root, 'run', 'build')
    const catalog = json(join(root, 'public/components.json'))
    assert.equal(catalog.version, pkg.version)
    assert.ok(catalog.components.length > 0)
    checkUiMetadata(root, catalog)
    await checkServer(root)
    if (accepts(peer, target)) {
      const samples = run(root, 'run', 'test:package')
      assert.match(samples, /compiled with all [1-9]\d* localized examples/)
      if (['0.5.2-dev.8.8', '0.5.2-dev.8.9'].includes(pkg.version))
        assert.match(samples, /compiled with all 2184 localized examples/)
      const archive = join(root, 'public', 'bingox-ui-' + pkg.version + '.tgz')
      console.log('UI consumer archive', pkg.version, integrity(archive))
      const published = control ? await restoreArchive(root, target, 'bingox') : undefined
      await checkOrders(root, archive, published && { runtime: published, version: target })
    } else {
      assert.ok(historical && !control)
      console.log(
        'Historical UI source only for',
        target,
        'published peer excludes this build:',
        peer,
      )
    }
    const output = run(root, 'test')
    for (const engine of ['chromium', 'firefox', 'webkit'])
      assert.ok(
        output.includes(engine + ' all component routes and responsive checks OK'),
        engine + ' UI checks missing',
      )
    console.log('UI', pkg.version, 'BingoX', target, catalog.components.length, 'components passed')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
