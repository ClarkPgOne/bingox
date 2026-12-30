// @vitest-environment node
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import { createServer, resolveConfig } from 'vite'
import bingo from '@bingox/vite-plugin'

it('keeps the app and packaged components on one runtime without disabling discovery', async () => {
  const config = await resolveConfig({ configFile: false, plugins: [bingo()] }, 'serve')
  expect(config.resolve.dedupe).toEqual(['bingox'])
  expect(config.optimizeDeps.exclude).toEqual([
    'bingox',
    '@bingox/ui',
    '@bingox/router',
    '@bingox/store',
  ])
  expect(config.optimizeDeps.noDiscovery).toBe(false)
  expect(config.define?.__BINGOX_DEV_CONTEXTS__).toBe(true)
  const production = await resolveConfig({ configFile: false, plugins: [bingo()] }, 'build')
  expect(production.define?.__BINGOX_DEV_CONTEXTS__).toBe(false)
})

it.each(['linked', 'installed'])(
  'resolves the same %s runtime for the app and UI',
  async (layout) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'bingox-vite-')))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const modules = join(root, 'node_modules')
    const ui = join(modules, '@bingox/ui')
    const runtime = join(modules, 'bingox')
    const source = layout === 'linked' ? join(root, 'vendor/core') : runtime
    mkdirSync(ui, { recursive: true })
    mkdirSync(source, { recursive: true })
    if (layout === 'linked') symlinkSync(source, runtime, 'junction')
    writeFileSync(
      join(source, 'package.json'),
      JSON.stringify({
        name: 'bingox',
        exports: { '.': './index.js', './components': './components.js' },
      }),
    )
    writeFileSync(join(source, 'index.js'), 'export const owner = {}')
    writeFileSync(join(source, 'components.js'), "export { owner } from './index.js'")
    // Without dedupe, Vite would resolve both UI imports against its own nested runtime.
    cpSync(source, join(ui, 'node_modules/bingox'), { recursive: true })
    writeFileSync(join(ui, 'package.json'), '{"name":"@bingox/ui","main":"./index.js"}')
    const imports = "import 'bingox'; import 'bingox/components'"
    writeFileSync(join(ui, 'index.js'), imports)
    writeFileSync(join(root, 'main.js'), imports + "; import '@bingox/ui'")

    const server = await createServer({
      root,
      configFile: false,
      cacheDir: join(modules, '.vite'),
      plugins: [bingo()],
      server: { middlewareMode: true, ws: false, watch: null },
      optimizeDeps: { entries: ['main.js'] },
    })
    onTestFinished(() => server.close())
    const { client } = server.environments
    await client.transformRequest('/main.js')
    const app = await client.moduleGraph.getModuleByUrl('/main.js')
    assert(app)
    const library = [...app.importedModules].find((mod) =>
      mod.url.startsWith('/node_modules/@bingox/ui/'),
    )
    assert(library, 'UI must stay outside the optimizer bundle')
    await client.transformRequest(library.url)
    expect(library.importedModules.size).toBe(2)
    for (const mod of library.importedModules)
      expect(app.importedModules.has(mod), mod.url).toBe(true)
  },
)

it('adds only missing defaults alongside existing Vite dependency settings', async () => {
  const config = await resolveConfig(
    {
      configFile: false,
      plugins: [bingo({ hot: true })],
      resolve: { dedupe: ['shared', 'bingox'], alias: { '@app': '/src' } },
      optimizeDeps: { include: ['legacy'], exclude: ['local', '@bingox/ui'] },
    },
    'serve',
  )
  expect(config.resolve.dedupe).toEqual(['shared', 'bingox'])
  expect(config.resolve.alias).toContainEqual({ find: '@app', replacement: '/src' })
  expect(config.optimizeDeps.include).toEqual(['legacy'])
  expect(config.optimizeDeps.exclude).toEqual([
    'local',
    '@bingox/ui',
    'bingox',
    '@bingox/router',
    '@bingox/store',
  ])
})

it('invalidates the optimizer key after a linked upgrade and cleans up the watcher', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bingox-version-')))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const core = join(root, 'vendor/core')
  mkdirSync(core, { recursive: true })
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ dependencies: { bingox: 'file:vendor/core' } }),
  )
  const file = join(core, 'package.json')
  const write = (version: string) =>
    writeFileSync(file, JSON.stringify({ name: 'bingox', version }))
  write('1.8.0')
  const config = () => resolveConfig({ root, configFile: false, plugins: [bingo()] }, 'serve')
  const original = (await config()).optimizeDeps.esbuildOptions?.define
  const server = await createServer({
    root,
    configFile: false,
    plugins: [bingo()],
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  onTestFinished(() => server.close())
  // A real restart constructs the new server before closing its predecessor.
  // The old closeBundle hook must not tear down the new server's watcher.
  write('1.9.0-dev.0')
  await server.restart(true)
  const refreshed = server.config.optimizeDeps.esbuildOptions?.define
  expect(refreshed).not.toEqual(original)
  const restarts: boolean[] = []
  server.restart = async (force) => {
    restarts.push(!!force)
  }
  write('1.9.0-dev.1')
  expect((await config()).optimizeDeps.esbuildOptions?.define).not.toEqual(refreshed)
  server.watcher.emit('all', 'change', file)
  server.watcher.emit('all', 'change', file)
  await vi.waitFor(() => expect(restarts).toEqual([true]), { timeout: 3000 })
  write('1.9.0-dev.2')
  server.watcher.emit('all', 'change', file)
  await server.close()
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(restarts).toEqual([true])
})

it('asks for a new Vite process when the running compiler is replaced', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bingox-compiler-')))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const dir = join(root, 'vendor/vite-plugin')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ devDependencies: { '@bingox/vite-plugin': 'file:vendor/vite-plugin' } }),
  )
  const file = join(dir, 'package.json')
  const write = (version: string) =>
    writeFileSync(file, JSON.stringify({ name: '@bingox/vite-plugin', version }))
  write('1.9.0-dev.0')
  const server = await createServer({
    root,
    configFile: false,
    plugins: [bingo()],
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  onTestFinished(() => server.close())
  const warn = vi.spyOn(server.config.logger, 'warn').mockImplementation(() => {})
  const send = vi.spyOn(server.ws, 'send')
  write('1.9.0-dev.1')
  server.watcher.emit('all', 'change', file)
  await vi.waitFor(
    () => expect(warn).toHaveBeenCalledWith(expect.stringMatching(/BINGO_PLUGIN_RESTART.*--force/)),
    { timeout: 3000 },
  )
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }))
})

it.each([true, false])('detects an installed UI replacement with icons=%s', async (icons) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bingox-ui-upgrade-')))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const ui = join(root, 'node_modules/@bingox/ui')
  mkdirSync(join(ui, 'lib'), { recursive: true })
  writeFileSync(join(ui, 'package.json'), '{"name":"@bingox/ui","version":"1.0.0"}')
  const entry = join(ui, 'lib/vite.js')
  writeFileSync(entry, 'export const paths = {}')
  const server = await createServer({
    root,
    configFile: false,
    plugins: [bingo(), icons && { name: 'bingox-ui:icons' }],
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  onTestFinished(() => server.close())
  const restart = vi.spyOn(server, 'restart').mockResolvedValue(undefined)
  const send = vi.spyOn(server.ws, 'send')
  const warn = vi.spyOn(server.config.logger, 'warn').mockImplementation(() => {})
  writeFileSync(entry, 'export const corePaths = {}')
  // No watcher or lockfile event: installed files are ignored by Vite.
  if (icons) {
    await vi.waitFor(
      () =>
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/BINGO_PLUGIN_RESTART.*--force/)),
      { timeout: 5000 },
    )
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }))
    expect(restart).not.toHaveBeenCalled()
  } else {
    await vi.waitFor(() => expect(restart).toHaveBeenCalledWith(true), { timeout: 5000 })
    expect(warn).not.toHaveBeenCalled()
  }
})

it.each(['link', 'copy'])(
  'tracks resolved %s subpaths and shared modules independently of vendor changes',
  async (layout) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'bingox-resolve-')))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const source = join(root, 'vendor/core'),
      installed = join(root, 'node_modules/bingox')
    mkdirSync(source, { recursive: true })
    mkdirSync(join(root, 'node_modules'))
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ dependencies: { bingox: 'file:vendor/core' } }),
    )
    writeFileSync(
      join(source, 'package.json'),
      JSON.stringify({
        name: 'bingox',
        version: '1.9.0',
        exports: { '.': './index.js', './forms': { import: './extra/forms.js' } },
      }),
    )
    mkdirSync(join(source, 'extra'))
    for (const file of ['index.js', 'extra/forms.js', 'shared-demo.js'])
      writeFileSync(join(source, file), 'export const value=0')
    if (layout === 'link') symlinkSync(source, installed, 'junction')
    else cpSync(source, installed, { recursive: true })
    const config = async () =>
      (await resolveConfig({ root, configFile: false, plugins: [bingo()] }, 'serve')).optimizeDeps
        .esbuildOptions?.define
    const before = await config()
    writeFileSync(join(source, 'extra/forms.js'), 'export const value=1')
    if (layout === 'copy') expect(await config()).toEqual(before)
    else expect(await config()).not.toEqual(before)
    const subpath = await config()
    writeFileSync(join(installed, 'extra/forms.js'), 'export const value=2')
    const next = await config()
    expect(next).not.toEqual(subpath)
    writeFileSync(join(installed, 'shared-demo.js'), 'export const value=3')
    expect(await config()).not.toEqual(next)
    const server = await createServer({
      root,
      configFile: false,
      plugins: [bingo()],
      server: { middlewareMode: true, ws: false, watch: null },
      optimizeDeps: { noDiscovery: true },
    })
    onTestFinished(() => server.close())
    const restart = vi.spyOn(server, 'restart').mockResolvedValue(undefined)
    writeFileSync(join(installed, 'shared-demo.js'), 'export const value=4')
    if (layout === 'link') server.watcher.emit('all', 'change', join(source, 'shared-demo.js'))
    await vi.waitFor(() => expect(restart).toHaveBeenCalledWith(true), { timeout: 5000 })
  },
)
