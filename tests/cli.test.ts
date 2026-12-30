// @vitest-environment node
import { it, expect, onTestFinished } from 'vitest'
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'

it('prints help without creating a project or running a maintenance command', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'bingo-cli-help-'))
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
  const cli = resolve('packages/create-bingox/index.mjs')
  for (const args of [['--help'], ['example', '-h'], ['upgrade', '--apply', '--help']]) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('Usage: create-bingox')
    expect(result.stdout).toContain('--template default|large|seo')
    expect(readdirSync(cwd)).toEqual([])
  }
})

function starter(template?: string) {
  const parent = mkdtempSync(join(tmpdir(), 'bingo-cli-'))
  onTestFinished(() => rmSync(parent, { recursive: true, force: true }))
  const target = join(parent, 'my-demo')
  const create = () => {
    const args = ['packages/create-bingox/index.mjs', target]
    if (template) args.push('--template', template)
    return spawnSync(process.execPath, args, { encoding: 'utf8' })
  }
  const initial = create()
  expect(initial.status, initial.stderr).toBe(0)
  return { target, create }
}

it('builds a portable app and refuses to overwrite an existing directory', () => {
  const { target, create } = starter()
  const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'))
  expect(manifest.dependencies.bingox).toBe('file:vendor/core')
  expect(manifest.dependencies['@bingox/head']).toBeUndefined()
  expect(existsSync(join(target, 'vendor/head'))).toBe(false)
  expect(existsSync(join(target, 'seo'))).toBe(false)
  expect(manifest.devDependencies['@bingox/vite-plugin']).toBe('file:vendor/vite-plugin')
  expect(manifest.dependencies['@bingox/store']).toBe('file:vendor/store')
  expect(manifest.dependencies['@bingox/router']).toBe('file:vendor/router')
  const router = JSON.parse(readFileSync(join(target, 'vendor/router/package.json'), 'utf8'))
  const core = JSON.parse(readFileSync(join(target, 'vendor/core/package.json'), 'utf8'))
  expect(core.exports['./dense.css']).toBe('./dense.css')
  expect(core.sideEffects).toContain('./dense.css')
  expect(readFileSync(join(target, 'vendor/core/dense.css'), 'utf8')).toBe(
    readFileSync('packages/core/dense.css', 'utf8'),
  )
  expect(readFileSync(join(target, 'src/main.tsx'), 'utf8')).toContain('bingox/dense.css')
  expect(core.exports['./form.css']).toBe('./form.css')
  expect(core.sideEffects).toContain('./form.css')
  expect(readFileSync(join(target, 'vendor/core/form.css'), 'utf8')).toBe(
    readFileSync('packages/core/form.css', 'utf8'),
  )
  for (const name of ['core', 'router', 'store', 'vite-plugin']) {
    const dir = join(target, 'vendor', name)
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))).toMatchObject({
      name: name === 'core' ? 'bingox' : '@bingox/' + name,
      license: 'MIT',
    })
    expect(readFileSync(join(dir, 'LICENSE'), 'utf8')).toBe(readFileSync('LICENSE', 'utf8'))
  }
  const workspace = JSON.parse(readFileSync('packages/core/package.json', 'utf8'))
  expect(core.version).toBe(workspace.version)
  expect(core.previewVersion).toBeUndefined()
  expect(core.exports['./memory']).toBeDefined()
  // The public components entry re-exports the bindings. Ship both the implementation
  // and its declarations without making the helper a new public entry.
  expect(core.exports['./component-bindings']).toBeUndefined()
  expect(existsSync(join(target, 'vendor/core/component-bindings.js'))).toBe(true)
  expect(existsSync(join(target, 'vendor/core/core/component-bindings.d.ts'))).toBe(true)
  expect(router.peerDependencies.bingox).toBe(core.version)
  expect(existsSync(join(target, 'vendor/router', router.types))).toBe(true)
  expect(existsSync(join(target, 'vendor/core/core/index.d.ts'))).toBe(true)
  expect(existsSync(join(target, 'vendor/core/core/lazy.d.ts'))).toBe(true)
  expect(existsSync(join(target, 'vendor/core/core/frame.d.ts'))).toBe(true)
  for (const name of [
    'components',
    'async',
    'compute',
    'memory',
    'forms',
    'frame',
    'island',
    'server',
    'transaction',
    'hydrate',
    'embed',
    'debug',
    'devtools',
  ]) {
    const entry = core.exports['./' + name]
    expect(existsSync(join(target, 'vendor/core', entry.types))).toBe(true)
    expect(existsSync(join(target, 'vendor/core', entry.import))).toBe(true)
  }
  expect(existsSync(join(target, 'vendor/vite-plugin/index.js'))).toBe(true)
  expect(existsSync(join(target, 'vendor/store/collections.js'))).toBe(true)
  const source = join(target, 'src/main.tsx')
  const original = readFileSync(source, 'utf8')
  expect(original).toContain('count++')
  expect(create().status).not.toBe(0)
  expect(readFileSync(source, 'utf8')).toBe(original)
})

it('builds the large application starter with the expected module layout', () => {
  const { target } = starter('large')
  const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'))
  expect(manifest.scripts.build).toBe('tsc --noEmit && vite build')
  expect(readFileSync(join(target, 'src/main.tsx'), 'utf8')).toContain("'./app/App'")
  for (const directory of [
    'app',
    'routes',
    'features/dashboard',
    'components',
    'services',
    'stores',
    'shared',
  ]) {
    expect(existsSync(join(target, 'src', directory))).toBe(true)
  }
  expect(existsSync(join(target, 'large'))).toBe(false)
  const versions = ['core', 'router', 'store', 'vite-plugin'].map(
    (name) =>
      JSON.parse(readFileSync(join(target, 'vendor', name, 'package.json'), 'utf8')).version,
  )
  expect(new Set(versions).size).toBe(1)
  expect(existsSync(join(target, 'vendor/head'))).toBe(false)
  expect(existsSync(join(target, 'seo'))).toBe(false)
  buildStarter(target)
  expect(existsSync(join(target, 'dist', 'admin.html'))).toBe(true)
  expect(
    readdirSync(join(target, 'dist', 'assets')).some((name) =>
      /^bingox-runtime-.*\.js$/.test(name),
    ),
  ).toBe(true)
}, 20000)

it('builds a local SEO starter with readable directory pages and a canonical sitemap', () => {
  const { target } = starter('seo')
  const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'))
  expect(manifest.dependencies['@bingox/head']).toBe('file:vendor/head')
  expect(existsSync(join(target, 'large'))).toBe(false)
  expect(existsSync(join(target, 'seo'))).toBe(false)
  buildStarter(target, 'https://guide.example.org/')
  const read = (file: string) => readFileSync(join(target, 'dist', file), 'utf8')
  expect(read('index.html')).toContain('<a href="/trails/">Forest trails</a>')
  expect(read('trails/index.html')).toContain('<h1>Forest trails</h1>')
  expect(read('trails/index.html')).toContain(
    'rel="canonical" href="https://guide.example.org/trails/"',
  )
  expect(read('sitemap.xml')).toContain('<loc>https://guide.example.org/trails/</loc>')
  expect(read('robots.txt')).toContain('Sitemap: https://guide.example.org/sitemap.xml')
}, 20000)

function buildStarter(target: string, site?: string) {
  // Link the generated vendor snapshot and locked workspace tools. The npm
  // archive install is covered by test:npm, while this unit test stays offline
  // even when the runner has an empty npm cache.
  const modules = join(target, 'node_modules')
  mkdirSync(join(modules, '@bingox'), { recursive: true })
  for (const [source, name] of [
    ['core', 'bingox'],
    ['router', '@bingox/router'],
    ['store', '@bingox/store'],
    ['vite-plugin', '@bingox/vite-plugin'],
  ]) {
    cpSync(join(target, 'vendor', source), join(modules, name), { recursive: true })
  }
  if (site) cpSync(join(target, 'vendor/head'), join(modules, '@bingox/head'), { recursive: true })
  const tools = {
    vite: 'node_modules/vite',
    typescript: 'node_modules/typescript',
    '@babel': 'packages/compiler/node_modules/@babel',
    '@types': 'node_modules/@types',
  }
  for (const [name, source] of Object.entries(tools)) {
    const destination = join(modules, name)
    mkdirSync(join(destination, '..'), { recursive: true })
    symlinkSync(resolve(source), destination, 'dir')
  }
  const bin = join(modules, '.bin')
  mkdirSync(bin)
  symlinkSync(resolve('node_modules/typescript/bin/tsc'), join(bin, 'tsc'))
  symlinkSync(resolve('node_modules/vite/bin/vite.js'), join(bin, 'vite'))
  const built = spawnSync('npm', ['run', 'build'], {
    cwd: target,
    encoding: 'utf8',
    env: site ? { ...process.env, SITE_URL: site } : process.env,
  })
  expect(built.status, built.stdout + built.stderr).toBe(0)
  expect(existsSync(join(target, 'dist', 'index.html'))).toBe(true)
}

it('rejects an unknown starter template before creating files', () => {
  const parent = mkdtempSync(join(tmpdir(), 'bingo-cli-invalid-'))
  onTestFinished(() => rmSync(parent, { recursive: true, force: true }))
  const target = join(parent, 'invalid-template')
  const result = spawnSync(
    process.execPath,
    ['packages/create-bingox/index.mjs', target, '--template', 'unknown'],
    { encoding: 'utf8' },
  )
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('Unknown template')
  expect(existsSync(target)).toBe(false)
})

it('shares core across starter packages and resolves their declarations', () => {
  const { target } = starter()
  // Resolve only the app's local dependencies, without a registry or the workspace aliases.
  for (const pkg of ['core', 'router', 'store']) {
    const name = pkg === 'core' ? 'bingox' : '@bingox/' + pkg
    cpSync(join(target, 'vendor', pkg), join(target, 'node_modules', name), {
      recursive: true,
    })
  }
  writeFileSync(
    join(target, 'demo.ts'),
    `
    import { createRoot, effect, flushSync } from 'bingox'
    import { createRef } from 'bingox/components'
    import { createNestedForm, formElement, queryParam, type NestedSnapshot } from 'bingox/forms'
    import { action } from 'bingox/async'
    import { sumBy, avgBy, countBy, groupBy } from 'bingox/compute'
    import { remember, type RememberProps } from 'bingox/memory'
    import { renderToString, renderToStream } from 'bingox/server'
    import { embed } from 'bingox/embed'
    import { hydrate } from 'bingox/hydrate'
    import { connectDevtools } from 'bingox/devtools'
    import { trace } from 'bingox/debug'
    import {activateWhenVisible} from 'bingox/island'
    import { scheduleFrames, type FrameTask } from 'bingox/frame'
    import { reactive, createStore } from '@bingox/store'
    import { createRouter, type Routes } from '@bingox/router'
    Object.assign(globalThis, {
      window: new EventTarget(),
      location: new URL('https://example.test/#/'),
    })
    const scope: RememberProps = { id: 'line', account: 'demo', version: 2, children: null }
    const editor = createNestedForm(() => ({ tags: ['first'] }), () => {})
    const sent: NestedSnapshot<{tags: string[]}> = editor.snapshot()
    if (sent.tags[0] !== 'first') throw Error('Invalid nested form snapshot')
    const candidate = createRoot(dispose => {
      // URL values can differ from their literal defaults.
      const page = queryParam.cell('page', 1)
      const term = queryParam.cell('q', '')
      const enabled = queryParam.cell('enabled', false)
      function setFields() {
        page.value = 2
        term.value = 'filter'
        enabled.value = true
        // @ts-expect-error A numeric parameter must reject arbitrary strings.
        page.value = 'two'
      }
      const rows = reactive([{units: 2}, {units: 4}])
      const units = sumBy.track(() => rows, row => row.units)
      const groups = groupBy.track(() => rows, row => row.units)
      const save = action(async function () {
        return this.isCurrent() ? units.value : 0
      })
      const a = avgBy.track(() => rows, row => row.units)
      const n = countBy.track(() => rows, row => row.units > 2)
      if (units.value !== 6 || groups.value.size !== 2 || a.value !== 3 || n.value !== 1)
        throw Error('Incorrect candidate aggregates')
      rows[0].units++
      return { save, dispose }
    })
    if (!scope.id || !remember.cell || !queryParam.cell || await candidate.save() !== 7)
      throw Error('Invalid candidate integration')
    candidate.dispose()
    if (await candidate.save() !== undefined) throw Error('Leaked action scope')
    const panel = createRef<{ focus(): void }>()
    if (panel.current !== null) throw Error('Unexpected initial component ref')
    if (![formElement, activateWhenVisible, renderToStream, embed, hydrate, trace, connectDevtools].every(fn => typeof fn === 'function') || renderToString(()=>'<hello>') !== '&lt;hello&gt;')
      throw Error('Missing optional entries')
    const routes: Routes = {
      '/': () => 'home',
      '/item/:id': ({ params, query }) => params.id + ':' + query.get('sort'),
      '*': () => 'missing',
    }
    const pages: string[] = []
    const navigation = createRoot((dispose) => {
      const router = createRouter(routes)
      const view = router.View()
      effect(() => { pages.push(String(view())) })
      return { dispose, router }
    })
    navigation.router.navigate('/item/red%20chair?sort=price')
    flushSync()
    location.hash = '/other'
    window.dispatchEvent(new Event('hashchange'))
    flushSync()
    if (pages.join(',') !== 'home,red chair:price,missing') throw Error('Router did not update')
    navigation.dispose()
    location.hash = '/'
    window.dispatchEvent(new Event('hashchange'))
    flushSync()
    if (navigation.router.path !== '/other' || pages.length !== 3) throw Error('Router listener leaked')

    const profile = reactive({ user: { name: 'A' } })
    const count = createStore({ n: 0 })
    const values: string[] = []
    const stop = effect(() => { values.push(profile.user.name + count.state.n) })
    profile.user.name = 'B'
    flushSync()
    count.patch({ n: 1 })
    flushSync()
    const callbacks = new Map<number, FrameRequestCallback>()
    globalThis.requestAnimationFrame = (fn) => { callbacks.set(0, fn); return 0 }
    globalThis.cancelAnimationFrame = (id) => { callbacks.delete(id) }
    const task: FrameTask = scheduleFrames(1, () => { count.patch({ n: 2 }) })
    callbacks.get(0)!(performance.now())
    if (values.at(-1) !== 'B2') throw Error('Separate flush queues')
    if (await task.done !== 'completed') throw Error('Frame did not complete')
    const { dispose, child } = createRoot((dispose) => ({
      dispose,
      child: scheduleFrames(1, () => { throw Error('Orphan frame') }),
    }))
    dispose()
    if (callbacks.size || await child.done !== 'cancelled') throw Error('Separate owner scopes')
    stop()
    console.log(values.join(','))
  `,
  )
  const run = (...args: string[]) =>
    spawnSync(process.execPath, args, { cwd: target, encoding: 'utf8' })
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
  const built = run(tsc, '--strict', '--target', 'ES2022', '--module', 'NodeNext', 'demo.ts')
  expect(built.status, built.stdout + built.stderr).toBe(0)
  const result = run('demo.js')
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout.trim()).toBe('A0,B0,B1,B2')
})
