import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { marked } from 'marked'
import ts from 'typescript'
import { baselines, consumersThrough } from './upgrade-baselines.mjs'

const {
  values: { baseline, version: published },
} = parseArgs({ options: { baseline: { type: 'string' }, version: { type: 'string' } } })
if (published !== undefined) {
  assert(baseline, '--version requires a baseline directory')
}
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const version = baseline ? (published ?? '1.0.0') : json('package.json').version
const archives = baseline || resolve('dist/development/npm', version)

// Tables list additions newest first. A published baseline must still have
// exactly its original entries, values and types, even after promotion.
const consumers = baseline ? consumersThrough(version) : Object.values(baselines)
const allTables = marked
  .lexer(readFileSync('docs/api.md', 'utf8'))
  .filter((t) => t.type === 'table' && t.header[0].text === 'Module')
// The 1.6 table becomes part of the stable inventory when package.json moves
// to 1.6. Keep it out of the historical inventory for older baselines.
const tables = json('package.json').version.startsWith('1.5.') ? allTables.slice(1) : allTables
// Count distinct API surfaces. 1.4 retains the 1.3 inventory, so its
// tarballs must still match every name and type in the same four tables.
function surface(version) {
  const line = version.split('.').slice(0, 2).join('.')
  return line === '1.4' ? '1.3' : line
}
const lines = (versions) => new Set(versions.map(surface)).size
const releases = Object.keys(baselines)
const versionedTables = json('package.json').version.startsWith('1.7.')
  ? ['1.5.0', '1.6.0']
  : json('package.json').version.startsWith('1.6.')
    ? ['1.5.0']
    : []
const current = lines([...releases, ...versionedTables, json('package.json').version])
assert.equal(tables.length, current, 'One API table per distinct public surface')
const count = baseline ? lines(releases.slice(0, consumers.length)) : current
const expected = new Map()
const names = (cell) => cell.tokens.filter((t) => t.type === 'codespan').map((t) => t.text)
for (const table of tables.slice(-count)) {
  for (const [entry, runtime, types] of table.rows) {
    const [name] = names(entry)
    const spec = expected.get(name) ?? { values: [], types: [] }
    spec.values.push(...names(runtime))
    spec.types.push(...names(types))
    expected.set(name, spec)
  }
}
// v1.6 development entries are intentionally excluded from historical
// compatibility tables until the first stable release that contains them.
if (!baseline) {
  const candidate = {
    'bingox/server': {
      values: [
        'asyncComponent',
        'component',
        'computed',
        'defer',
        'element',
        'fragment',
        'listBlock',
        'pipeToWritable',
        'renderToStream',
        'renderToString',
        'renderToStringAsync',
        'signal',
      ],
      types: [
        'RenderErrorContext',
        'RenderErrorHandler',
        'RenderOptions',
        'StreamPipeEvent',
        'StreamPipeOptions',
        'StreamSection',
      ],
    },
    'bingox/hydrate': {
      values: ['component', 'computed', 'element', 'fragment', 'hydrate', 'listBlock', 'signal'],
      types: ['HydrationMismatch', 'HydrationOptions', 'RenderErrorContext', 'RenderErrorHandler'],
    },
    'bingox/transaction': { values: ['transaction'], types: [] },
    'bingox/lazy': { values: ['cancellableLazy', 'lazy'], types: ['LazyOptions'] },
    'bingox/devtools': {
      values: ['connectDevtools'],
      types: [
        'DevtoolsEntry',
        'DevtoolsOptions',
        'DevtoolsRoot',
        'DevtoolsSnapshot',
        'DevtoolsTransport',
      ],
    },
    '@bingox/router': {
      values: [
        'createRouteCache',
        'createRouter',
        'layout',
        'loadRouteData',
        'loaderPayloadScript',
        'matchRoute',
        'parseLoaderPayload',
        'readLoaderPayload',
        'route',
        'serializeLoaderPayload',
      ],
      types: [
        'CacheLoader',
        'GuardDecision',
        'LayoutDefinition',
        'LayoutProps',
        'LoaderPayload',
        'MatchedLayout',
        'NavigationStateOptions',
        'RouteCache',
        'RouteCacheEvent',
        'RouteCacheKey',
        'RouteCacheOptions',
        'RouteCachePolicy',
        'RouteCacheReadOptions',
        'RouteDefinition',
        'RouteEntry',
        'RouteErrorProps',
        'RouteErrorView',
        'RouteLoadContext',
        'RouteLoader',
        'RouteMatch',
        'RouteOptions',
        'RoutePreload',
        'RouteProps',
        'RouteTree',
        'Router',
        'RouterOptions',
        'Routes',
      ],
    },
    '@bingox/vite-plugin': {
      values: ['BINGO_PLUGIN_API_VERSION', 'default'],
      types: [
        'BingoCompilerHook',
        'BingoDiagnosticHook',
        'BingoEndHook',
        'BingoPlugin',
        'BingoPluginContext',
        'BingoPluginDiagnostic',
        'BingoPluginEndContext',
        'BingoPluginLifecycleContext',
        'BingoPluginOptions',
        'BingoStartHook',
        'BingoTransformInfo',
      ],
    },
    '@bingox/store': {
      values: [
        'createStore',
        'deepSignal',
        'mutable',
        'reactive',
        'readonly',
        'reactiveMap',
        'reactiveSet',
        'toRaw',
      ],
      types: ['ReactiveMap', 'ReactiveSet'],
    },
  }
  for (const [name, addition] of Object.entries(candidate)) expected.set(name, addition)
}

const dir = mkdtempSync(join(tmpdir(), 'bingox-api-'))
const modules = join(dir, 'node_modules')
const file = join(dir, 'inventory.mts')
const fixtures = consumers.map(({ declarations }) => declarations)
// Add a new line's candidate-only type fixture here until its first release.
const link = (source, name) => symlinkSync(resolve(source), join(modules, name), 'dir')
try {
  // Resolve only the packed packages, plus their locked build dependencies.
  for (const name of ['bingox', 'create-bingox']) {
    const target = join(modules, name)
    mkdirSync(target, { recursive: true })
    execFileSync('tar', [
      '-xzf',
      join(archives, name + '-' + version + '.tgz'),
      '-C',
      target,
      '--strip-components=1',
    ])
    const pkg = json(join(target, 'package.json'))
    assert.equal(pkg.name, name)
    assert.equal(pkg.version, version)
    if (name === 'create-bingox') assert.deepEqual(pkg.bin, { 'create-bingox': 'index.mjs' })
  }
  const template = join(modules, 'create-bingox/template/vendor')
  // A fresh starter must ship the same runtime and declarations as the npm install.
  const corePath = join(modules, 'bingox')
  const vendorPath = join(template, 'core')
  const files = (root) =>
    readdirSync(root, { recursive: true })
      .filter((file) => /\.(js|d\.ts|css)$/.test(file))
      .sort()
  const contents = files(corePath)
  assert.deepEqual(files(vendorPath), contents, 'Starter runtime file set')
  for (const file of contents) {
    assert.ok(
      readFileSync(join(corePath, file)).equals(readFileSync(join(vendorPath, file))),
      'Starter differs at ' + file,
    )
  }
  mkdirSync(join(modules, '@bingox'))
  for (const name of ['router', 'store', 'vite-plugin']) {
    link(join(template, name), '@bingox/' + name)
  }
  link('node_modules/vite', 'vite')
  link('node_modules/@types', '@types')
  link('packages/compiler/node_modules/@babel', '@babel')
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')

  const imports = []
  for (const name of ['bingox', '@bingox/router', '@bingox/store', '@bingox/vite-plugin']) {
    const pkg = json(join(modules, name, 'package.json'))
    assert.equal(pkg.version, version)
    assert.equal(pkg.name, name)
    if (name === '@bingox/router' || name === '@bingox/store')
      assert.equal(pkg.peerDependencies.bingox, version)
    for (const sub of Object.keys(pkg.exports ?? { '.': null })) {
      const specifier = name + sub.slice(1)
      if (name === 'bingox' && specifier.endsWith('.css')) continue
      imports.push(specifier)
    }
  }
  const core = json(join(modules, 'bingox/package.json'))
  assert.deepEqual(
    Object.keys(core.exports)
      .filter((sub) => sub.endsWith('.css'))
      .sort(),
    ['./dense.css', './form.css'],
  )
  assert.deepEqual(imports.sort(), [...expected.keys()].sort(), 'Undocumented or missing entry')
  const source = imports
    .map((name, i) => 'import * as entry' + i + ' from ' + JSON.stringify(name))
    .join('\n')
  writeFileSync(file, source)
  const consumers = fixtures.map((name) => {
    const path = join(dir, name)
    copyFileSync(join('scripts/fixtures', name), path)
    return path
  })
  const probe = join(dir, 'probe.mjs')
  writeFileSync(probe, 'export const load = name => import(name)')
  const { load } = await import(pathToFileURL(probe))
  if (expected.has('bingox/compute')) {
    const { default: bingox } = await load('@bingox/vite-plugin')
    const plugin = bingox()
    const transform = (source) =>
      plugin.transform.call(
        {
          error({ message }) {
            throw new Error(message)
          },
        },
        source,
        '/src/Probe.tsx',
        {},
      ).code
    for (const name of ['money', 'number']) {
      const output = transform('function Probe(){let n=0;return <input bind:' + name + '={n}/> }')
      assert.match(output, /smartInput/)
      assert.match(output, /Probe:n/)
    }
    const delayed = transform(
      'function Probe(){let n="";return <input debounce={50} bind:value={n}/> }',
    )
    assert.match(delayed, /smartInput/)
    const button = transform('function Probe(){return <button action={save} pending="Busy"/>}')
    assert.match(button, /aria-busy/)
    assert.match(button, /onClick/)
    assert.throws(
      () => transform('function Probe(){let n=0;return <input bind:number={n} bind:money={n}/> }'),
      /BINGO_FORM_BINDING/,
    )
  }
  const program = ts.createProgram([file, ...consumers], {
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.Preserve,
    strict: true,
    noEmit: true,
    typeRoots: [join(modules, '@types')],
    types: ['node'],
  })
  const diagnostics = ts.getPreEmitDiagnostics(program)
  assert.equal(
    diagnostics.length,
    0,
    ts.formatDiagnostics(diagnostics, {
      getCanonicalFileName: (name) => name,
      getCurrentDirectory: () => dir,
      getNewLine: () => '\n',
    }),
  )
  const checker = program.getTypeChecker()
  for (const statement of program.getSourceFile(file).statements) {
    const name = statement.moduleSpecifier.text
    const { values, types } = expected.get(name)
    const obj = checker.getTypeAtLocation(statement.importClause.namedBindings)
    const declared = obj
      .getProperties()
      .map((property) => property.name)
      .sort()
    const module = checker.getSymbolAtLocation(statement.moduleSpecifier)
    const typeOnly = checker
      .getExportsOfModule(module)
      .map((s) => s.name)
      .filter((key) => !declared.includes(key))
    assert.deepEqual(Object.keys(await load(name)).sort(), values.sort(), name + ' runtime exports')
    assert.deepEqual(declared, values, name + ' value declarations')
    assert.deepEqual(typeOnly.sort(), types.sort(), name + ' type-only declarations')
  }
  console.log(
    'Verified ' +
      imports.length +
      ' packed modules, declarations and ' +
      Object.keys(baselines).slice(0, consumers.length).join(' + ') +
      ' consumer types for ' +
      version,
  )
} finally {
  rmSync(dir, { recursive: true, force: true })
}
