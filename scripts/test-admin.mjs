// Optional integration with a sibling Admin checkout and its actual UI tarball.
// The app, npm lock and published peer range are never changed in place.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const {
  values: { project, installed },
} = parseArgs({
  options: {
    project: { type: 'string', default: '../bingox-admin' },
    installed: { type: 'boolean', default: false },
  },
})
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const app = resolve(project)
const manifest = json(join(app, 'package.json'))
assert.equal(manifest.name, 'bingox-admin')
const ui = manifest.dependencies['@bingox/ui']
assert.match(ui, /^file:vendor\/bingox-ui-[\w.-]+\.tgz$/)
const { version } = json('package.json')
const archives = resolve('dist/development/npm', version)
const scratch = mkdtempSync(join(tmpdir(), 'bingox-admin-'))
const run = (cmd, args) => execFileSync(cmd, args, { cwd: scratch, stdio: 'inherit' })
try {
  for (const file of ['src', 'public', 'tests', 'tsconfig.json', 'index.html'])
    cpSync(join(app, file), join(scratch, file), { recursive: true })
  const vendor = join(scratch, 'vendor')
  mkdirSync(vendor)
  run('tar', [
    '-xzf',
    join(archives, 'create-bingox-' + version + '.tgz'),
    '--strip-components=3',
    '-C',
    vendor,
    'package/template/vendor',
  ])
  const file = ui.slice(5)
  cpSync(join(app, file), join(scratch, file))
  if (installed)
    manifest.dependencies.bingox = 'file:' + join(archives, 'bingox-' + version + '.tgz')
  // Test only this prerelease against UI. Its stable peer range excludes development builds.
  if (version.includes('-')) {
    manifest.overrides = { ...manifest.overrides, '@bingox/ui': { bingox: '$bingox' } }
  }
  writeFileSync(join(scratch, 'package.json'), JSON.stringify(manifest, null, 2))
  // Intentionally omit the 1.8 app's dedupe and optimizeDeps workaround.
  writeFileSync(
    join(scratch, 'vite.config.ts'),
    `
 import {defineConfig} from 'vite'
 import bingox from '@bingox/vite-plugin'
 export default defineConfig({base:'/admin/',plugins:[bingox({hot:true})]})
 `,
  )
  run('npm', ['install', '--ignore-scripts', '--no-fund', '--no-audit'])
  const modules = join(scratch, 'node_modules')
  for (const name of ['bingox', '@bingox/router', '@bingox/store', '@bingox/vite-plugin'])
    assert.equal(json(join(modules, name, 'package.json')).version, version, name)
  assert.equal(lstatSync(join(modules, 'bingox')).isSymbolicLink(), !installed)
  console.log(
    'Admin',
    manifest.version,
    'UI',
    json(join(modules, '@bingox/ui/package.json')).version,
    'BingoX',
    version,
    installed ? 'installed' : 'linked',
  )
  run('npm', ['test'])
  run('npm', ['run', 'test:dev'])
  run('npm', ['run', 'test:browser'])
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
