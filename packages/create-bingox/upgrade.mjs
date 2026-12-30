import { createHash } from 'node:crypto'
import {
  cpSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, matchesGlob, posix, relative, resolve } from 'node:path'
import semver from 'semver'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { gunzipSync } from 'node:zlib'

// SHA-256 of each unmodified template/vendor directory in a known starter.
// Add the verified package inventories when a new version becomes a baseline.
// Never take an unknown app's word for its own original checksum.
const snapshots = new Map([
  [
    '1.0.0',
    {
      core: '86449451ede353cafbc883f488bd44b802c63f5ed640d4e0cb8d5586b0856003',
      router: 'bce25901301afe8b8a303f2ac9b0b733c66f0209aca7c32f001030cac03eda68',
      store: 'b999331e85771525fbcf048b0fc2bdf838efdb74974b2669280f268cbcc0e336',
      'vite-plugin': 'fab0f91ca8246a472d592cc3490d7952085f6acf46027acb6ab7216f3b8eb1e0',
    },
  ],
  [
    '1.1.0',
    {
      core: '06abd4353c6937217c4aaef0de98625bb6f4c43804be93c001ac40167cc7eee4',
      router: '9cff4738c4d1e800d5651c60b1c952ff1881c2c9faeadf62dee0f27944bfa958',
      store: '905cb4c8b31832dc5433dac44653e1aa29b1f2c3fa783cef33f48df9852b0de4',
      'vite-plugin': '4aeb2b22b5f8a223abb5fc64a15f79c8df239f6cf7f748182a028b3708933b71',
    },
  ],
  [
    '1.2.0',
    {
      core: 'd5fc6c72a05b84cf174759909b70d5b64481b72a19738d0f29ff37c8565c9a3f',
      router: 'c50f4025f5661e017a2e97b1def4961ecddd2c60c5547acc26fdec369e5b1957',
      store: '1a7e3070d2960ba09ed66762a7058f8b0fc0c4b41a12b9014c0f2971f7350bee',
      'vite-plugin': '6bc9b83d6fb5574b24039f42e6bf5dc500f63639f23f08bec166c89ddf817e33',
    },
  ],
  [
    '1.3.0',
    {
      core: 'a51828cd7e1c5e85e10d5c014b6f6befed67704f9058c48547d172f3ea1a5d42',
      router: '75141352b6cc80160f63dbabbc2a8219b12b2d276308999cd9112cfc88b94435',
      store: '4699c168ed066d7f7e7e8e2b66aa92a471045547ded2b1a7a9aea939ae44d9a2',
      'vite-plugin': 'd3885dc16cc9ef0f36e5b4b812feffc3dcbf1bbacb96f457477813c49d8f1364',
    },
  ],
  // Unpublished local patch. Only the verified snapshot is recognized.
  // create-bingox-1.3.1.tgz SHA-256 547200819cc5e953ea9f80632c9e2ae24edd253f059594ad0301fe5a09e8092d
  [
    '1.3.1',
    {
      core: '463b932eb2b74e3213ef0ea41debf4d40f8a247bbeae760ddae0a1380ff47c69',
      router: '6e1a051c8cac27e24b807741056679c03855919c42396fa25b7aeb50acb86e92',
      store: 'c0d6ab04eba1483fb954f56460db259d5df18bd9d96cc9dd2fa9d31b3e5715b5',
      'vite-plugin': '01bca3fcb31f08c4910eeab4ee31c4162b2b3022d7f0c80fd0e9234a1417ce3e',
    },
  ],
  [
    '1.7.0',
    {
      core: 'b484f907b4844809cdf467364daeee1112d61cc79908ed0bb2b910b83c9718f1',
      router: '7100fa691862b934149c9c1c3009b8c39f390ec61144354bbe97690d76850a3f',
      store: '39187d79844da56e81e30efa23ac3b429a9c0b09d4185cf16ca8900cb6cba76c',
      'vite-plugin': 'b3f579b72ca918863bc00284b1153c6a8c169b4940aadd3bf1beabc68b7434fa',
    },
  ],
  [
    '1.8.0',
    {
      core: '139e064e295349484294a99de69b637ae90772a719bf18a7a58045049160f83e',
      router: 'fcf077303635897441254867f64454868c8be37fe32c3b1146f12f50c30adaf2',
      store: 'cf9c389cd63de736937a20ff209b351adc54a5c2eb44f066d382b98823e32625',
      'vite-plugin': '52c074edb00679b61197aee108017a8ac8c7baffa923488033189200549e9912',
    },
  ],
  [
    '1.8.1',
    {
      core: 'e7d3752c01e033b26fb2d21190ea69fdf47e8a92123eb98b12986193b84fda91',
      router: '5e4e26648aa2dd20bf9d2d2f8dfa3668d7d03108c315688d5f0cbae986df0408',
      store: '5f4b5887540db041ccc14c7448149dcf31e04dafa7b123f6bb6b58b64077fa6c',
      'vite-plugin': '6b429ddcbca31b755aacbc8f1569fdcb7eeacc8718692daa1b7dc38eaee70cf0',
    },
  ],
  [
    '1.9.0',
    {
      core: '05e753d1dcb49d05f2127083ed264d39af6e20efe568557a090a89790f360d2e',
      router: '23278ced16d36a7a9255b623fc2f23f60550081e29a29604e81719f84c47c820',
      store: 'f6adbbbff30f73dcd44b4fef0207bd298f41bd455df204a73a7cd6b8d10ef002',
      'vite-plugin': '67396c8e7158818f2cb69a1e6198f200d94eb0f6ab8a92ca5156481c0d9cea25',
    },
  ],
])
const packageName = (id) => (id === 'core' ? 'bingox' : '@bingox/' + id)
const duplicate = (name) => 'Duplicate ' + (name === 'bingox' ? 'BingoX runtime' : name)
const stat = (file) => lstatSync(file, { throwIfNoEntry: false })
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

function fingerprint(root) {
  const entries = []
  function visit(relative) {
    const path = join(root, relative)
    const item = stat(path)
    if (item?.isDirectory()) {
      if (relative) entries.push([relative, null])
      for (const child of readdirSync(path)) visit(relative ? relative + '/' + child : child)
    } else if (item?.isFile()) entries.push([relative, hash(readFileSync(path))])
    else throw Error('Expected a regular file or directory at ' + path)
  }
  visit('')
  const digest = createHash('sha256')
  for (const entry of entries.sort(([a], [b]) => (a < b ? -1 : 1)))
    digest.update(JSON.stringify(entry))
  return digest.digest('hex')
}

function read(file) {
  if (!stat(file)?.isFile()) throw Error('Missing or unsafe file ' + file)
  return readFileSync(file, 'utf8')
}
const manifest = (dir) => JSON.parse(read(join(dir, 'package.json')))

// Only accept the regular-file USTAR subset produced by npm pack. Read the
// manifest in memory, without extracting anything or invoking package scripts.
function archiveManifest(root, path, integrity) {
  const parts = path.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\\:%]/.test(part)))
    throw Error('Expected a project-relative archive path')
  const file = parts.pop()
  for (const part of parts) {
    root = join(root, part)
    if (!stat(root)?.isDirectory()) throw Error('Missing or unsafe archive directory')
  }
  const source = join(root, file)
  const item = stat(source)
  if (!item?.isFile() || item.size > 32 * 1024 * 1024)
    throw Error('Missing, linked or oversized archive')
  const packed = readFileSync(source)
  if (integrity !== 'sha512-' + createHash('sha512').update(packed).digest('base64'))
    throw Error('Archive integrity does not match package-lock.json')
  const tar = gunzipSync(packed, { maxOutputLength: 128 * 1024 * 1024 })
  const octal = (field) => {
    const value = field.toString('latin1').replace(/[ \0]+$/, '')
    if (!/^[0-7]+$/.test(value)) throw Error('Invalid tar header')
    return parseInt(value, 8)
  }
  let pkg
  for (let i = 0; i + 1024 <= tar.length;) {
    const block = tar.subarray(i, i + 512)
    if (block.every((byte) => byte === 0)) {
      if (pkg && tar.length % 512 === 0 && tar.subarray(i).every((byte) => byte === 0)) return pkg
      break
    }
    const sum = block.reduce((n, byte, index) => n + (index >= 148 && index < 156 ? 32 : byte), 0)
    if (
      sum !== octal(block.subarray(148, 156)) ||
      block.toString('latin1', 257, 263) !== 'ustar\0' ||
      block.toString('latin1', 263, 265) !== '00' ||
      block[156] !== 0x30 || // Regular file
      block[345] !== 0 // No extended path prefix
    )
      throw Error('Unsupported tar entry')
    const name = block.toString('utf8', 0, 100).replace(/\0+$/, '')
    const size = octal(block.subarray(124, 136))
    i += 512
    if (
      !name.startsWith('package/') ||
      /[\0\\:]/.test(name) ||
      name.split('/').some((part) => ['', '.', '..', 'node_modules'].includes(part.toLowerCase()))
    )
      throw Error('Unsupported tar path')
    if (name.toLowerCase() === 'package/package.json') {
      if (pkg || name !== 'package/package.json' || size > 1024 * 1024)
        throw Error('Ambiguous or oversized package manifest')
      pkg = JSON.parse(tar.toString('utf8', i, i + size))
      if (!pkg || typeof pkg.name !== 'string') throw Error('Invalid package manifest')
    }
    i += Math.ceil(size / 512) * 512
  }
  throw Error('Invalid npm archive or missing manifest')
}

// npm's manifest can miss extra packages on disk after a manual copy.
// Walk nested package roots only, without following project symlinks.
function installedPackages(root, issues, visit, dir = 'node_modules') {
  const directory = stat(join(root, dir))
  if (!directory) return
  // Only declared package links have verified destinations. Never recurse
  // through a linked dependency root, including one inside a local widget.
  if (!directory.isDirectory()) {
    issues.push('Unverified dependency directory at ' + dir)
    return
  }
  for (const item of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (item.name.startsWith('.') || !(item.isDirectory() || item.isSymbolicLink())) continue
    const path = dir + '/' + item.name
    if (item.name === 'bingox' && dir !== 'node_modules' && dir.endsWith('/node_modules'))
      issues.push('Duplicate BingoX runtime at ' + path)
    if (item.isSymbolicLink()) {
      visit(path, true)
      continue
    }
    if (item.name.startsWith('@')) installedPackages(root, issues, visit, path)
    else {
      visit(path)
      installedPackages(root, issues, visit, path + '/node_modules')
    }
  }
}

// A member can look uninstalled when npm put the lock and modules at its parent.
function workspaceOwner(root) {
  for (let parent = dirname(root); parent !== dirname(parent); parent = dirname(parent)) {
    if (!stat(join(parent, 'package.json'))?.isFile()) continue
    const { workspaces } = manifest(parent)
    if (!workspaces) continue
    const path = relative(parent, root).replaceAll('\\', '/')
    const patterns = Array.isArray(workspaces) ? workspaces : workspaces.packages
    if (!Array.isArray(patterns)) throw Error('Cannot verify workspace configuration at ' + parent)
    let included = false
    let exclusions = []
    for (const glob of patterns) {
      // npm accepts rooted paths and treats pairs of leading ! as inclusion.
      const prefix = glob.match(/^!*/)[0].length
      const exclude = prefix % 2 === 1
      const pattern = glob
        .slice(prefix)
        .replaceAll('\\', '/')
        .replace(/^\.?\/+/, '')
        .replace(/\/+$/, '')
      if (exclude) exclusions.push(pattern)
      else {
        // npm removes an entire earlier exclusion when a later positive
        // pattern matches it, even if that positive doesn't name this app.
        exclusions = exclusions.filter((rule) => !matchesGlob(pattern, rule))
        if (matchesGlob(path, pattern)) included = true
      }
    }
    if (included && !exclusions.some((rule) => matchesGlob(path, rule))) return parent
  }
}

function inspect(root, snapshot) {
  const app = manifest(root)
  const issues = [],
    changes = [],
    versions = {},
    modes = new Set()
  const ids = ['core', 'router', 'store', 'vite-plugin']
  if (app.dependencies?.['@bingox/head'] === 'file:vendor/head') ids.push('head')
  const target = manifest(join(snapshot, 'vendor/core')).version
  for (const dir of ['vendor', 'node_modules', 'node_modules/@bingox']) {
    const item = stat(join(root, dir))
    if (item && !item.isDirectory()) throw Error('Unsafe directory ' + dir)
  }
  const modules = !!stat(join(root, 'node_modules'))
  const lock = 'package-lock.json'
  if (modules && !stat(join(root, lock)))
    issues.push('Installed packages without package-lock.json. Restore the npm lockfile first.')
  if (stat(join(root, 'npm-shrinkwrap.json')) || app.workspaces)
    issues.push('Use a standalone npm project without a shrinkwrap file.')
  const workspace = workspaceOwner(root)
  if (workspace)
    issues.push(
      'This project is a workspace member of ' +
        workspace +
        '. Upgrade manually from the workspace root.',
    )
  for (const path of ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']) {
    if (stat(join(root, path))) issues.push('Unsupported package manager lockfile ' + path)
  }
  // npm accepts both file: and bare relative paths. A second reference
  // can become a separate runtime when a clean install switches to copies.
  const vendors = new Map(ids.map((id) => [resolve(root, 'vendor', id), packageName(id)]))
  const names = ids.map(packageName)
  const npmAlias = (spec) =>
    names.find((pkg) => spec === 'npm:' + pkg || String(spec).startsWith('npm:' + pkg + '@'))
  // A transitive addon can have a private copy of a non-runtime package.
  // Resolve from its actual location before falling back to the root version.
  function nestedVersion(packages, location, name, peer) {
    if (!packages || !location) return
    // A peer must be supplied by an ancestor, never by its consumer's private copy.
    for (
      let dir = peer ? posix.dirname(location) : location;
      dir !== '.' && dir !== '/';
      dir = posix.dirname(dir)
    ) {
      const key = dir + '/node_modules/' + name
      const dep = packages[key]
      if (!dep) continue
      // A lock entry can omit a name, but an explicit alias cannot provide this package.
      if (dep.name !== undefined && dep.name !== name) {
        const issue = 'Unexpected package name at ' + key + ': ' + dep.name
        if (!issues.includes(issue)) issues.push(issue)
        return
      }
      if (typeof dep.version !== 'string' || !semver.valid(dep.version)) {
        const issue = 'Unverified package version at ' + key
        if (!issues.includes(issue)) issues.push(issue)
        return
      }
      return dep.version
    }
  }
  function checkIncoming(owner, pkg, location, packages) {
    function check(name, range, peer) {
      const alias = npmAlias(range)
      if (alias && name !== alias) {
        const issue = duplicate(alias) + ' in ' + owner + ' as ' + name
        if (!issues.includes(issue)) issues.push(issue)
      }
      if (!names.includes(name)) return
      const expected = nestedVersion(packages, location, name, peer) ?? target
      if (typeof range !== 'string' || !semver.satisfies(expected, range)) {
        const request = (peer ? 'peer ' : '') + name + '@' + range
        const issue = owner + ' requires ' + request + ' which does not accept ' + expected
        if (!issues.includes(issue)) issues.push(issue)
      }
    }
    for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) check(name, range, true)
    // Root file: declarations are checked separately against the vendor paths.
    // For a widget, npm lets optional dependencies override ordinary ones.
    if (location)
      for (const [name, range] of Object.entries({
        ...pkg.dependencies,
        ...pkg.optionalDependencies,
      }))
        check(name, range, false)
  }
  checkIncoming('package.json', app)
  const widgets = []
  const archives = []
  function local(spec, alias, group) {
    if (typeof spec !== 'string') return
    const ref = spec
    if (spec.startsWith('file:')) spec = spec.slice(5)
    else if (!isAbsolute(spec) && !/^\.\.?[/\\]/.test(spec)) return
    const path = resolve(root, spec)
    const known = vendors.get(path)
    if (known || !alias) return known
    if (/\.(?:tgz|tar\.gz)$/.test(spec)) {
      archives.push({ alias, group, ref, path: spec.replace(/^\.\//, '') })
      return
    }
    // A second copy can live at an unrelated path under a different alias.
    // Only inspect metadata. Unresolved links need manual review.
    try {
      if (!stat(path)?.isDirectory()) throw Error()
      const pkg = manifest(path)
      if (typeof pkg.name !== 'string' || !pkg.name) throw Error()
      if (names.includes(pkg.name)) return pkg.name
      widgets.push({ pkg, alias, path: relative(root, path).replaceAll('\\', '/') })
    } catch {
      issues.push(
        'Cannot inspect local dependency ' + alias + ' at ' + spec + '. Upgrade manually.',
      )
    }
  }
  for (const group of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(app[group] ?? {})) {
      const alias = local(spec, name, group) ?? npmAlias(spec)
      // npm optional dependencies override a normal dependency of the same name.
      if (group === 'optionalDependencies' && names.includes(name))
        issues.push(duplicate(name) + ' in ' + group + ' as ' + name)
      else if (alias && name !== alias)
        issues.push(duplicate(alias) + ' in ' + group + ' as ' + name)
    }
  }
  const managedPaths = new Set(
    ids.flatMap((id) => ['vendor/' + id, 'node_modules/' + packageName(id)]),
  )
  const locks = []
  for (const path of [lock, 'node_modules/.package-lock.json']) {
    const file = join(root, path)
    if (!stat(file)) continue
    const raw = read(file),
      data = JSON.parse(raw)
    if (data.lockfileVersion !== 3 || !data.packages) {
      issues.push('Expected npm lockfile version 3 in ' + path)
      continue
    }
    for (const [key, entry] of Object.entries(data.packages)) {
      if (!key) continue
      if (!managedPaths.has(key)) checkIncoming(entry.name ?? key, entry, key, data.packages)
      // A linked alias has only a target path, with no package name.
      const owner =
        entry.link && typeof entry.resolved === 'string'
          ? vendors.get(resolve(root, entry.resolved))
          : local(entry.resolved)
      const managed = owner ?? (names.includes(entry.name) ? entry.name : undefined)
      if (key.endsWith('/node_modules/bingox'))
        issues.push('Duplicate BingoX runtime at ' + key + ' in ' + path)
      else if (
        managed &&
        key !== 'node_modules/' + managed &&
        !(owner === undefined && key.endsWith('/node_modules/' + managed)) &&
        vendors.get(resolve(root, key)) !== managed
      )
        issues.push(duplicate(managed) + ' at ' + key + ' in ' + path)
    }
    locks.push({ path, raw, data })
  }
  const rootLock = locks.find((item) => item.path === lock)
  const lockedRoot = rootLock?.data.packages['']
  if (lockedRoot) checkIncoming(lock, lockedRoot)
  // Resolve live dependencies independently of the next clean npm install.
  // A stale lock can still list private copies that have disappeared on disk.
  const onDisk = Object.create(null)
  const declaredLinks = new Set(widgets.map(({ alias }) => 'node_modules/' + alias))
  function collect(path, linked = false) {
    if (managedPaths.has(path)) return
    // Direct file dependencies are verified separately against their declared targets.
    if (linked) {
      if (!declaredLinks.has(path)) issues.push('Unverified installed link at ' + path)
      return
    }
    if (!stat(join(root, path, 'package.json'))) {
      if (names.some((name) => path.endsWith('/node_modules/' + name)))
        issues.push('Missing private package manifest at ' + path)
      return
    }
    const pkg = manifest(join(root, path))
    if (names.includes(pkg.name) && !path.endsWith('node_modules/' + pkg.name))
      issues.push(duplicate(pkg.name) + ' at ' + path)
    onDisk[path] = pkg
  }
  if (modules) installedPackages(root, issues, collect)
  for (const { alias, group, ref, path } of archives) {
    const installed = 'node_modules/' + alias
    const integrity = rootLock?.data.packages[installed]?.integrity
    try {
      if (!integrity || lockedRoot?.[group]?.[alias] !== ref)
        throw Error('Expected a matching package-lock.json entry')
      const pkg = archiveManifest(root, path, integrity)
      if (names.includes(pkg.name)) throw Error(duplicate(pkg.name))
      if (pkg.name !== alias || !semver.valid(pkg.version))
        throw Error('Archive name or version mismatch')
      for (const lock of locks) {
        const entry = lock.data.packages[installed]
        if (
          !entry ||
          entry.link ||
          entry.resolved !== 'file:' + path ||
          entry.integrity !== integrity ||
          (entry.name !== undefined && entry.name !== alias) ||
          entry.version !== pkg.version ||
          !isDeepStrictEqual(entry.dependencies, pkg.dependencies) ||
          !isDeepStrictEqual(entry.optionalDependencies, pkg.optionalDependencies) ||
          !isDeepStrictEqual(entry.peerDependenciesMeta, pkg.peerDependenciesMeta) ||
          !isDeepStrictEqual(entry.peerDependencies, pkg.peerDependencies)
        )
          throw Error('Archive metadata differs from ' + lock.path)
      }
      if (modules && !isDeepStrictEqual(onDisk[installed], pkg))
        throw Error('Missing or stale installed manifest at ' + installed)
      checkIncoming(installed, pkg, installed, rootLock.data.packages)
    } catch (error) {
      issues.push('Cannot inspect local dependency ' + alias + ' at ' + path + '. ' + error.message)
    }
  }
  for (const { pkg, alias, path } of widgets) {
    const packages = rootLock?.data.packages
    const installed = 'node_modules/' + alias
    const location = packages?.[installed]?.link ? path : installed
    checkIncoming(pkg.name, pkg, location, packages)
    if (!modules) continue
    const link = join(root, installed)
    if (!stat(link)?.isSymbolicLink()) continue
    // Only inspect the declared local directory, never an arbitrary link target.
    try {
      if (realpathSync(link) !== realpathSync(join(root, path))) throw Error()
    } catch {
      issues.push('Unexpected link for ' + installed)
      continue
    }
    onDisk[path] = pkg
    const nested = path + '/node_modules'
    installedPackages(root, issues, collect, nested)
  }
  for (const [path, pkg] of Object.entries(onDisk)) checkIncoming(path, pkg, path, onDisk)
  for (const id of ids) {
    const name = packageName(id)
    const path = 'vendor/' + id,
      file = join(root, path),
      source = join(snapshot, path)
    const installed = 'node_modules/' + name,
      module = join(root, installed)
    try {
      if (!stat(file)?.isDirectory()) throw Error('Missing or unsafe directory ' + path)
      const old = manifest(file),
        next = manifest(source)
      versions[name] = old.version
      const current = fingerprint(file),
        replacement = fingerprint(source)
      if (
        old.name !== name ||
        (old.version === target && current !== replacement) ||
        (old.version !== target && current !== snapshots.get(old.version)?.[id])
      ) {
        issues.push(
          'Local edits or unverifiable package in ' +
            path +
            '. Compare with an unmodified starter.',
        )
      }
      if (next.name !== name || next.version !== target)
        issues.push('Inconsistent target package ' + name)
      if (current !== replacement) changes.push({ path, source, original: current, replacement })
      const owners = [['package.json', app]]
      if (rootLock) owners.push([lock, lockedRoot])
      for (const [fileName, owner] of owners) {
        const refs = [owner?.dependencies?.[name], owner?.devDependencies?.[name]].filter(
          (ref) => ref !== undefined,
        )
        if (
          refs.length !== 1 ||
          refs[0] !== 'file:' + path ||
          owner?.optionalDependencies?.[name] !== undefined
        )
          issues.push('Expected ' + name + ' to use file:' + path + ' in ' + fileName)
      }
      // Versions and exact peer pins can change without resolving any unrelated dependencies.
      // Stop if a future starter requires a new package graph.
      const peers = structuredClone(old.peerDependencies)
      if (peers?.bingox === old.version) peers.bingox = target
      if (
        !isDeepStrictEqual(old.dependencies, next.dependencies) ||
        !isDeepStrictEqual(peers, next.peerDependencies)
      )
        issues.push('Dependency changes need a manual upgrade for ' + name)
      for (const {
        path: lockPath,
        data: { packages },
      } of locks) {
        const entry = packages[installed],
          linked = entry?.link === true
        const record = linked ? packages[path] : entry
        modes.add(linked ? 'linked' : 'copied')
        if (
          !entry ||
          entry.resolved !== (linked ? path : 'file:' + path) ||
          (entry.name !== undefined && entry.name !== name) ||
          (record?.name !== undefined && record.name !== name) ||
          record?.version !== old.version ||
          !isDeepStrictEqual(record?.peerDependencies, old.peerDependencies) ||
          !isDeepStrictEqual(record?.optionalDependencies, old.optionalDependencies) ||
          !isDeepStrictEqual(record?.dependencies, old.dependencies)
        ) {
          issues.push('Stale ' + name + ' in ' + lockPath)
          continue
        }
        record.version = target
        if (peers) record.peerDependencies = peers
      }
      if (modules) {
        const item = stat(module)
        if (item?.isSymbolicLink()) {
          modes.add('linked')
          if (realpathSync(module) !== realpathSync(file))
            issues.push('Unexpected link for ' + installed)
        } else if (item?.isDirectory()) {
          modes.add('copied')
          if (fingerprint(module) !== current)
            issues.push('Stale or modified installed copy at ' + installed)
          if (current !== replacement)
            changes.push({ path: installed, source, original: current, replacement })
        } else issues.push('Missing or unsafe package at ' + installed)
      }
    } catch (error) {
      issues.push(error.message)
    }
  }
  if (new Set(Object.values(versions)).size > 1) issues.push('Mixed BingoX vendor versions')
  if (modes.size > 1) issues.push('Mixed npm installation modes')
  if (changes.length)
    for (const { path, raw, data } of locks) {
      const indent = raw.match(/\n([ \t]+)"/)?.[1] ?? 2
      const content = (JSON.stringify(data, null, indent) + '\n').replaceAll(
        '\n',
        raw.includes('\r\n') ? '\r\n' : '\n',
      )
      changes.push({ path, content, original: hash(raw) })
    }
  return { target, versions, mode: [...modes].join(' + ') || 'not installed', changes, issues }
}

// Stage and verify every replacement first, then swap by rename on the same
// filesystem. If a move or the final inspection fails, restore in reverse order.
export function replacePackages(root, changes, verify) {
  const work = join(root, '.bingox-upgrade')
  mkdirSync(work)
  const undo = []
  let keep = false
  try {
    writeFileSync(join(work, 'paths.json'), JSON.stringify(changes.map((entry) => entry.path)))
    for (const [i, change] of changes.entries()) {
      const staged = join(work, 'next-' + i)
      if (change.source) {
        cpSync(change.source, staged, { recursive: true })
        if (fingerprint(staged) !== change.replacement)
          throw Error('Invalid staged copy of ' + change.path)
      } else writeFileSync(staged, change.content, { mode: stat(join(root, change.path)).mode })
    }
    for (const [i, change] of changes.entries()) {
      const file = join(root, change.path),
        backup = join(work, 'original-' + i)
      const before = change.source ? fingerprint(file) : hash(read(file))
      if (before !== change.original) throw Error('Changed during upgrade at ' + change.path)
      renameSync(file, backup)
      undo.push({ file, backup, i })
      renameSync(join(work, 'next-' + i), file)
    }
    verify()
  } catch (error) {
    try {
      for (const { file, backup, i } of undo.reverse()) {
        if (stat(file)) renameSync(file, join(work, 'rejected-' + i))
        renameSync(backup, file)
      }
    } catch (failure) {
      keep = true
      throw Error('Unable to roll back. Recover originals in ' + work + '. ' + failure.message, {
        cause: error,
      })
    }
    throw error
  } finally {
    if (!keep) rmSync(work, { recursive: true, force: true })
  }
}

export function maintain(command, args, snapshot) {
  let values = { json: args.includes('--json') }
  let root = '.'
  let plan
  try {
    const parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        apply: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
      },
    })
    values = parsed.values
    const { positionals } = parsed
    if (
      positionals.length > 1 ||
      (values.apply && values['dry-run']) ||
      (command === 'doctor' && (values.apply || values['dry-run']))
    )
      throw Error('Use doctor [project] or upgrade [project] [--dry-run | --apply].')
    root = realpathSync(positionals[0] ?? '.')
    plan = inspect(root, snapshot)
    if (stat(join(root, '.bingox-upgrade')))
      plan.issues.push('An unfinished upgrade exists. Inspect .bingox-upgrade before retrying.')
  } catch (error) {
    plan = {
      versions: {},
      target: manifest(join(snapshot, 'vendor/core')).version,
      mode: 'unknown',
      changes: [],
      issues: [error.message],
    }
  }
  const result = {
    command,
    project: root,
    target: plan.target,
    versions: plan.versions,
    mode: plan.mode,
    changes: plan.changes.map((c) => c.path),
    issues: plan.issues,
    applied: false,
  }
  if (values.apply && !result.issues.length && result.changes.length) {
    try {
      replacePackages(root, plan.changes, () => {
        const after = inspect(root, snapshot)
        if (after.issues.length || after.changes.length)
          throw Error('Upgrade verification failed. ' + after.issues.join(' '))
      })
      result.applied = true
    } catch (error) {
      result.issues.push(error.message)
    }
  }
  if (values.json) console.log(JSON.stringify(result, null, 2))
  else {
    console.log('BingoX ' + command + ' in ' + root)
    console.log('Target ' + result.target + ' | npm ' + result.mode)
    for (const [name, version] of Object.entries(result.versions)) console.log(name + ' ' + version)
    for (const path of result.changes)
      console.log((result.applied ? 'Updated ' : 'Would update ') + path)
    for (const issue of result.issues) console.error(issue)
    if (result.applied) console.log('Restart the dev server and run your application tests.')
    else if (!values.apply || !result.issues.length) console.log('No project files changed.')
  }
  if (result.issues.length) process.exitCode = 1
}
