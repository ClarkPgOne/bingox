import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { join, resolve } from 'node:path'

const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const { version } = json('package.json')
const base = resolve('dist/development/npm', version)
const scratch = mkdtempSync(join(tmpdir(), 'bingox-npm-'))
const archive = (name) => join(base, name + '-' + version + '.tgz')
const run = (cmd, args) =>
  execFileSync(cmd, args, {
    cwd: scratch,
    env: { ...process.env, npm_config_cache: join(scratch, 'cache') },
    stdio: 'inherit',
  })

try {
  const names = ['bingox', 'create-bingox']
  const files = names.map(archive)
  const hashes = readFileSync(join(base, 'SHA256SUMS'), 'utf8').trim().split('\n')
  assert.deepEqual(
    hashes,
    files.map(
      (file, i) =>
        createHash('sha256').update(readFileSync(file)).digest('hex') +
        '  ' +
        names[i] +
        '-' +
        version +
        '.tgz',
    ),
  )
  writeFileSync(join(scratch, 'package.json'), '{"private":true,"type":"module"}')
  // A fresh, offline cache catches accidentally externalized workspace dependencies.
  run('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', ...files])
  for (const name of names) {
    const pkg = json(join(scratch, 'node_modules', name, 'package.json'))
    assert.equal(pkg.name, name)
    assert.equal(pkg.version, version)
    assert.equal(pkg.private, undefined)
    assert.equal(pkg.publishConfig.access, 'public')
    assert.equal(pkg.publishConfig.registry, 'https://registry.npmjs.org/')
  }
  run('npm', ['exec', '--offline', '--', 'create-bingox', 'sample'])
  const starter = json(join(scratch, 'sample/package.json'))
  assert.equal(starter.dependencies.bingox, 'file:vendor/core')
  const source = readFileSync(join(scratch, 'sample/src/main.tsx'), 'utf8')
  assert.ok(source.includes("from 'bingox'"))
  const core = json(join(scratch, 'node_modules/bingox/package.json'))
  const bundled = json(join(scratch, 'sample/vendor/core/package.json'))
  assert.equal(bundled.version, version)
  assert.equal(core.previewVersion, undefined)
  assert.equal(bundled.previewVersion, undefined)
  assert.deepEqual(bundled.exports, core.exports)
  // Measure every export resolved from the installed tarball. The core must
  // still fit the same budget even when the CLI shares private runtime code.
  const optional = ['async', 'forms', 'memory', 'compute', 'lazy']
  for (const feature of ['core', ...optional, 'all']) {
    const modules = feature === 'core' ? [] : feature === 'all' ? optional : [feature]
    const imports = ['bingox', ...modules.map((name) => 'bingox/' + name)]
    const { outputFiles, metafile } = await build({
      absWorkingDir: scratch,
      stdin: {
        resolveDir: scratch,
        contents: imports.map((name) => 'export * from ' + JSON.stringify(name)).join('\n'),
      },
      bundle: true,
      platform: 'browser',
      format: 'esm',
      target: 'es2022',
      minify: true,
      write: false,
      metafile: true,
    })
    const inputs = Object.keys(metafile.inputs).filter((id) => id !== '<stdin>')
    assert.ok(
      inputs.length && inputs.every((id) => id.startsWith('node_modules/bingox/')),
      inputs.join(', '),
    )
    const size = gzipSync(outputFiles[0].contents, { level: 9 }).length
    console.log('Installed runtime', feature, size, 'B gzip')
    if (feature === 'core') {
      assert.ok(size <= 4.5 * 1024, 'Installed runtime exceeds 4.5 KiB gzip')
      for (const name of optional)
        assert.ok(!inputs.includes('node_modules/bingox/' + name + '.js'))
    }
  }
  const entries = Object.keys(core.exports)
    .filter((k) => !k.endsWith('.css'))
    .map((k) => 'bingox' + k.slice(1))
  writeFileSync(
    join(scratch, 'check.mjs'),
    `
    import assert from 'node:assert/strict'
    import { createRoot, signal, effect, flushSync } from 'bingox'
    import { createContext, inject, provide, traceContext } from 'bingox/components'
    import { ErrorBoundary } from 'bingox/errors'
    assert.equal(typeof ErrorBoundary, 'function')
    assert.equal(typeof traceContext, 'function')
    import { renderToString, renderToStream, streamBoundary } from 'bingox/server'
    import { hydrateStream } from 'bingox/hydrate'
    assert.equal(typeof hydrateStream, 'function')
    const sections = renderToStream([() => 'first', streamBoundary('cart', () => '<cart>')])
    assert.equal((await sections.next()).value, 'first')
    assert.equal((await sections.next()).value, '<div data-bingox-boundary="cart">&lt;cart&gt;</div><!--bx:ready-->')
    assert.equal((await sections.next()).done, true)
    for (const name of ${JSON.stringify(entries)}) await import(name)
    import * as root from 'bingox'
    import { action } from 'bingox/async'
    import { sumBy } from 'bingox/compute'
    for (const key of ['Reaction', 'memoryScope', 'action', 'sumBy', 'remember', 'queryParam']) {
      assert.equal(Object.hasOwn(root, key), false)
    }
    await assert.rejects(import('bingox/dom-effects'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
    await assert.rejects(import('bingox/nested-form'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
    await assert.rejects(import('bingox/component-bindings'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
    await assert.rejects(import('bingox/draft-context'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' })
    const order = createRoot(dispose => {
      const units = signal(2)
      const total = sumBy.track(() => [units], row => row.value * 125)
      const save = action(async function () { return this.isCurrent() ? total.value : 0 })
      return { units, save, dispose }
    })
    assert.equal(await order.save(), 250)
    order.units.value++
    assert.equal(await order.save(), 375)
    order.dispose()
    assert.equal(await order.save(), undefined)
    const count = signal(0)
    const counter = createContext(signal(-1))
    const mode = createContext('light')
    assert.equal(mode.use(), 'light')
    assert.throws(() => mode.useSetter(), /read-only/)
    const profile = createContext({ user: { name: 'Guest' } })
    assert.throws(() => { profile.use().user.name = 'edited' }, /read-only/)
    let seen
    const dispose = createRoot((dispose) => {
      mode.provide('dark', value => { seen = value })
      assert.equal(mode.use(), 'dark')
      mode.useSetter()('requested')
      assert.equal(seen, 'requested')
      provide(counter, count)
      const shared = inject(counter)
      effect(() => { seen = shared.value })
      return dispose
    })
    count.value++
    flushSync()
    assert.equal(seen, 1)
    assert.equal(renderToString(() => String(count.value)), '1')
    dispose()
    count.value++
    flushSync()
    assert.equal(seen, 1)
    createRoot((dispose) => {
      assert.equal(inject(counter).value, -1)
      assert.equal(mode.use(), 'light')
      dispose()
    })
  `,
  )
  run(process.execPath, ['check.mjs'])
  writeFileSync(
    join(scratch, 'check.tsx'),
    `
    import { createRoot, signal } from 'bingox'
    import { createContext, inject, provide, traceContext } from 'bingox/components'
    import { ErrorBoundary } from 'bingox/errors'
    // @ts-expect-error Only generated JS passes internal draft identifiers.
    signal(1, 'field')
    // @ts-expect-error Computation observers stay internal.
    import { Reaction } from 'bingox'
    import { defineBinding, queryParam } from 'bingox/forms'
    import { remember, Remember } from 'bingox/memory'
    import { action, type ActionMode } from 'bingox/async'
    import { sumBy, avgBy, countBy, groupBy } from 'bingox/compute'
    const numeric = defineBinding({format: String, parse: (value:string) => Number(value)})
    function Edit() {
      let count = remember(1, {ttl: '30m', version: 2, account: 'a'})
      let search = queryParam('q', '')
      const sum = sumBy([count], x => x)
      const save = action(async function () { return this.isCurrent() && sum > 0 })
      return <Remember id="invoice" version={2} account="a">
        <input bind:money={count} />
        <input bind:number={count} />
        <input bind:value={search} debounce={20} />
        <button action={save} pending="Saving">Save</button>
      </Remember>
    }
    // @ts-expect-error Monetary bindings store integer minor units.
    const money = <input bind:money="12.00" />
    // @ts-expect-error Account identifiers must be strings.
    remember(1, { account: 42 })
    // @ts-expect-error A selector for a total must produce a number.
    sumBy(['a'], x => x)
    // @ts-expect-error Unsupported action modes fail at compile time.
    const mode: ActionMode = 'eager'
    const stopTrace: () => void = traceContext(event => String(event.kind))
    const editor = <ErrorBoundary fallback={(_, retry)=><button onClick={retry}>Retry</button>}><span>Loaded</span></ErrorBoundary>
    import { renderToString } from 'bingox/server'
    const s = signal(0)
    const counter = createContext(s)
    const account = createContext({ name: 'Guest', tags: ['new'] })
    const profile = account.use()
    const label: string = profile.name
    // @ts-expect-error Nested arrays returned from use are read-only.
    profile.tags.push('admin')
    const theme = createContext('light')
    theme.provide('dark', value => value.toUpperCase())
    theme.useSetter()('light')
    // @ts-expect-error The writer must match the token type.
    theme.useSetter()(123)
    // @ts-expect-error The provider must match the token type.
    theme.provide(true)
    const optional: number | undefined = createContext<number>().use()
    createRoot((dispose) => {
      provide(counter, s)
      const value: number = inject(counter).value
      const html: string = renderToString(() => String(value))
      dispose()
    })
    declare function Field(props: { value: number, onUpdateValue: (next: number) => void }): JSX.Element
    const field = <Field bind:value={s.value} />
    // @ts-expect-error A string cannot drive the number model.
    const invalid = <Field bind:value="string" />
    `,
  )
  run(process.execPath, [
    resolve('node_modules/typescript/bin/tsc'),
    '--module',
    'NodeNext',
    '--target',
    'ES2022',
    '--strict',
    '--noEmit',
    '--jsx',
    'preserve',
    'check.tsx',
  ])
  console.log('Offline installation, runtime exports, declarations and starter verified.')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
