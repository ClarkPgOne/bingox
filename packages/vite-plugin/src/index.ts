import { hash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import type { Plugin } from 'vite'
import { compile, toDiagnostic } from '@bingox/compiler'
import { hotId, hotSource } from './hot.js'
import { runtimeVersions, watchRuntime } from './runtime-versions.js'

/** Stable major version for the Vite plugin extension surface. */
export const BINGO_PLUGIN_API_VERSION = 1 as const

export interface BingoPluginDiagnostic {
  readonly code: string
  readonly message: string
  readonly hint: string
  readonly filename: string
  readonly line?: number
  readonly column?: number
}

/** Context shared by transform and diagnostic hooks. */
export interface BingoPluginLifecycleContext {
  readonly apiVersion: typeof BINGO_PLUGIN_API_VERSION
  readonly projectRoot: string
  readonly command: 'serve' | 'build'
  readonly mode: string
}

export interface BingoPluginEndContext extends BingoPluginLifecycleContext {
  readonly error: unknown
}

export interface BingoPluginContext {
  readonly id: string
  readonly filename: string
  readonly query: string
  readonly moduleName: string
  readonly projectRoot: string
  readonly command: 'serve' | 'build'
  readonly mode: string
  readonly ssr: boolean
  readonly compiled: boolean
}

/** Read-only information about one successful JSX or TSX transform. */
export interface BingoTransformInfo extends BingoPluginContext {
  readonly source: string
  readonly code: string
  readonly map: unknown
}

/** Callback invoked after a matching source module has compiled successfully. */
export type BingoCompilerHook = (info: BingoTransformInfo) => void

/** Callback invoked before Vite receives a structured compiler failure. */
export type BingoStartHook = (context: BingoPluginLifecycleContext) => void
export type BingoEndHook = (context: BingoPluginEndContext) => void

export type BingoDiagnosticHook = (
  diagnostic: BingoPluginDiagnostic,
  context: BingoPluginContext,
) => void

export interface BingoPluginOptions {
  automatic?: boolean
  /** Set to false to keep 1.0 setup snapshots for destructured component props. */
  reactiveProps?: boolean
  hot?: boolean
  server?: boolean
  hydrate?: boolean | ((filename: string) => boolean)
  debug?: boolean | ((filename: string) => boolean)
  /** Fail fast when an integration requires a different hook contract. */
  expectedApiVersion?: number
  /** Called once per Vite build before the first transform. */
  onStart?: BingoStartHook
  /** Called once per Vite build after transforms finish. */
  onEnd?: BingoEndHook
  /** Receive a structured compiler error before Vite formats it. */
  onDiagnostic?: BingoDiagnosticHook
  /** Observe successful transforms without changing generated output. */
  onTransform?: BingoCompilerHook
}

export interface BingoPlugin extends Plugin {
  readonly apiVersion: typeof BINGO_PLUGIN_API_VERSION
}
function draftFilename(root: string, filename: string) {
  if (!root || /^\/@(?:id|fs)\//.test(filename)) return filename
  const paths = /^[a-z]:\//i.test(root) || root.startsWith('//') ? win32 : posix
  const file = filename.replaceAll('\\', '/')
  if (!paths.isAbsolute(file) || !paths.isAbsolute(root)) return filename
  const relative = paths.relative(root, file).replaceAll('\\', '/')
  if (!relative.startsWith('../') && !paths.isAbsolute(relative)) return relative
  // Separate sibling packages even when their paths from src/ are identical.
  // A path outside the root can contain user directories or an absolute path on another drive.
  return '../' + hash('sha256', relative).slice(0, 32) + '/' + paths.basename(file)
}

/** Run before Vite's TS transform. Preserve raw imports for source viewers. */
export default function bingo(options: BingoPluginOptions = {}): BingoPlugin {
  // Vite creates the replacement server before closing the old one. A shared
  // plugin instance must only dispose the closing environment's watcher.
  const watchers = new WeakMap<object, () => void>()
  let hot = false
  let dev = false
  let projectRoot = ''
  let command: 'serve' | 'build' = 'build'
  let mode = 'production'
  const lifecycle = (ended: boolean, error?: unknown) =>
    Object.freeze({
      apiVersion: BINGO_PLUGIN_API_VERSION,
      projectRoot,
      command,
      mode,
      ...(ended ? { error: error ?? null } : {}),
    })
  return {
    apiVersion: BINGO_PLUGIN_API_VERSION,
    config(config, env) {
      // A prebundled UI can capture its own copy of the linked runtime's component context.
      // Vite merges arrays, so only contribute entries the app hasn't already configured.
      const packages = ['bingox', '@bingox/ui', '@bingox/router', '@bingox/store']
      return {
        // A guarded constant also works in plain scripts built without Vite.
        define: {
          __BINGOX_DEV_CONTEXTS__:
            config.define?.__BINGOX_DEV_CONTEXTS__ ??
            (env.command === 'serve' && env.mode !== 'production' && env.mode !== 'test'),
        },
        resolve: { dedupe: config.resolve?.dedupe?.includes('bingox') ? [] : ['bingox'] },
        optimizeDeps: {
          exclude: packages.filter((id) => !config.optimizeDeps?.exclude?.includes(id)),
          // Vite includes optimizer options in its cache key. Linked vendor upgrades
          // can leave the lockfile unchanged.
          ...(env.command === 'serve' && {
            esbuildOptions: {
              define: {
                __BINGOX_OPTIMIZER_VERSION__: JSON.stringify(
                  runtimeVersions(config.root || process.cwd()).key,
                ),
              },
            },
          }),
        },
      }
    },
    configResolved(config) {
      if (
        options.expectedApiVersion !== undefined &&
        options.expectedApiVersion !== BINGO_PLUGIN_API_VERSION
      )
        throw new Error(
          `BingoX Vite plugin API mismatch: expected ${options.expectedApiVersion}, got ${BINGO_PLUGIN_API_VERSION}`,
        )
      projectRoot = config.root?.replaceAll('\\', '/') ?? ''
      command = config.command
      mode = config.mode
      dev = config.command === 'serve' && !config.isProduction && config.mode !== 'test'
      hot = dev && options.hot === true && config.server.hmr !== false
    },
    name: 'bingo:jsx',
    configureServer(server) {
      watchers.set(server.environments.client, watchRuntime(server))
    },
    closeBundle() {
      watchers.get(this.environment)?.()
      watchers.delete(this.environment)
    },
    enforce: 'pre',
    buildStart() {
      try {
        options.onStart?.(lifecycle(false))
      } catch {
        // Lifecycle observers are informational and cannot break a build.
      }
    },
    buildEnd(error) {
      try {
        options.onEnd?.(lifecycle(true, error ?? null) as BingoPluginEndContext)
      } catch {
        // Lifecycle observers are informational and cannot break a build.
      }
    },
    resolveId(id) {
      if (hot && id === hotId) return '\0' + hotId
    },
    load(id) {
      if (hot && id === '\0' + hotId) return hotSource
    },
    transform(source, id, context) {
      const [filename, query = ''] = id.split('?')
      if (
        !/\.[jt]sx$/.test(filename) ||
        filename.includes('/node_modules/') ||
        /(?:^|&)(raw|url|worker|sharedworker)(?:&|$)/.test(query)
      )
        return null
      const compiled = new URLSearchParams(query).has('compiled')
      const moduleName = draftFilename(projectRoot, filename)
      const pluginContext = Object.freeze({
        id,
        filename,
        query,
        moduleName,
        projectRoot,
        command,
        mode,
        ssr: context?.ssr === true,
        compiled,
      }) satisfies BingoPluginContext
      let output
      try {
        output = compile(source, {
          filename: moduleName,
          automatic: options.automatic,
          reactiveProps: options.reactiveProps,
          debug:
            dev &&
            !context?.ssr &&
            !compiled &&
            (typeof options.debug === 'function'
              ? options.debug(filename)
              : options.debug === true),
          server: options.server === true && context?.ssr === true && !compiled,
          hydrate:
            !context?.ssr &&
            !compiled &&
            (typeof options.hydrate === 'function'
              ? options.hydrate(filename)
              : options.hydrate === true),
          hot: hot && !context?.ssr && !compiled,
          hotRuntime: hotId,
          onWarning:
            dev && !context?.ssr && !compiled
              ? (d) =>
                  this?.warn?.(
                    { message: '[' + d.code + '] ' + d.message + '\n' + d.hint },
                    d.line === undefined ? undefined : { line: d.line, column: d.column ?? 0 },
                  )
              : undefined,
        })
        if (output.map && moduleName !== filename)
          output.map.sources = output.map.sources.map((source) =>
            source === moduleName ? filename : source,
          )
      } catch (error) {
        const d = toDiagnostic(error, filename)
        try {
          options.onDiagnostic?.(Object.freeze(d), pluginContext)
        } catch {
          // Tooling observers must not replace the compiler error Vite reports.
        }
        this.error(
          { message: '[' + d.code + '] ' + d.message + '\n' + d.hint },
          d.line === undefined ? undefined : { line: d.line, column: d.column ?? 0 },
        )
      }
      const result = compiled
        ? { code: 'export default ' + JSON.stringify(output.code), map: null }
        : output
      try {
        options.onTransform?.(Object.freeze({ ...pluginContext, source, ...result }))
      } catch {
        // Transform observers are informational and cannot break a build.
      }
      return result
    },
  }
}
