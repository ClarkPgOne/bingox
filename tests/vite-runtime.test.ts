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
import { assert, expect, it, onTestFinished } from 'vitest'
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
