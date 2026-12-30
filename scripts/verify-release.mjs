import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  unpack,
  verifyBuildVersion,
  verifyChangelog,
  verifyRegistryDocs,
  verifyStarters,
} from './release-files.mjs'

const {
  values: { final },
} = parseArgs({ options: { final: { type: 'boolean' } } })
const read = (file) => readFileSync(file, 'utf8')
const json = (file) => JSON.parse(read(file))
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const { version } = json('package.json')
const tag = 'v' + version
verifyBuildVersion(version, final)
if (final) {
  assert.equal(git('status', '--porcelain'), '', 'Uncommitted changes')
  assert.equal(git('branch', '--show-current'), 'main')
  assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'origin/main'))
  assert.equal(git('tag', '--list', tag), '', 'Tag already exists')
}

const workspaces = readdirSync('packages', { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => 'packages/' + d.name)
for (const dir of [...workspaces, 'examples/playground', 'tools/vscode']) {
  const pkg = json(dir + '/package.json')
  assert.equal(pkg.version, version, dir)
  assert.equal(pkg.private, true, dir)
}
const extension = json('tools/devtools/public/manifest.json')
assert.equal(extension.version, version.split('-')[0])
assert.equal(extension.version_name ?? extension.version, version)
const guide = read('docs/release.md')
assert.ok(guide.startsWith('# BingoX ' + version + '\n'))
assert.ok(guide.includes('BingoX-' + version + '.tar.gz.sha256'))
assert.ok(guide.includes('packages/create-bingox-' + version + '.tgz'))
assert.ok(guide.includes('dist/development/npm/' + version + '/'))
verifyChangelog(read('CHANGELOG.md'), version)
verifyRegistryDocs(version, read)
const output = 'dist/development'
const delivery = 'BingoX-' + version
const archive = join(output, delivery + '.tar.gz')
const digest = hash(readFileSync(archive))
assert.equal(read(archive + '.sha256').trim(), digest + '  ' + delivery + '.tar.gz')

const inside = (path) => unpack(archive, delivery + '/' + path)
assert.equal(inside('README.md').toString().split('\n')[0], '# BingoX ' + version)
for (const page of ['api', 'migration', 'release', 'application-checks', 'interactive-state']) {
  const file = 'site/' + page + '.html'
  assert.ok(inside(file).equals(readFileSync('dist/' + file)), file)
}
for (const file of ['LICENSE', 'SECURITY.md', 'llms.txt'])
  assert.ok(inside(file).equals(readFileSync(file)), file)
const editor = 'examples/order-editor/Orders.tsx'
assert.ok(inside(editor).equals(readFileSync(editor)), editor)
const inventory = {}
for (const [channel, names] of [
  ['npm', ['bingox', 'create-bingox']],
  ['release', workspaces.map((dir) => json(dir + '/package.json').name)],
]) {
  const dir = join(output, channel, version)
  const sums = read(join(dir, 'SHA256SUMS'))
  const files = {}
  for (const name of names) {
    const file = name.replace('@', '').replace('/', '-') + '-' + version + '.tgz'
    const path = join(dir, file)
    const data = readFileSync(path)
    files[file] = hash(data)
    const pkg = JSON.parse(unpack(path, 'package/package.json'))
    assert.equal(pkg.name, name)
    assert.equal(pkg.homepage, 'https://bingox.tech/')
    assert.equal(pkg.version, version)
    if (channel === 'npm') {
      assert.equal(pkg.private, undefined)
      assert.equal(pkg.publishConfig.access, 'public')
      const readme =
        name === 'bingox' ? 'packages/core/README.md' : 'packages/create-bingox/README.md'
      assert.ok(
        unpack(path, 'package/README.md').equals(readFileSync(readme)),
        file + ' stale README',
      )
    } else {
      assert.equal(pkg.private, true)
      assert.ok(inside('packages/' + file).equals(data), file + ' differs inside delivery')
    }
  }
  assert.deepEqual(
    readdirSync(dir)
      .filter((name) => !name.startsWith('.'))
      .sort(),
    ['SHA256SUMS', ...Object.keys(files)].sort(),
  )
  assert.deepEqual(
    sums.trim().split('\n').sort(),
    Object.entries(files)
      .map(([f, h]) => h + '  ' + f)
      .sort(),
  )
  if (channel === 'release') assert.equal(inside('packages/SHA256SUMS').toString(), sums)
  inventory[channel] = files
}
// Independent npm and offline builds must generate byte-identical starters.
const starter = (channel) => join(output, channel, version, 'create-bingox-' + version + '.tgz')
verifyStarters(starter('npm'), starter('release'))
mkdirSync('test-results', { recursive: true })
writeFileSync(
  'test-results/release.json',
  JSON.stringify({ version, tag, delivery: digest, ...inventory }, null, 2) + '\n',
)
console.log(
  'Verified ' +
    version +
    ' manifests, guide, starter, npm archives and offline delivery. No Git or registry changes.',
)
