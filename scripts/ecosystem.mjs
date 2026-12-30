// Shared setup for trusted sibling applications. Install only in temporary directories.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { createRequire } from 'node:module'

export const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
// Share the CLI's peer semantics, including explicit prerelease opt-in.
const { satisfies } = createRequire(
  new URL('../packages/create-bingox/package.json', import.meta.url),
)('semver')
export const accepts = (range, target = version) =>
  typeof range === 'string' && satisfies(target, range)
const workspace = json('package.json')
export const { version } = workspace
const archives = resolve('dist/development/npm', version)
export const runtime = join(archives, 'bingox-' + version + '.tgz')
export const integrity = (file) =>
  'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64')

// Admin and Motion consume the same immutable archive built with UI's own lock.
// The separate source compilation in test-ui exercises the candidate compiler.
const previewName = 'bingox-ui-0.5.2-dev.8.9.tgz'
const previewIntegrity = new Map([
  [
    previewName,
    'sha512-oFXhiomgvN9CAufcjv+X0N9zF4xqKr78in1M8uARIgH2k8FujFwC3gGHmtIB3Z45FccU2ID3dRRaRTnJ5QdmSA==',
  ],
  [
    'bingox-ui-0.5.2-dev.8.8.tgz',
    'sha512-jAwr35A0FEDa5MLO+ZKikaeOeo8grQS3m81FtcQ0ROc7uA8FwDFQqpaYT4meJqsUr9ar28E605whxh/OOihdXw==',
  ],
])
export function previewArchive(file) {
  const archive = resolve(file || '../bingox-ui/public/' + previewName)
  const expected = previewIntegrity.get(basename(archive))
  if (expected)
    assert.equal(integrity(archive), expected, 'UI preview differs from the pinned build')
  return archive
}

export function unpackVendor(
  scratch,
  starter = join(archives, 'create-bingox-' + version + '.tgz'),
) {
  const vendor = join(scratch, 'vendor')
  mkdirSync(vendor)
  execFileSync('tar', [
    '-xzf',
    starter,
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

export function checkDependencies(scratch, installed, expected = version) {
  const modules = join(scratch, 'node_modules')
  for (const name of ['bingox', '@bingox/vite-plugin', 'playwright', 'vite']) {
    assert.equal(
      json(join(modules, name, 'package.json')).version,
      name === 'playwright' || name === 'vite' ? workspace.devDependencies[name] : expected,
      name,
    )
  }
  assert.equal(
    lstatSync(join(modules, 'bingox')).isSymbolicLink(),
    !installed,
    'Unexpected runtime layout',
  )
}
