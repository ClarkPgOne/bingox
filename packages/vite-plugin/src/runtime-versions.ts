import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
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

export function runtimeVersions(root: string) {
  const app = manifest(join(root, 'package.json'))
  const files = [join(root, 'package.json')]
  const versions = dependencies.map((name) => {
    const spec = app?.dependencies?.[name] ?? app?.devDependencies?.[name]
    const installed = join(root, 'node_modules', name, 'package.json')
    const file =
      spec?.startsWith('file:') && !spec.endsWith('.tgz')
        ? resolve(root, spec.slice(5), 'package.json')
        : installed
    files.push(file)
    const pkg = manifest(file)
    return [name, spec, pkg?.name === name ? pkg.version : undefined]
  })
  return {
    files,
    key: hash('sha256', JSON.stringify(versions)).slice(0, 16),
    plugin: versions.at(-1)?.[2],
  }
}

// Vite ignores node_modules changes. Re-read resolved manifests when the project
// lockfile changes, as well as watching linked packages in local starters.
export function watchRuntime(server: ViteDevServer) {
  const { root, logger } = server.config
  const initial = runtimeVersions(root)
  const files = new Set(initial.files)
  for (const name of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'])
    files.add(join(root, name))
  if (pluginFile) files.add(pluginFile)
  let timer: ReturnType<typeof setTimeout> | undefined
  let notified = false
  const notice = () => {
    if (notified) return
    notified = true
    const message =
      '[BINGO_PLUGIN_RESTART] The BingoX Vite plugin changed. Stop this process and restart Vite with --force to reload the compiler and its dependency cache.'
    logger.warn(message)
    server.ws.send({ type: 'error', err: { message, stack: '', plugin: 'bingo:jsx' } })
  }
  const stale = () => pluginFile && loadedVersion && manifest(pluginFile)?.version !== loadedVersion
  if (stale()) notice()
  const onChange = (_event: string, file: string) => {
    if (!files.has(resolve(root, file)) || notified) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      const next = runtimeVersions(root)
      if (stale() || next.plugin !== initial.plugin) return notice()
      if (next.key === initial.key) return
      logger.info('[BINGO_RUNTIME_CHANGED] Refreshing BingoX dependencies.')
      server.restart(true).catch((error: unknown) => logger.error(String(error)))
    }, 300)
  }
  server.watcher.add(
    [...files].filter(
      (file) => !file.includes('node_modules') && basename(file) === 'package.json',
    ),
  )
  server.watcher.on('all', onChange)
  return () => {
    clearTimeout(timer)
    server.watcher.off('all', onChange)
  }
}
