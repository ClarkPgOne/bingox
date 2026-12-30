// @vitest-environment node
import { afterAll, beforeAll, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const temp = mkdtempSync(join(tmpdir(), 'bingox-upgrade-cli-'))
const starter = join(temp, 'starter')
const cli = resolve('packages/create-bingox/index.mjs')
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'))

beforeAll(() => {
  const result = run(starter)
  expect(result.status, result.stderr).toBe(0)
})
afterAll(() => rmSync(temp, { recursive: true, force: true }))

function project() {
  const root = mkdtempSync(join(temp, 'app-'))
  cpSync(starter, root, { recursive: true })
  writeFileSync(join(root, 'vite.config.ts'), '// Configuration specific to this application.\n')
  writeFileSync(join(root, 'src/main.tsx'), '// Local project edits.\n')
  return root
}

function inventory(root: string) {
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true }).map((entry) => {
      const path = join(entry.parentPath, entry.name)
      return [
        path.slice(root.length),
        entry.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : null,
      ]
    }),
  )
}

function command(project: string, action: string, ...flags: string[]) {
  const result = run(action, project, '--json', ...flags)
  expect(result.stdout, result.stderr).toContain('"issues"')
  const report = JSON.parse(result.stdout)
  expect(result.status).toBe(report.issues.length ? 1 : 0)
  return report
}

it('inspects an uninstalled application, previews by default and skips a matching version', () => {
  const root = project()
  const original = inventory(root)
  for (const [cmd, ...args] of [['doctor'], ['upgrade'], ['upgrade', '--apply']]) {
    expect(command(root, cmd!, ...args)).toMatchObject({
      mode: 'not installed',
      changes: [],
      issues: [],
      applied: false,
    })
    expect(inventory(root)).toEqual(original)
  }
})

it('refuses local vendor edits, mixed versions and non-vendor dependencies', () => {
  const root = project()
  const vendor = join(root, 'vendor/router/package.json')
  writeFileSync(vendor, JSON.stringify({ ...read(vendor), version: '0.0.1' }))
  writeFileSync(join(root, 'vendor/core/local.js'), 'export default 42')
  const pkg = join(root, 'package.json')
  const app = read(pkg)
  app.dependencies.bingox = 'latest'
  writeFileSync(pkg, JSON.stringify(app))
  const original = inventory(root)
  const report = command(root, 'upgrade', '--apply')
  expect(report.applied).toBe(false)
  expect(report.issues.join('\n')).toMatch(/Local edits .*vendor\/core/)
  expect(report.issues.join('\n')).toContain('Mixed BingoX vendor versions')
  expect(report.issues.join('\n')).toContain('Expected bingox to use file:vendor/core')
  expect(inventory(root)).toEqual(original)
})

it.each(['1.3.1', '1.8.0', '1.8.1', '1.9.0'])(
  'requires the actual %s snapshot even when all vendor versions agree',
  (version) => {
    const root = project()
    for (const id of ['core', 'router', 'store', 'vite-plugin']) {
      const path = join(root, 'vendor', id, 'package.json')
      const pkg = read(path)
      pkg.version = version
      if (pkg.peerDependencies?.bingox) pkg.peerDependencies.bingox = pkg.version
      writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n')
    }
    writeFileSync(join(root, 'vendor/core/local.js'), 'export default 42')
    expectRefusal(root, /Local edits .*vendor\/core/)
  },
)

it('rejects runtime aliases, other lockfiles and conflicting arguments before modifying the app', () => {
  const root = project()
  const file = join(root, 'package.json')
  const manifest = read(file)
  manifest.dependencies.alias = 'npm:bingox@1.2.0'
  writeFileSync(file, JSON.stringify(manifest))
  writeFileSync(join(root, 'pnpm-lock.yaml'), '')
  const original = inventory(root)
  const report = command(root, 'upgrade', '--apply')
  expect(report.issues).toContain('Duplicate BingoX runtime in dependencies as alias')
  expect(report.issues).toContain('Unsupported package manager lockfile pnpm-lock.yaml')
  for (const flags of [
    ['--apply', '--dry-run'],
    ['--apply', '--force'],
  ]) {
    const invalid = command(root, 'upgrade', ...flags)
    expect(invalid.applied).toBe(false)
    expect(invalid.issues).toHaveLength(1)
  }
  expect(inventory(root)).toEqual(original)
})

it('refuses local path aliases and optional overrides before npm generates a lock', () => {
  const root = project()
  const file = join(root, 'package.json')
  const app = read(file)
  app.dependencies.extra = './vendor/core'
  app.devDependencies.extraPlugin = 'file:./vendor/router/../vite-plugin/'
  app.optionalDependencies = { '@bingox/store': '^1.2.0', another: 'npm:@bingox/router@1.2.0' }
  writeFileSync(file, JSON.stringify(app))
  const original = inventory(root)
  for (const [action, ...flags] of [['doctor'], ['upgrade', '--apply']]) {
    const report = command(root, action!, ...flags)
    expect(report.issues).toEqual(
      expect.arrayContaining([
        'Duplicate BingoX runtime in dependencies as extra',
        'Duplicate @bingox/vite-plugin in devDependencies as extraPlugin',
        'Duplicate @bingox/store in optionalDependencies as @bingox/store',
        'Duplicate @bingox/router in optionalDependencies as another',
      ]),
    )
    expect(report.applied).toBe(false)
    expect(inventory(root)).toEqual(original)
  }
})

function expectRefusal(root: string, reason: RegExp) {
  const original = inventory(root)
  for (const [cmd, ...flags] of [['doctor'], ['upgrade', '--apply']]) {
    const report = command(root, cmd!, ...flags)
    expect(report.issues.join('\n')).toMatch(reason)
    expect(report.applied).toBe(false)
    expect(inventory(root)).toEqual(original)
  }
}

it('checks a copied runtime by its local manifest before the first install', () => {
  const root = project()
  cpSync(join(root, 'vendor/core'), join(root, 'old-runtime'), { recursive: true })
  const file = join(root, 'package.json')
  const app = read(file)
  app.dependencies.legacy = 'file:old-runtime'
  writeFileSync(file, JSON.stringify(app))
  expectRefusal(root, /Duplicate BingoX runtime .*legacy/)
})

it('stops when a local package cannot be inspected', () => {
  const root = project()
  const file = join(root, 'package.json')
  const app = read(file)
  app.dependencies.widget = 'file:missing.tgz'
  writeFileSync(file, JSON.stringify(app))
  expectRefusal(root, /inspect.*widget/)
})

// Give each npm workspace pattern its own project and timeout. Each case invokes
// the portable CLI three times, including the no-write check for a failed apply.
it.each([
  { kind: 'exact', workspaces: ['packages/member'] },
  { kind: 'object', workspaces: { packages: ['packages/*'] } },
  { kind: 'rooted', workspaces: ['/packages/*'] },
  { kind: 'double negation', workspaces: ['!!packages/member'] },
  { kind: 'Windows', workspaces: ['.\\packages\\*'] },
])('distinguishes workspace members before install with a $kind pattern', ({ workspaces }) => {
  const parent = mkdtempSync(join(temp, 'workspace-'))
  const member = join(parent, 'packages', 'member')
  const other = join(parent, 'other')
  mkdirSync(join(parent, 'packages'))
  cpSync(starter, member, { recursive: true })
  cpSync(starter, other, { recursive: true })
  writeFileSync(join(parent, 'package.json'), JSON.stringify({ private: true, workspaces }))
  expectRefusal(member, /workspace member/)
  expect(command(other, 'doctor').issues).toEqual([])
})

it('applies later workspace inclusions to a whole matching exclusion, keeping unrelated exclusions', () => {
  const parent = mkdtempSync(join(temp, 'workspace-'))
  const member = join(parent, 'packages/shop')
  mkdirSync(join(parent, 'packages'))
  cpSync(starter, member, { recursive: true })
  mkdirSync(join(parent, 'packages/sales'))
  writeFileSync(join(parent, 'packages/sales/package.json'), '{"name":"sales"}')
  const manifest = join(parent, 'package.json')
  const setPatterns = (patterns: string[]) =>
    writeFileSync(manifest, JSON.stringify({ private: true, workspaces: patterns }))
  setPatterns(['packages/*', '!packages/s*', 'packages/sales'])
  const members = spawnSync('npm', ['pkg', 'get', 'name', '--workspaces'], {
    cwd: parent,
    encoding: 'utf8',
    env: { ...process.env, npm_config_offline: 'true', npm_config_cache: join(temp, 'npm-cache') },
  })
  expect(members.status, members.stderr).toBe(0)
  const name = read(join(member, 'package.json')).name
  expect(JSON.parse(members.stdout)[name]).toBe(name)
  expectRefusal(member, /workspace member/)
  for (const patterns of [
    ['packages/*', '!packages/shop'],
    ['packages/*', '!packages/s*', 'packages/demo'],
    ['packages/*', '!packages/s*', 'packages/sales', '!packages/shop'],
  ]) {
    setPatterns(patterns)
    expect(command(member, 'doctor').issues).toEqual([])
  }
})

it('checks dependency pins in local widgets, including optional overrides and runtime aliases', () => {
  const root = project()
  const file = join(root, 'package.json')
  const app = read(file)
  app.dependencies.widget = 'file:widget'
  writeFileSync(file, JSON.stringify(app))
  mkdirSync(join(root, 'widget'))
  const widget = join(root, 'widget/package.json')
  const pin = (dependencies: object, optionalDependencies?: object) =>
    writeFileSync(
      widget,
      JSON.stringify({ name: 'order-widget', dependencies, optionalDependencies }),
    )
  const target = read(join(root, 'vendor/core/package.json')).version
  pin({ bingox: '1.2.0' })
  expectRefusal(root, /order-widget.*bingox@1\.2\.0/)
  pin({ bingox: '1.2.0' }, { bingox: '1.2.0 || ' + target })
  expect(command(root, 'doctor').issues).toEqual([])
  pin({ bingox: target }, { bingox: '1.2.0' })
  expectRefusal(root, /order-widget.*bingox@1\.2\.0/)
  pin({ legacy: 'npm:bingox@1.2.0' })
  expectRefusal(root, /order-widget.*legacy|legacy.*order-widget/)
})

it('rejects incoming peer pins and respects ranges that explicitly accept the candidate', () => {
  const root = project()
  const file = join(root, 'package.json')
  const app = read(file)
  app.dependencies.widget = 'file:./widget'
  writeFileSync(file, JSON.stringify(app))
  mkdirSync(join(root, 'widget'))
  const widget = join(root, 'widget/package.json')
  const pin = (range: string) =>
    writeFileSync(
      widget,
      JSON.stringify({ name: 'order-widget', peerDependencies: { bingox: range } }),
    )
  const target = read(join(root, 'vendor/core/package.json')).version
  pin('1.2.0')
  expectRefusal(root, /order-widget.*bingox.*1\.2\.0/)
  pin('^1.2.0')
  expect(command(root, 'doctor').issues.length > 0).toBe(target.includes('-'))
  pin('1.2.0 || >=' + target)
  expect(command(root, 'doctor').issues).toEqual([])
})

function copiedLock(root: string) {
  const app = read(join(root, 'package.json'))
  const packages: Record<string, Record<string, unknown>> = { '': app }
  for (const [name, source] of Object.entries({ ...app.dependencies, ...app.devDependencies })) {
    if (typeof source === 'string' && source.startsWith('file:vendor/')) {
      const pkg = read(join(root, source.slice(5), 'package.json'))
      packages['node_modules/' + name] = { ...pkg, resolved: source }
    }
  }
  const file = join(root, 'package-lock.json')
  const save = () => writeFileSync(file, JSON.stringify({ lockfileVersion: 3, packages }))
  return { packages, save }
}

it('checks transitive dependencies, optional dependencies and peers in the npm lock', () => {
  const root = project()
  const { packages, save } = copiedLock(root)
  save()
  expect(command(root, 'doctor').issues).toEqual([])
  const path = 'node_modules/dashboard/node_modules/widget'
  for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    packages[path] = { [group]: { '@bingox/router': '~1.2.0' } }
    save()
    expectRefusal(root, /widget.*@bingox\/router.*~1\.2\.0/)
  }
  // This widget uses its parent's compatible private router. Replacing the
  // app's router does not change that edge. Nested runtimes remain forbidden.
  const privateRouter = 'node_modules/dashboard/node_modules/@bingox/router'
  packages[privateRouter] = { version: '1.2.0' }
  packages[path] = { dependencies: { '@bingox/router': '~1.2.0' } }
  save()
  expect(command(root, 'doctor').issues).toEqual([])
  delete packages[privateRouter]
  const target = read(join(root, 'vendor/router/package.json')).version
  packages[path] = { dependencies: { '@bingox/router': '^1.2.0 || ' + target } }
  save()
  expect(command(root, 'doctor').issues).toEqual([])
})

it('does not resolve a peer to a private copy inside the requesting package', () => {
  const root = project()
  const { packages, save } = copiedLock(root)
  const widget = 'node_modules/@team/widget'
  packages[widget + '/node_modules/@bingox/router'] = { version: '1.6.0' }
  const request = { '@bingox/router': '1.6.0' }
  packages[widget] = { dependencies: request }
  save()
  expect(command(root, 'doctor').issues).toEqual([])
  packages[widget] = { peerDependencies: request }
  save()
  expectRefusal(root, /widget.*peer @bingox\/router@1\.6\.0/)
})

it('rejects stale lockfile package names and optional overrides of managed packages', () => {
  const root = project()
  const { packages, save } = copiedLock(root)
  packages['node_modules/bingox']!.name = 'other-runtime'
  save()
  expectRefusal(root, /Stale bingox in package-lock.json/)
  packages['node_modules/bingox']!.name = 'bingox'
  packages['']!.optionalDependencies = { bingox: '1.7.0' }
  save()
  expectRefusal(root, /bingox.*package-lock.json/)
  delete packages['']!.optionalDependencies
  packages['']!.peerDependencies = { bingox: '1.6.0' }
  save()
  expectRefusal(root, /package-lock.json.*peer bingox@1\.6\.0/)
})

function installedCopies(root: string) {
  const { packages, save } = copiedLock(root)
  for (const [path, pkg] of Object.entries(packages)) {
    if (path)
      cpSync(join(root, String(pkg.resolved).slice(5)), join(root, path), { recursive: true })
  }
  return { packages, save }
}

function packedWidget(root: string, installed = false, name = '@team/widget', peer?: string) {
  const { packages, save } = installed ? installedCopies(root) : copiedLock(root)
  const cwd = mkdtempSync(join(temp, 'widget-'))
  const target = read(join(root, 'vendor/core/package.json')).version
  const pkg = { name, version: '2.0.0', peerDependencies: { bingox: peer ?? target } }
  writeFileSync(join(cwd, 'package.json'), JSON.stringify(pkg))
  const result = spawnSync('npm', ['pack', '--offline', '--ignore-scripts', '--silent'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, npm_config_cache: join(temp, 'npm-cache') },
  })
  expect(result.status, result.stderr).toBe(0)
  const archive = join(root, 'public/widget.tgz')
  mkdirSync(join(root, 'public'))
  cpSync(join(cwd, result.stdout.trim()), archive)
  const location = 'node_modules/@team/widget'
  const resolved = 'file:public/widget.tgz'
  const lock = {
    version: pkg.version,
    peerDependencies: pkg.peerDependencies,
    resolved,
    integrity: 'sha512-' + createHash('sha512').update(readFileSync(archive)).digest('base64'),
  }
  const app = read(join(root, 'package.json'))
  app.dependencies['@team/widget'] = resolved
  writeFileSync(join(root, 'package.json'), JSON.stringify(app))
  packages[''] = app
  packages[location] = lock
  save()
  if (installed) {
    mkdirSync(join(root, location), { recursive: true })
    writeFileSync(join(root, location, 'package.json'), JSON.stringify(pkg))
    cpSync(join(root, 'package-lock.json'), join(root, 'node_modules/.package-lock.json'))
  }
  return { archive, location, lock, pkg, save }
}

it('reads a locked local npm archive before installation and rejects changed bytes', () => {
  const root = project()
  const { archive, lock, save } = packedWidget(root)
  const original = inventory(root)
  expect(command(root, 'upgrade', '--dry-run').issues).toEqual([])
  expect(inventory(root)).toEqual(original)
  writeFileSync(archive, 'stale download')
  expectRefusal(root, /Archive integrity/)
  lock.integrity = 'sha512-' + createHash('sha512').update(readFileSync(archive)).digest('base64')
  save()
  expectRefusal(root, /Cannot inspect local dependency @team\/widget/)
})

it('compares the archive, both npm locks and the installed manifest', () => {
  const root = project()
  const { location, pkg } = packedWidget(root, true)
  expect(command(root, 'doctor').issues).toEqual([])
  const file = join(root, location, 'package.json')
  writeFileSync(file, JSON.stringify({ ...pkg, version: '2.0.1' }))
  expectRefusal(root, /stale installed manifest/)
  writeFileSync(file, JSON.stringify(pkg))
  const hidden = join(root, 'node_modules/.package-lock.json')
  const data = read(hidden)
  data.packages[location].resolved = 'file:old.tgz'
  writeFileSync(hidden, JSON.stringify(data))
  expectRefusal(root, /metadata differs from node_modules\/.package-lock.json/)
})

it('checks actual archive peers even when the lock has different metadata', () => {
  const root = project()
  const { lock, save } = packedWidget(root, false, '@team/widget', '0.1.0')
  expectRefusal(root, /widget.*peer bingox@0\.1\.0/)
  lock.peerDependencies.bingox = read(join(root, 'vendor/core/package.json')).version
  save()
  expectRefusal(root, /metadata differs from package-lock.json/)
})

it('refuses a local archive containing a renamed BingoX runtime', () => {
  const root = project()
  packedWidget(root, false, 'bingox')
  expectRefusal(root, /Duplicate BingoX runtime/)
})

// Keep each installed manifest independent. Each refusal starts two CLI processes
// and compares the complete project inventory after each one.
function installedWidget() {
  const root = project()
  const { packages, save } = installedCopies(root)
  const widget = 'node_modules/@team/widget'
  mkdirSync(join(root, widget), { recursive: true })
  const compatible = { bingox: read(join(root, 'vendor/core/package.json')).version }
  packages[widget] = { version: '1.0.0', peerDependencies: compatible }
  save()
  const file = join(root, widget, 'package.json')
  return { root, file, compatible }
}

it('checks installed widget pins missing from stale npm locks', () => {
  const { root, file } = installedWidget()
  writeFileSync(
    file,
    JSON.stringify({ name: '@team/widget', peerDependencies: { bingox: '1.6.0' } }),
  )
  expectRefusal(root, /widget.*peer bingox@1\.6\.0/)
})

it('rejects an installed runtime alias missing from a stale npm lock', () => {
  const { root, file } = installedWidget()
  writeFileSync(file, JSON.stringify({ name: 'bingox', version: '1.7.0' }))
  expectRefusal(root, /Duplicate BingoX runtime.*widget/)
})

it('accepts a compatible installed widget when the lock agrees', () => {
  const { root, file, compatible } = installedWidget()
  writeFileSync(file, JSON.stringify({ name: '@team/widget', peerDependencies: compatible }))
  expect(command(root, 'doctor').issues).toEqual([])
})

it.each(['linked', 'copied'])(
  'checks the private dependency of a %s widget on disk despite a stale lock',
  (mode) => {
    const root = project()
    const { packages, save } = installedCopies(root)
    const installed = 'node_modules/widget'
    const widget = mode === 'linked' ? 'widget' : installed
    if (mode === 'linked') {
      const file = join(root, 'package.json')
      const app = read(file)
      app.dependencies.widget = 'file:widget'
      writeFileSync(file, JSON.stringify(app))
      packages[''] = app
      packages[installed] = { link: true, resolved: widget }
      symlinkSync('../widget', join(root, installed), 'dir')
    }
    const router = widget + '/node_modules/@bingox/router'
    const pkg = { name: 'widget', dependencies: { '@bingox/router': '~1.7.0' } }
    packages[widget] = pkg
    packages[router] = { version: '1.7.0' }
    save()
    mkdirSync(join(root, widget), { recursive: true })
    writeFileSync(join(root, widget, 'package.json'), JSON.stringify(pkg))
    expectRefusal(root, /widget.*@bingox\/router@~1\.7\.0/)
    mkdirSync(join(root, router), { recursive: true })
    const setVersion = (version: string) =>
      writeFileSync(
        join(root, router, 'package.json'),
        JSON.stringify({ name: '@bingox/router', version }),
      )
    setVersion('1.7.0')
    expect(command(root, 'doctor').issues).toEqual([])
    setVersion('1.6.0')
    expectRefusal(root, /widget.*@bingox\/router@~1\.7\.0.*1\.6\.0/)
    if (mode === 'linked') {
      setVersion('1.7.0')
      rmSync(join(root, installed))
      mkdirSync(join(root, 'other'))
      symlinkSync('../other', join(root, installed), 'dir')
      expectRefusal(root, /Unexpected link for node_modules\/widget/)
    }
  },
)

it('reports stale package pins and duplicate runtimes on disk and in the npm lock', () => {
  const root = project()
  const duplicate = join(root, 'node_modules', 'some-dep', 'node_modules', 'bingox')
  mkdirSync(duplicate, { recursive: true })
  const lock = join(root, 'package-lock.json')
  const packages = {
    '': read(join(root, 'package.json')),
    'node_modules/bingox': { version: '1.0.0', resolved: 'file:vendor/core' },
    'node_modules/extra/node_modules/bingox': { version: '1.1.0' },
    'node_modules/alias': { link: true, resolved: 'vendor/core' },
  }
  writeFileSync(lock, JSON.stringify({ lockfileVersion: 3, packages }))
  const original = inventory(root)
  const report = command(root, 'upgrade', '--dry-run')
  expect(report.issues).toContain('Stale bingox in package-lock.json')
  expect(report.issues).toContain(
    'Duplicate BingoX runtime at node_modules/alias in package-lock.json',
  )
  expect(report.issues).toContain(
    'Duplicate BingoX runtime at node_modules/some-dep/node_modules/bingox',
  )
  expect(report.issues.join('\n')).toContain(
    'Duplicate BingoX runtime at node_modules/extra/node_modules/bingox',
  )
  expect(inventory(root)).toEqual(original)
})

it('never follows a directory link inside a managed vendor package or replaces an unfinished upgrade', () => {
  const root = project()
  symlinkSync(
    starter,
    join(root, 'vendor/core/extra'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  mkdirSync(join(root, '.bingox-upgrade'))
  const report = command(root, 'upgrade', '--apply')
  expect(report.applied).toBe(false)
  expect(report.issues.join('\n')).toContain('regular file or directory')
  expect(report.issues.join('\n')).toContain('unfinished upgrade')
  expect(existsSync(join(root, '.bingox-upgrade'))).toBe(true)
})

it('rolls back earlier swaps without overwriting a lockfile changed during upgrade', async () => {
  const root = project()
  const locks = ['package-lock.json', 'node_modules/.package-lock.json']
  mkdirSync(join(root, 'node_modules'))
  const changes = locks.map((path, index) => {
    const content = JSON.stringify({ lockfileVersion: 3, index })
    writeFileSync(join(root, path), content)
    return { path, content: '{}', original: createHash('sha256').update(content).digest('hex') }
  })
  writeFileSync(join(root, locks[1]!), 'external change')
  const original = inventory(root)
  const { replacePackages } = await import(
    pathToFileURL(resolve('packages/create-bingox/upgrade.mjs')).href
  )
  expect(() => replacePackages(root, changes, () => {})).toThrow(
    /Changed during upgrade at node_modules/,
  )
  expect(inventory(root)).toEqual(original)
})

it('restores replaced directories and the exact original lock after a late verification error', async () => {
  const root = project()
  const lock = join(root, 'package-lock.json')
  const raw = '{"lockfileVersion":3}\n'
  writeFileSync(lock, raw)
  // The transaction uses file hashes and sorted [path, digest] directory records.
  const digest = (bytes: string) => createHash('sha256').update(bytes).digest('hex')
  const folderHash = (file: string) => digest(JSON.stringify(['example', digest(file)]))
  const changes = ['a', 'b'].map((name) => {
    const source = join(temp, 'replacement-' + name)
    mkdirSync(source)
    writeFileSync(join(source, 'example'), 'new')
    mkdirSync(join(root, name))
    writeFileSync(join(root, name, 'example'), 'old')
    return { path: name, source, original: folderHash('old'), replacement: folderHash('new') }
  })
  const original = inventory(root)
  const { replacePackages } = await import(
    pathToFileURL(resolve('packages/create-bingox/upgrade.mjs')).href
  )
  const commit = () =>
    replacePackages(
      root,
      [...changes, { path: 'package-lock.json', content: '{}', original: digest(raw) }],
      () => {
        expect(readFileSync(join(root, 'a/example'), 'utf8')).toBe('new')
        expect(readFileSync(lock, 'utf8')).toBe('{}')
        throw Error('Simulated verification error')
      },
    )
  expect(commit).toThrow('Simulated verification error')
  expect(inventory(root)).toEqual(original)
  expect(existsSync(join(root, '.bingox-upgrade'))).toBe(false)
})

it.each([
  'node_modules/unlisted',
  'node_modules/@team/alias',
  'node_modules/widget/node_modules/extra',
])('refuses an unverified installed link at %s without following its target', (path) => {
  const root = project()
  const { save } = installedCopies(root)
  save()
  const legacy = join(root, 'legacy')
  mkdirSync(legacy)
  writeFileSync(
    join(legacy, 'package.json'),
    JSON.stringify({ name: 'legacy', peerDependencies: { bingox: '1.7.0' } }),
  )
  mkdirSync(join(root, path, '..'), { recursive: true })
  symlinkSync(legacy, join(root, path), 'dir')
  expectRefusal(root, /Unverified installed link/)
  expect(command(root, 'upgrade', '--dry-run').issues).toContain(
    'Unverified installed link at ' + path,
  )
})

it.each(['lock', 'installed'] as const)(
  'checks the declared name of a private dependency in the %s tree',
  (source) => {
    const root = project()
    const { packages, save } = installedCopies(root)
    const widget = 'node_modules/widget'
    const path = widget + '/node_modules/@bingox/router'
    const pkg = { name: 'widget', dependencies: { '@bingox/router': '1.7.0' } }
    const router = { name: '@bingox/router', version: '1.7.0' }
    packages[widget] = pkg
    packages[path] = source === 'lock' ? { ...router, name: 'other-router' } : router
    save()
    mkdirSync(join(root, path), { recursive: true })
    writeFileSync(join(root, widget, 'package.json'), JSON.stringify(pkg))
    writeFileSync(
      join(root, path, 'package.json'),
      JSON.stringify(source === 'installed' ? { ...router, name: 'other-router' } : router),
    )
    expectRefusal(root, /Unexpected package name.*@bingox\/router.*other-router/)
    packages[path] = router
    save()
    writeFileSync(join(root, path, 'package.json'), JSON.stringify(router))
    expect(command(root, 'doctor').issues).toEqual([])
  },
)

it.each(['linked', 'copied'])(
  'refuses a linked dependency directory under a %s widget without scanning it',
  (mode) => {
    const root = project()
    const { packages, save } = installedCopies(root)
    const installed = 'node_modules/widget'
    const path = mode === 'linked' ? 'widget' : installed
    if (mode === 'linked') {
      const file = join(root, 'package.json')
      const app = read(file)
      app.dependencies.widget = 'file:widget'
      writeFileSync(file, JSON.stringify(app))
      packages[''] = app
      packages[installed] = { link: true, resolved: path }
      symlinkSync('../widget', join(root, installed), 'dir')
    }
    const pkg = { name: 'widget', version: '1.0.0' }
    packages[path] = pkg
    save()
    mkdirSync(join(root, path), { recursive: true })
    writeFileSync(join(root, path, 'package.json'), JSON.stringify(pkg))
    const modules = path + '/node_modules'
    symlinkSync(join(root, 'node_modules'), join(root, modules), 'dir')
    expectRefusal(root, /Unverified dependency directory/)
    expect(command(root, 'upgrade', '--dry-run').issues).toEqual([
      'Unverified dependency directory at ' + modules,
    ])
  },
)

it.each(['lock', 'installed'])(
  'refuses an unversioned private dependency in the %s tree even if the target satisfies its range',
  (source) => {
    const root = project()
    const { packages, save } = installedCopies(root)
    const widget = 'node_modules/widget'
    const path = widget + '/node_modules/@bingox/router'
    const version = read(join(root, 'vendor/router/package.json')).version
    const pkg = { name: 'widget', dependencies: { '@bingox/router': version } }
    const router = { name: '@bingox/router', version }
    packages[widget] = pkg
    packages[path] = source === 'lock' ? { name: router.name } : { version }
    save()
    mkdirSync(join(root, path), { recursive: true })
    writeFileSync(join(root, widget, 'package.json'), JSON.stringify(pkg))
    writeFileSync(
      join(root, path, 'package.json'),
      JSON.stringify(source === 'installed' ? { name: router.name } : router),
    )
    expectRefusal(root, /Unverified package version.*router/)
  },
)
