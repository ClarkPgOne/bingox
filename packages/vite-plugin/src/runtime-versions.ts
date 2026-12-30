import { createRequire } from 'node:module'
import { hash } from 'node:crypto'
import {
  realpathSync,
  readdirSync,
  existsSync,
  readFileSync,
  watchFile,
  unwatchFile,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ViteDevServer } from 'vite'

const dependencies = [
  'bingox',
  '@bingox/router',
  '@bingox/store',
  '@bingox/ui',
  '@bingox/vite-plugin',
]

function manifest(file: string) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as {
      exports?: unknown
      name?: string
      version?: string
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
  } catch {
    // A package may be optional or temporarily absent while npm replaces it.
    return undefined
  }
}

// The starter bundles index.js next to package.json. Workspace builds use dist/.
const here = import.meta.url.startsWith('file:')
  ? dirname(fileURLToPath(import.meta.url))
  : undefined
const pluginFile =
  here &&
  [join(here, 'package.json'), join(here, '..', 'package.json')].find(
    (file) => manifest(file)?.name === '@bingox/vite-plugin',
  )
const loadedVersion = pluginFile && manifest(pluginFile)?.version

function fingerprint(file: string) {
  try {
    return hash('sha256', readFileSync(file)).slice(0, 16)
  } catch {
    return undefined
  }
}

// Vite can rebuild browser dependencies in place. Node keeps imported config
// modules alive even across server.restart(), including the icon plugin's data.
const loadedIcons = new Map<string, string>()
const iconFiles = ['lib/vite.js', 'lib/icon-paths.js', 'lib/icon-catalog.js']

// Match Node's nearest installed package, including hoisted and scoped packages.
// With npm --install-links a file: dependency is copied, not linked to its source.
function locate(root: string, name: string, spec?: string) {
  const installed = join(root, 'node_modules', name, 'package.json')
  const paths = createRequire(join(root, 'package.json')).resolve.paths(name) ?? []
  for (const path of paths) {
    const file = join(path, name, 'package.json')
    if (existsSync(file)) return { file: realpathSync(file), installed: file }
  }
  const file =
    spec?.startsWith('file:') && !spec.endsWith('.tgz')
      ? resolve(root, spec.slice(5), 'package.json')
      : installed
  return { file, installed }
}

function runtimeEntries(dir: string, exports: unknown, ui: boolean) {
  const entries = new Set<string>(ui ? iconFiles : [])
  function add(value: unknown) {
    if (typeof value === 'string') {
      if (/^\.\/[^*]+\.(?:[mc]?js|css)$/.test(value) && !value.split('/').includes('..'))
        entries.add(value.slice(2))
    } else if (value && typeof value === 'object') {
      for (const item of Object.values(value)) add(item)
    }
  }
  add(exports)
  // Include the non-exported chunks shared by the entry points. Do not recurse
  // through node_modules, per-icon assets, maps or declaration trees.
  for (const folder of ['', ui ? 'lib' : 'dist']) {
    const path = join(dir, folder)
    if (!existsSync(path)) continue
    for (const file of readdirSync(path)) {
      if (/\.(?:[cm]?js|css)$/.test(file)) entries.add(folder ? folder + '/' + file : file)
    }
  }
  return [...entries].sort()
}

export function runtimeVersions(root: string) {
  root = resolve(root)
  const app = manifest(join(root, 'package.json'))
  const files = new Set([join(root, 'package.json')])
  const versions = dependencies.map((name) => {
    const spec = app?.dependencies?.[name] ?? app?.devDependencies?.[name]
    const { file, installed } = locate(root, name, spec)
    files.add(installed)
    files.add(file)
    const pkg = manifest(file)
    const dir = dirname(file)
    const entries = runtimeEntries(dir, pkg?.exports, name === '@bingox/ui')
    const digests = Object.fromEntries(
      entries.map((entry) => {
        const path = join(dir, entry)
        files.add(path)
        return [entry, fingerprint(path)]
      }),
    )
    return { name, spec, file, version: pkg?.name === name ? pkg.version : undefined, digests }
  })
  const ui = versions.find((pkg) => pkg.name === '@bingox/ui')!
  return {
    files: [...files],
    versions,
    icons: JSON.stringify([ui.version, ui.file, ...iconFiles.map((key) => ui.digests[key])]),
    key: hash('sha256', JSON.stringify(versions)).slice(0, 16),
    plugin: JSON.stringify(versions.at(-1)),
  }
}

function diagnostics(before: ReturnType<typeof runtimeVersions>, after = before) {
  return after.versions
    .flatMap((pkg, i) => {
      if (!pkg.version && !before.versions[i].version) return []
      const old = before.versions[i]
      const paths = new Set([...Object.keys(pkg.digests), ...Object.keys(old.digests)])
      const changes = [...paths].filter((path) => old.digests[path] !== pkg.digests[path])
      if (before !== after && JSON.stringify(old) === JSON.stringify(pkg)) return []
      return [
        pkg.name +
          '@' +
          (pkg.version ?? 'missing') +
          ' ' +
          pkg.file +
          (changes.length ? ' changed ' + changes.join(', ') : ''),
      ]
    })
    .join('\n')
}

// Vite ignores node_modules changes. Re-read resolved manifests when the project
// lockfile changes, as well as watching linked packages in local starters.
export function watchRuntime(server: ViteDevServer) {
  const { root, logger } = server.config
  const initial = runtimeVersions(root)
  const debug = process.env.BINGOX_DEBUG_RUNTIME === '1'
  if (debug) logger.info('[BINGO_RUNTIME]\n' + diagnostics(initial))
  const icons = server.config.plugins.some((plugin) => plugin.name === 'bingox-ui:icons')
  if (icons && !loadedIcons.has(root)) loadedIcons.set(root, initial.icons)
  const files = new Set(initial.files)
  for (const name of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'])
    files.add(join(root, name))
  if (pluginFile) files.add(pluginFile)
  let timer: ReturnType<typeof setTimeout> | undefined
  let notified = false
  let restarting = false
  const message =
    '[BINGO_PLUGIN_RESTART] The BingoX Vite plugin or @bingox/ui icon plugin changed. Stop this process and restart Vite with --force to reload Node modules and the dependency cache.'
  const notice = () => {
    if (notified) return
    notified = true
    logger.warn(message)
    server.ws.send({ type: 'error', err: { message, stack: '', plugin: 'bingo:jsx' } })
  }
  const stale = (next: typeof initial) =>
    (pluginFile && loadedVersion && manifest(pluginFile)?.version !== loadedVersion) ||
    next.plugin !== initial.plugin ||
    (icons && next.icons !== loadedIcons.get(root))
  if (stale(initial)) notice()
  // A tab opened after the websocket notification must also see the diagnostic.
  server.middlewares.use((req, res, next) => {
    if (!notified || !req.headers.accept?.includes('text/html')) return next()
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(message)
  })
  const onChange = (_event: string, file: string) => {
    if (!files.has(resolve(root, file)) || notified || restarting) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      const next = runtimeVersions(root)
      if (debug && next.key !== initial.key)
        logger.info('[BINGO_RUNTIME]\n' + diagnostics(initial, next))
      if (stale(next)) return notice()
      if (next.key === initial.key) return
      logger.info('[BINGO_RUNTIME_CHANGED] Refreshing BingoX dependencies.')
      restarting = true
      server.restart(true).catch((error: unknown) => {
        logger.error(String(error))
        notice()
      })
    }, 300)
  }
  // Poll just the installed entry points (stat only), never the dependency
  // directory. This also covers same-version replacements with no lockfile edit.
  const installed = [...files].filter((file) => file.includes('node_modules'))
  const installedChange = () => onChange('change', join(root, 'package.json'))
  for (const file of installed)
    watchFile(file, { persistent: false, interval: 750 }, installedChange)
  server.watcher.add([...files].filter((file) => !file.includes('node_modules')))
  server.watcher.on('all', onChange)
  return () => {
    clearTimeout(timer)
    for (const file of installed) unwatchFile(file, installedChange)
    server.watcher.off('all', onChange)
  }
}
