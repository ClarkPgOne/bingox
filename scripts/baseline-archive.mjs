// Use the same integrity check for historical UI and starter tests.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { baselines } from './upgrade-baselines.mjs'

export async function restoreArchive(scratch, previous, name) {
  const file = name + '-' + previous + '.tgz'
  let bytes
  if (process.env.BINGOX_BASELINE_DIR) {
    bytes = readFileSync(join(process.env.BINGOX_BASELINE_DIR, file))
  } else {
    const response = await fetch('https://registry.npmjs.org/' + name + '/-/' + file, {
      signal: AbortSignal.timeout(30000),
    })
    assert.ok(response.ok, file + ' HTTP ' + response.status)
    bytes = Buffer.from(await response.arrayBuffer())
  }
  assert.equal(
    createHash('sha512').update(bytes).digest('base64'),
    baselines[previous].integrity[name],
    file,
  )
  const path = join(scratch, file)
  writeFileSync(path, bytes)
  return path
}
