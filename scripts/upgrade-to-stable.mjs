// Use this checkout's compatibility checks with the published 1.8.0 vendor tree.
// node scripts/upgrade-to-stable.mjs create-bingox-1.8.0.tgz [app] [--dry-run | --apply] [--json]
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { maintain } from '../packages/create-bingox/upgrade.mjs'
import { baselines } from './upgrade-baselines.mjs'

const [archive, ...args] = process.argv.slice(2)
const target = '1.8.0'
const snapshot = mkdtempSync(join(tmpdir(), 'bingox-stable-'))
try {
  if (!archive || archive.startsWith('-'))
    throw Error('Provide create-bingox-1.8.0.tgz first, then [app] [--dry-run | --apply] [--json].')
  const input = readFileSync(archive)
  const digest = createHash('sha512').update(input).digest('base64')
  if (digest !== baselines[target].integrity['create-bingox'])
    throw Error('Expected the verified create-bingox-1.8.0.tgz release archive.')

  // Extract only the verified bytes. Never run a CLI from the supplied archive.
  execFileSync(
    'tar',
    ['-xzf', '-', '--strip-components=2', '-C', snapshot, 'package/template/vendor'],
    { input },
  )
  maintain('upgrade', args, snapshot)
  if (!process.exitCode && !args.includes('--json'))
    console.log(
      'For rollback, restore the saved vendor tree and lockfile together, then run npm ci in the original link mode.',
    )
} catch (error) {
  if (process.argv.includes('--json'))
    console.log(JSON.stringify({ target, applied: false, changes: [], issues: [error.message] }))
  else console.error(error.message)
  process.exitCode = 1
} finally {
  rmSync(snapshot, { recursive: true, force: true })
}
