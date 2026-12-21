import { hash } from 'node:crypto'
import { posix, win32 } from 'node:path'
import type { Plugin } from 'vite'
import { compile, toDiagnostic } from '@bingox/compiler'
import { hotId, hotSource } from './hot.js'

interface PluginDiagnostic {
  code: string
  message: string
  hint: string
  filename: string
  line?: number
  column?: number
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
export default function bingo(
  options: {
    automatic?: boolean
    /** Set to false to keep 1.0 setup snapshots for destructured component props. */
    reactiveProps?: boolean
    hot?: boolean
    server?: boolean
    hydrate?: boolean | ((filename: string) => boolean)
    debug?: boolean | ((filename: string) => boolean)
    /** Receive a structured compiler error before Vite formats it. */
    onDiagnostic?: (diagnostic: PluginDiagnostic) => void
  } = {},
): Plugin {
  let hot = false
  let dev = false
  let projectRoot = ''
  return {
    configResolved(config) {
      projectRoot = config.root?.replaceAll('\\', '/') ?? ''
      dev = config.command === 'serve' && !config.isProduction && config.mode !== 'test'
      hot = dev && options.hot === true && config.server.hmr !== false
    },
    name: 'bingo:jsx',
    enforce: 'pre',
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
      let output
      try {
        const moduleName = draftFilename(projectRoot, filename)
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
        })
        if (output.map && moduleName !== filename)
          output.map.sources = output.map.sources.map((source) =>
            source === moduleName ? filename : source,
          )
      } catch (error) {
        const d = toDiagnostic(error, filename)
        options.onDiagnostic?.(d)
        this.error(
          { message: '[' + d.code + '] ' + d.message + '\n' + d.hint },
          d.line === undefined ? undefined : { line: d.line, column: d.column ?? 0 },
        )
      }
      if (compiled) return { code: 'export default ' + JSON.stringify(output.code), map: null }
      return output
    },
  }
}
