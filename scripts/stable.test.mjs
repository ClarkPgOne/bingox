import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  utimesSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import {
  buildSite,
  verifyBuildVersion,
  verifyChangelog,
  verifyRegistryDocs,
  verifyStarters,
} from './release-files.mjs'
import { stableSource } from './stable.mjs'

test('development builds and release candidates cannot pass final verification', () => {
  verifyBuildVersion('1.7.0', true)
  verifyBuildVersion('1.8.0', true)
  verifyBuildVersion('1.8.1', true)
  for (const version of [
    '1.9.0-rc.3',
    '1.9.0-rc.2',
    '1.9.0-rc.1',
    '1.9.0-dev.1',
    '1.9.0-dev.0',
    '1.8.0-dev.0',
    '1.8.0-rc.1',
    '1.8.0-rc.2',
    '1.8.0-rc.3',
    '1.8.0-rc.4',
    '1.8.0-rc.5',
    '1.8.0-rc.6',
    '1.8.0-rc.7',
    '1.8.0-rc.8',
    '1.8.0-rc.9',
    '1.8.0-rc.10',
    '1.8.0-rc.11',
    '1.8.0-rc.12',
    '1.8.0-rc.13',
  ]) {
    verifyBuildVersion(version)
    assert.throws(() => verifyBuildVersion(version, true), /stable version/)
  }
  for (const version of ['1.8.0-dev', '1.8.0-dev.x', '1.8.0/../old']) {
    assert.throws(() => verifyBuildVersion(version))
  }
})

test('release selection preserves unmarked code and handles multiple preview blocks', () => {
  const example = [
    'const a = 1',
    ' // @preview-start',
    'preview()',
    '// @preview-end',
    'const b = 2',
    '// @preview-start',
    '// @preview-end',
    '',
  ].join('\r\n')
  assert.equal(stableSource(example, 'example.ts'), 'const a = 1\r\nconst b = 2\r\n')
})

test('release selection rejects unbalanced, nested or misspelled markers', () => {
  for (const text of [
    '// @preview-start',
    '// @preview-end',
    '// @preview-start\n// @preview-start\n// @preview-end',
    '// @preview-close',
    'invoke() // @preview-start',
  ]) {
    assert.throws(() => stableSource(text, 'example.ts'), /example.ts/)
  }
})

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'bingox-release-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('offline delivery ignores file order, paths, mtimes and umask but preserves payloads', (t) => {
  const scratchDir = scratch(t)
  const pack = (dir, reverse, content) => {
    const archive = join(scratchDir, dir + '.tar.gz')
    const root = join(scratchDir, dir, 'BingoX-test')
    const files = ['a.txt', 'site/index.html', 'packages/nested.tgz']
    for (const file of reverse ? [...files].reverse() : files) {
      const target = join(root, file)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, file === 'packages/nested.tgz' ? Buffer.from([0, 255, 1]) : content)
      chmodSync(target, reverse ? 0o600 : 0o644)
      utimesSync(target, 0, reverse ? 123456789 : 1750000000)
    }
    execFileSync('python3', ['-I', 'scripts/archive.py', root, archive])
    return readFileSync(archive)
  }
  const a = pack('a', false, 'same')
  assert.deepEqual(a, pack('b', true, 'same'))
  assert.notDeepEqual(a, pack('c', true, 'changed'))
  const file = join(scratchDir, 'a.tar.gz')
  assert.deepEqual(
    execFileSync('tar', ['-xzOf', file, 'BingoX-test/packages/nested.tgz']),
    Buffer.from([0, 255, 1]),
  )
})

test('offline delivery rejects symlinks instead of embedding a file outside the stage', (t) => {
  const dir = scratch(t)
  const root = join(dir, 'BingoX-test')
  mkdirSync(root)
  writeFileSync(join(dir, 'outside'), 'private')
  symlinkSync('../outside', join(root, 'link'))
  assert.throws(
    () =>
      execFileSync('python3', ['-I', 'scripts/archive.py', root, join(dir, 'delivery.tar.gz')], {
        stdio: 'pipe',
      }),
    /Unexpected symlink/,
  )
})

test('offline delivery fails when a staged directory cannot be read', (t) => {
  const dir = scratch(t)
  const root = join(dir, 'BingoX-test')
  mkdirSync(join(root, 'site'), { recursive: true })
  writeFileSync(join(root, 'site/index.html'), 'required')
  // Simulate a failed scan even when the test runner can bypass file permissions.
  const script = `
import runpy
import sys
from pathlib import Path

blocked = str(Path(sys.argv[1]) / "site")

def block_scan(event, args):
    if event in ("os.listdir", "os.scandir") and str(args[0]) == blocked:
        raise PermissionError("Cannot scan staged site")

sys.addaudithook(block_scan)
runpy.run_path("scripts/archive.py", run_name="__main__")
`
  assert.throws(
    () =>
      execFileSync('python3', ['-I', '-c', script, root, join(dir, 'delivery.tar.gz')], {
        stdio: 'pipe',
      }),
    (error) => error.stderr.toString().includes('PermissionError: Cannot scan staged site'),
  )
})

test('starter parity checks all CLI and template paths and bytes', (t) => {
  const root = scratch(t)
  const pack = (name, changes = {}) => {
    const dir = join(root, name)
    const files = {
      'README.md': name,
      'package.json': JSON.stringify({ name }),
      'index.mjs': 'cli',
      'destination.mjs': 'destination',
      'template/package.json': '{}',
      'template/vendor/core/forms.js': 'forms',
      'template/vendor/core/components.d.ts': 'types',
      ...changes,
    }
    for (const [file, contents] of Object.entries(files)) {
      const dest = join(dir, 'package', file)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, contents)
    }
    const archive = join(root, name + '.tgz')
    execFileSync('tar', ['-czf', archive, '-C', dir, 'package'], {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    })
    return archive
  }
  const baseline = pack('npm')
  verifyStarters(baseline, pack('offline'))
  for (const file of [
    'destination.mjs',
    'template/vendor/core/forms.js',
    'template/vendor/core/components.d.ts',
  ]) {
    const changed = pack('changed-' + file.split('/').pop(), { [file]: 'changed' })
    assert.throws(
      () => verifyStarters(baseline, changed),
      (error) => error.message.includes(file),
    )
  }
  const extra = pack('extra', { 'template/retired.css': 'css' })
  assert.throws(() => verifyStarters(baseline, extra), /inventories differ/)
  assert.throws(() => verifyStarters(extra, baseline), /inventories differ/)
})

test('site rebuilds replace retired files without touching other artifacts', async (t) => {
  const dist = scratch(t)
  writeFileSync(join(dist, 'other'), 'keep')
  await buildSite(dist, (output) => {
    mkdirSync(join(output, 'assets'))
    writeFileSync(join(output, 'assets', 'retired.js'), 'old')
    writeFileSync(join(output, 'retired.html'), 'old')
  })
  await assert.rejects(
    buildSite(dist, async () => {
      throw new Error('build failed')
    }),
    /build failed/,
  )
  assert.equal(readFileSync(join(dist, 'site', 'retired.html'), 'utf8'), 'old')
  await buildSite(dist, (output) => writeFileSync(join(output, 'index.html'), 'new'))
  assert.deepEqual(readdirSync(join(dist, 'site')), ['index.html'])
  assert.deepEqual(readdirSync(dist).sort(), ['other', 'site'])
  assert.equal(readFileSync(join(dist, 'other'), 'utf8'), 'keep')
})

test('changelog headings match exactly across candidate and stable builds', () => {
  verifyChangelog('## 1.1.0-rc.3 (local candidate)', '1.1.0-rc.3')
  verifyChangelog('# Notes\r\n\r\n## 1.1.0 (2026-12-17)', '1.1.0')
  verifyChangelog('## [BingoX 1.0.0](./release)', '1.0.0')
  for (const heading of ['1.1.0-rc.2', '1.1.0-beta.1', '1.1.01', '11.1.0', '1.1.0+extra'])
    assert.throws(() => verifyChangelog('## ' + heading + '\n## 1.1.0', '1.1.0'), /version/)
  assert.throws(() => verifyChangelog('## 1.1.0-rc.30', '1.1.0-rc.3'), /version/)
  assert.throws(() => verifyChangelog('## 1.1.0 (local candidate)', '1.1.0'), /Final/)
  assert.throws(() => verifyChangelog('# No release yet', '1.1.0'), /version/)
})

test('public commands, API and AI docs track the published starter independently of the checkout', () => {
  const read = (file) => readFileSync(file, 'utf8')
  const { version } = JSON.parse(read('package.json'))
  verifyRegistryDocs(version, read)
  for (const target of [
    'docs/api.md',
    'llms.txt',
    'packages/create-bingox/README.md',
    'docs/release.md',
  ]) {
    assert.throws(
      () =>
        verifyRegistryDocs(version, (file) =>
          file === target ? read(file).replace(/\d+\.\d+\.\d+/g, '0.0.0') : read(file),
        ),
      assert.AssertionError,
    )
  }
  assert.throws(() => verifyRegistryDocs('99.0.0', read), /API stable version/)
})
