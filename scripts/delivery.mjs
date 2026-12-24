import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  copyFileSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { verifyBuildVersion } from './release-files.mjs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
verifyBuildVersion(version)
const name = 'BingoX-' + version
const staging = mkdtempSync(join(tmpdir(), 'bingo-delivery-'))
const folder = join(staging, name)
const output = resolve('dist/development', name + '.tar.gz')
try {
  mkdirSync(join(folder, 'packages'), { recursive: true })
  const packages = join('dist/development/release', version)
  const hashes = readFileSync(join(packages, 'SHA256SUMS'), 'utf8')
  for (const row of hashes.trim().split('\n')) {
    const [hash, file] = row.split('  ')
    assert.match(file, /^[a-z0-9.-]+\.tgz$/)
    const path = join(packages, file)
    assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), hash)
    copyFileSync(path, join(folder, 'packages', file))
  }
  writeFileSync(join(folder, 'packages/SHA256SUMS'), hashes)
  for (const file of ['LICENSE', 'SECURITY.md', 'llms.txt']) copyFileSync(file, join(folder, file))
  for (const [from, to] of [
    ['dist/site', 'site'],
    ['examples/order-editor', 'examples/order-editor'],
    ['examples/server/dist/static', 'static'],
    ['tools/devtools/dist', 'devtools'],
    [
      'dist/editor/bingox-snippets-' + version + '.vsix',
      'editor/bingox-snippets-' + version + '.vsix',
    ],
    ['dist/editor/bingox.code-snippets', 'editor/bingox.code-snippets'],
    // These snapshots belong to the original Bingo builds, independent of the package version.
    ['benchmarks/results/v1.0.0', 'benchmarks/5bedd36'],
    ['benchmarks/results/v1.1.0', 'benchmarks/5331c59'],
  ]) {
    cpSync(from, join(folder, to), {
      recursive: true,
      filter: (src) => !src.split(/[\\/]/).at(-1).startsWith('.'),
    })
  }
  const notes = readFileSync('docs/release.md', 'utf8')
  assert.ok(notes.startsWith('# BingoX ' + version + '\n'))
  writeFileSync(
    join(folder, 'README.md'),
    '# BingoX ' +
      version +
      '\n\nSee site/migration.html for upgrades and site/api.html for the packaged API. The order editor example is in examples/order-editor/Orders.tsx.\n\n' +
      notes.slice(notes.indexOf('### Local archives'), notes.indexOf('### Building from source')) +
      '## Explore BingoX\n\nOpen site/index.html for the guides. Serve the site directory with a static HTTP server to run its playground. The static directory holds the pre-rendered example. The devtools directory contains the unpacked Chromium panel. The editor directory provides code snippets.\n',
  )
  // Stage the complete archive before replacing a previous verified delivery.
  const archive = join(staging, name + '.tar.gz')
  execFileSync('python3', ['-I', 'scripts/archive.py', folder, archive])
  copyFileSync(archive, output)
  const sum = createHash('sha256').update(readFileSync(output)).digest('hex')
  writeFileSync(output + '.sha256', sum + '  ' + name + '.tar.gz\n')
  console.log('Built ' + output + ' (' + sum + ')')
} finally {
  rmSync(staging, { recursive: true, force: true })
}
