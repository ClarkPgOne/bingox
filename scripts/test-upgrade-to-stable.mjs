// Offline test. Pass the published 1.7.0 and 1.8.0 starter archives in that order.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { baselines } from './upgrade-baselines.mjs'

const [old, target] = process.argv.slice(2)
assert.ok(old && target, 'Pass create-bingox-1.7.0.tgz and create-bingox-1.8.0.tgz')
const input = readFileSync(old)
assert.equal(
  createHash('sha512').update(input).digest('base64'),
  baselines['1.7.0'].integrity['create-bingox'],
)
const cli = fileURLToPath(new URL('./upgrade-to-stable.mjs', import.meta.url))
const app = mkdtempSync(join(tmpdir(), 'bingox-stable-test-'))
function run(archive, flag, status = 0) {
  const child = spawnSync(process.execPath, [cli, archive, app, flag, '--json'], {
    encoding: 'utf8',
  })
  assert.equal(child.status, status, child.stderr || child.stdout)
  return JSON.parse(child.stdout)
}
try {
  execFileSync('tar', ['-xzf', '-', '--strip-components=2', '-C', app, 'package/template'], {
    input,
  })
  const rejected = run(old, '--apply', 1)
  assert.equal(rejected.applied, false)
  assert.match(rejected.issues[0], /verified create-bingox-1\.8\.0/)
  const preview = run(target, '--dry-run')
  assert.equal(preview.applied, false)
  assert.equal(preview.target, '1.8.0')
  assert.equal(preview.versions.bingox, '1.7.0')
  assert.equal(preview.changes.length, 4)
  const updated = run(target, '--apply')
  assert.equal(updated.applied, true)
  assert.deepEqual(updated.changes, preview.changes)
  const after = run(target, '--apply')
  assert.equal(after.applied, false)
  assert.deepEqual(after.changes, [])
  assert.equal(after.versions.bingox, '1.8.0')
  console.log('Verified stable archive, dry run, upgrade and repeat application.')
} finally {
  rmSync(app, { recursive: true, force: true })
}
