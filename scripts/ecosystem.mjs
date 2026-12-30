// Shared setup for trusted sibling applications. Install only in temporary directories.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const workspace = json('package.json')
export const { version } = workspace
const archives = resolve('dist/development/npm', version)
export const runtime = join(archives, 'bingox-' + version + '.tgz')
export const integrity = (file) =>
  'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64')

export function unpackVendor(scratch) {
  const vendor = join(scratch, 'vendor')
  mkdirSync(vendor)
  execFileSync('tar', [
    '-xzf',
    join(archives, 'create-bingox-' + version + '.tgz'),
    '--strip-components=3',
    '-C',
    vendor,
    'package/template/vendor',
  ])
}

export function run(cwd, ...args) {
  // Local browser filters must not turn a partial suite into a green gate.
  const env = { ...process.env, NO_COLOR: '1' }
  for (const key of ['ENGINE', 'SHOTS', 'BROWSER', 'ALL_BROWSERS', 'FORCE_COLOR']) delete env[key]
  if (args[0] === 'test' && json(join(cwd, 'package.json')).name === '@bingox/ui')
    env.ALL_BROWSERS = '1'
  try {
    const output = execFileSync('npm', args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 16 * 1024 * 1024,
    })
    process.stdout.write(output)
    return output
  } catch (error) {
    if (error.stdout) process.stderr.write(error.stdout)
    throw error
  }
}

export function checkDependencies(scratch, installed) {
  const modules = join(scratch, 'node_modules')
  for (const name of ['bingox', '@bingox/vite-plugin', 'playwright', 'vite']) {
    assert.equal(
      json(join(modules, name, 'package.json')).version,
      name === 'playwright' || name === 'vite' ? workspace.devDependencies[name] : version,
      name,
    )
  }
  assert.equal(
    lstatSync(join(modules, 'bingox')).isSymbolicLink(),
    !installed,
    'Unexpected runtime layout',
  )
}
