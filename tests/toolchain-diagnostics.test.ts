import { expect, it, vi } from 'vitest'
import bingo, { BINGO_PLUGIN_API_VERSION } from '@bingox/vite-plugin'

it('forwards structured compiler diagnostics through the Vite plugin', () => {
  const reports: unknown[] = []
  const plugin = bingo({ onDiagnostic: (report) => reports.push(report) })
  const transform = plugin.transform as (source: string, id: string) => unknown
  const error = vi.fn(() => {
    throw new Error('vite stopped')
  })

  expect(() =>
    transform.call({ error }, 'const Page = () => <input bind:bad={value}/>', '/src/Page.tsx'),
  ).toThrow('vite stopped')
  expect(reports).toEqual([
    expect.objectContaining({
      code: 'BINGO_BINDING',
      filename: '/src/Page.tsx',
      line: 1,
      column: expect.any(Number),
    }),
  ])
  expect(error).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringMatching(/^\[BINGO_BINDING\]/) }),
    expect.objectContaining({ line: 1 }),
  )
})

it('exposes a stable plugin API version and read-only transform context', () => {
  const transforms: Array<{
    id: string
    filename: string
    moduleName: string
    command: string
    mode: string
    ssr: boolean
    compiled: boolean
    frozen: boolean
  }> = []
  const plugin = bingo({
    onTransform(info) {
      transforms.push({
        id: info.id,
        filename: info.filename,
        moduleName: info.moduleName,
        command: info.command,
        mode: info.mode,
        ssr: info.ssr,
        compiled: info.compiled,
        frozen: Object.isFrozen(info),
      })
    },
  })
  const configure = plugin.configResolved as (config: object) => void
  const transform = plugin.transform as (
    source: string,
    id: string,
    context?: { ssr?: boolean },
  ) => {
    code: string
    map: unknown
  }

  expect(plugin.apiVersion).toBe(BINGO_PLUGIN_API_VERSION)
  configure({
    command: 'build',
    mode: 'production',
    root: '/workspace',
    isProduction: true,
    server: {},
  })
  transform('const Page = () => <main>Hello</main>', '/workspace/src/Page.tsx?direct', {
    ssr: true,
  })
  transform('const Page = () => <main>Hello</main>', '/workspace/src/Page.tsx?compiled')

  expect(transforms).toEqual([
    expect.objectContaining({
      id: '/workspace/src/Page.tsx?direct',
      filename: '/workspace/src/Page.tsx',
      moduleName: 'src/Page.tsx',
      command: 'build',
      mode: 'production',
      ssr: true,
      compiled: false,
      frozen: true,
    }),
    expect.objectContaining({
      id: '/workspace/src/Page.tsx?compiled',
      filename: '/workspace/src/Page.tsx',
      moduleName: 'src/Page.tsx',
      command: 'build',
      mode: 'production',
      ssr: false,
      compiled: true,
      frozen: true,
    }),
  ])
})

it('isolates observer failures from compiler output and diagnostics', () => {
  const onTransform = vi.fn(() => {
    throw new Error('observer failed')
  })
  const onDiagnostic = vi.fn(() => {
    throw new Error('diagnostic observer failed')
  })
  const plugin = bingo({ onTransform, onDiagnostic })
  const configure = plugin.configResolved as (config: object) => void
  const transform = plugin.transform as (source: string, id: string) => { code: string }
  const viteError = vi.fn((error: unknown) => {
    throw error
  })

  configure({
    command: 'build',
    mode: 'production',
    root: '/workspace',
    isProduction: true,
    server: {},
  })
  expect(
    transform('const Page = () => <main>Hello</main>', '/workspace/src/Page.tsx').code,
  ).toContain('Hello')
  expect(onTransform).toHaveBeenCalledTimes(1)

  expect(() =>
    transform.call(
      { error: viteError },
      'const Page = () => <input bind:bad={value}/>',
      '/workspace/src/Page.tsx',
    ),
  ).toThrow()
  expect(onDiagnostic).toHaveBeenCalledTimes(1)
  expect(viteError).toHaveBeenCalledTimes(1)
})

it('runs lifecycle hooks in order with frozen contexts and build errors', () => {
  const events: Array<{ kind: string; context: Record<string, unknown> }> = []
  const plugin = bingo({
    expectedApiVersion: BINGO_PLUGIN_API_VERSION,
    onStart(context) {
      events.push({ kind: 'start', context })
    },
    onTransform(info) {
      events.push({ kind: 'transform', context: info })
    },
    onEnd(context) {
      events.push({ kind: 'end', context })
    },
  })
  const configure = plugin.configResolved as (config: object) => void
  const start = plugin.buildStart as () => void
  const end = plugin.buildEnd as (error?: Error) => void
  const transform = plugin.transform as (source: string, id: string) => { code: string }
  configure({
    command: 'build',
    mode: 'production',
    root: '/workspace',
    isProduction: true,
    server: {},
  })
  start()
  transform('const Page = () => <main>Hello</main>', '/workspace/src/Page.tsx')
  end(new Error('build failed'))
  expect(events.map(({ kind }) => kind)).toEqual(['start', 'transform', 'end'])
  expect(events[0].context).toMatchObject({
    apiVersion: BINGO_PLUGIN_API_VERSION,
    projectRoot: '/workspace',
    command: 'build',
    mode: 'production',
  })
  expect(events[0].context).not.toHaveProperty('error')
  expect(events[1].context).toMatchObject({ filename: '/workspace/src/Page.tsx' })
  expect(events[2].context).toMatchObject({ error: expect.any(Error) })
  expect(Object.isFrozen(events[0].context)).toBe(true)
  expect(Object.isFrozen(events[2].context)).toBe(true)
})

it('fails fast on an incompatible API and isolates lifecycle observers', () => {
  const configure = (plugin: ReturnType<typeof bingo>) => {
    ;(plugin.configResolved as (config: object) => void)({
      command: 'build',
      mode: 'production',
      root: '/workspace',
      isProduction: true,
      server: {},
    })
  }
  expect(() => configure(bingo({ expectedApiVersion: 99 }))).toThrow(/API mismatch/)
  const plugin = bingo({
    onStart: () => {
      throw Error('start observer')
    },
    onEnd: () => {
      throw Error('end observer')
    },
  })
  configure(plugin)
  expect(() => (plugin.buildStart as () => void)()).not.toThrow()
  expect(() => (plugin.buildEnd as () => void)(undefined)).not.toThrow()
})
