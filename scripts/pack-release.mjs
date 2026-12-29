import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { buildStable } from './stable.mjs'

const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const { version, engines, homepage } = json('package.json')
const registry = process.argv.includes('--npm')
const output = resolve('dist/development', registry ? 'npm' : 'release', version)
const temp = mkdtempSync(join(tmpdir(), 'bingox-pack-'))
const checksums = []
try {
  const packages = buildStable(join(temp, 'stable'))
  if (process.argv[2] === '--starter') {
    execFileSync(
      process.execPath,
      [join(packages, 'create-bingox/index.mjs'), ...process.argv.slice(3)],
      { stdio: 'inherit' },
    )
  } else {
    mkdirSync(output, { recursive: true })
    assemble(packages)
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}

function assemble(packages) {
  const manifests = readdirSync(packages, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((dir) => [dir, json(join(packages, dir, 'package.json'))])
  const names = new Set(manifests.map(([, pkg]) => pkg.name))
  for (const [dir, pkg] of manifests) {
    if (registry && dir !== 'create-bingox') continue
    const src = resolve(packages, dir)
    const dest = join(temp, dir)
    assert.equal(pkg.version, version, pkg.name)
    assert.equal(pkg.license, 'MIT')
    mkdirSync(dest)
    copyFileSync('LICENSE', join(dest, 'LICENSE'))
    pkg.repository = {
      type: 'git',
      url: 'git+https://github.com/ClarkPgOne/bingox.git',
      directory: 'packages/' + dir,
    }
    pkg.homepage = homepage
    if (dir === 'create-bingox') {
      // Assemble the starter once. npm ignores nested .gitignore files.
      execFileSync(process.execPath, [join(src, 'index.mjs'), join(dest, 'template')])
      rmSync(join(dest, 'template', '.gitignore'))
      copyFileSync(join(src, 'portable.mjs'), join(dest, 'index.mjs'))
      for (const file of ['destination.mjs', 'upgrade.mjs'])
        copyFileSync(join(src, file), join(dest, file))
      pkg.files = ['index.mjs', 'destination.mjs', 'upgrade.mjs', 'template']
      pkg.engines = engines
      delete pkg.dependencies
      delete pkg.devDependencies
    } else {
      const dist = join(dest, 'dist')
      mkdirSync(dist)
      // Package from the package's source file list to exclude stale compiler output.
      for (const name of readdirSync(join(src, 'src'))) {
        if (!name.endsWith('.ts')) continue
        for (const suffix of ['.js', '.d.ts']) {
          const path = name.slice(0, -3) + suffix
          const code = readFileSync(join(src, 'dist', path), 'utf8').replace(
            /\/\/# sourceMappingURL=.*/g,
            '',
          )
          writeFileSync(join(dist, path), code)
        }
      }
      if (dir === 'core')
        for (const file of ['form.css', 'dense.css'])
          copyFileSync(join(src, file), join(dest, file))
      for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
        if (spec === 'workspace:*' && names.has(name)) pkg.dependencies[name] = version
      }
    }
    if (registry) {
      // The portable core embeds the scheduler, reactivity and DOM bindings.
      // Keep the starter's nested manifests private, even in a public package.
      const core = join(dest, 'template/vendor/core')
      publishable(
        core,
        'core',
        'bingox',
        'Reactive UI bindings and a direct DOM runtime for TypeScript and JavaScript',
      )
      publishable(
        dest,
        dir,
        'create-bingox',
        'Create a BingoX application with TypeScript, JSX and Vite',
        pkg,
      )
    } else pack(dest, pkg)
  }
  assert.equal(checksums.length, registry ? 2 : manifests.length)
  writeFileSync(join(output, 'SHA256SUMS'), checksums.join('\n') + '\n')
  console.log('Packed ' + checksums.length + ' packages into ' + output)
}

function publishable(
  source,
  dir,
  name,
  description,
  original = json(join(source, 'package.json')),
) {
  const dest = join(temp, 'npm-' + name)
  cpSync(source, dest, { recursive: true })
  const pkg = { ...original }
  assert.equal(pkg.name, name)
  assert.equal(pkg.version, version)
  assert.equal(pkg.private, true)
  assert.equal(pkg.license, 'MIT')
  assert.ok(!pkg.scripts && !pkg.dependencies && !pkg.peerDependencies && !pkg.optionalDependencies)
  delete pkg.private
  pkg.description = description
  pkg.repository = {
    type: 'git',
    url: 'git+https://github.com/ClarkPgOne/bingox.git',
    directory: 'packages/' + dir,
  }
  pkg.homepage = homepage
  pkg.bugs = { url: 'https://github.com/ClarkPgOne/bingox/issues' }
  pkg.publishConfig = { registry: 'https://registry.npmjs.org/', access: 'public' }
  copyFileSync(join('packages', dir, 'README.md'), join(dest, 'README.md'))
  pack(dest, pkg)
}

function pack(dest, pkg) {
  if (pkg.name === 'bingox')
    assert.deepEqual(
      Object.keys(pkg.exports),
      Object.keys(json(join(temp, 'stable/packages/core/package.json')).exports),
    )
  const manifest = JSON.stringify(pkg, null, 2) + '\n'
  assert.ok(!manifest.includes('workspace:'), pkg.name)
  writeFileSync(join(dest, 'package.json'), manifest)
  const [archive] = JSON.parse(
    execFileSync(
      'npm',
      ['pack', '--json', '--offline', '--ignore-scripts', '--pack-destination', output],
      {
        cwd: dest,
        encoding: 'utf8',
        env: { ...process.env, npm_config_cache: join(temp, 'cache') },
      },
    ),
  )
  const files = new Set(archive.files.map((f) => f.path))
  for (const path of files) {
    if (path.endsWith('.js') || path.endsWith('.d.ts')) {
      const source = readFileSync(join(dest, path), 'utf8')
      assert.doesNotMatch(source, /bingox-pack-[\w-]+[\\/]|\/Users\/|\/home\/runner\//, path)
      assert.doesNotMatch(source, /@preview-/, pkg.name + ' contains preview markers in ' + path)
    }
  }
  assert.ok(files.has('LICENSE') && files.has('package.json'))
  if (registry) {
    assert.ok(files.has('README.md'))
    assert.equal(archive.name, pkg.name)
    assert.equal(archive.version, version)
    for (const path of files)
      assert.doesNotMatch(path, /(^|\/)(node_modules|\.env[^/]*|\.npmrc|\.git|\.DS_Store)(\/|$)/)
  }
  for (const entry of Object.values(pkg.exports ?? {})) {
    for (const file of typeof entry === 'string' ? [entry] : Object.values(entry)) {
      assert.ok(files.has(file.slice(2)), pkg.name + ' missing ' + file)
    }
  }
  const digest = createHash('sha256')
    .update(readFileSync(join(output, archive.filename)))
    .digest('hex')
  checksums.push(digest + '  ' + archive.filename)
}
