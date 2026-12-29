#!/usr/bin/env node
import { mkdir, writeFile, readFile, readdir, cp, rm } from 'node:fs/promises'
import { run } from './destination.mjs'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const packages = resolve(here, '..')
const json = async (path) => JSON.parse(await readFile(path, 'utf8'))
const workspace = await json(join(packages, '../package.json'))
const compiler = await json(join(packages, 'compiler/package.json'))
// Pin the runtime and every vendor peer to the same candidate.
const coreManifest = await json(join(packages, 'core/package.json'))
const version = workspace.version
if (coreManifest.version !== version) throw new Error('BingoX: inconsistent starter version')
const entries = Object.keys(coreManifest.exports)
  .filter((key) => key.startsWith('./') && !key.endsWith('.css'))
  .map((key) => key.slice(2))
const manifest = (dir, data) =>
  writeFile(join(dir, 'package.json'), JSON.stringify(data, null, 2) + '\n')

await run(async (target, name, template) => {
  await cp(join(here, 'template'), target, { recursive: true })
  if (template === 'large') {
    await cp(join(target, 'large'), target, { recursive: true, force: true })
    await rm(join(target, 'large'), { recursive: true, force: true })
  } else if (name !== 'template') {
    await rm(join(target, 'large'), { recursive: true, force: true })
  }
  await manifest(target, {
    name,
    private: true,
    type: 'module',
    scripts: {
      dev: 'vite',
      build: 'tsc --noEmit && vite build',
      typecheck: 'tsc --noEmit',
      preview: 'vite preview',
    },
    dependencies: {
      bingox: 'file:vendor/core',
      '@bingox/router': 'file:vendor/router',
      '@bingox/store': 'file:vendor/store',
    },
    devDependencies: {
      '@bingox/vite-plugin': 'file:vendor/vite-plugin',
      vite: workspace.devDependencies.vite,
      typescript: workspace.devDependencies.typescript,
    },
  })

  // A portable snapshot keeps the starter usable without a public package or a link to this repo.
  for (const pkg of ['core', 'router', 'store', 'vite-plugin']) {
    const core = pkg === 'core'
    const store = pkg === 'store'
    const usesCore = store || pkg === 'router'
    const plugin = pkg === 'vite-plugin'
    const dir = join(target, 'vendor', pkg)
    const src = join(packages, pkg, 'dist')
    const babel = {
      '@babel/core': compiler.dependencies['@babel/core'],
      '@babel/types': compiler.dependencies['@babel/types'],
    }
    await build({
      // Keep checkout and temporary paths out of generated bundle comments.
      absWorkingDir: dirname(packages),
      // Share private reactions and mount ownership without exposing them on the root entry.
      entryPoints: (core ? ['index', 'compute', 'mount-context'] : ['index']).map((name) =>
        join(src, name + '.js'),
      ),
      splitting: core,
      chunkNames: 'shared-[hash]',
      bundle: !store,
      format: 'esm',
      platform: plugin ? 'node' : 'browser',
      target: 'es2022',
      // The router and store share the app's active effect, cleanup owner and flush queue.
      external: plugin ? Object.keys(babel) : pkg === 'router' ? ['bingox'] : [],
      outdir: dir,
    })
    if (core)
      for (const file of ['form.css', 'dense.css'])
        await cp(join(packages, 'core', file), join(dir, file))
    if (core || store) {
      // Share the core owner and the store's canonical proxy cache across optional entries.
      const modules = core
        ? [
            ...entries.filter((name) => name !== 'compute'),
            'cancellable-lazy',
            'row-key',
            'boundary',
            'component-bindings',
            'lifecycle',
            'dom-effects',
            'branch',
            'nested-form',
            'transition',
            'readonly-context',
            'draft-context',
            'error-context',
            'preedit',
          ]
        : ['deep', 'collections', 'debug', 'snapshot']
      await build({
        absWorkingDir: dirname(packages),
        entryPoints: modules.map((name) => join(src, name + '.js')),
        bundle: false,
        format: 'esm',
        target: 'es2022',
        outdir: dir,
      })
      if (core) {
        const lazyRuntime = (await readFile(join(dir, 'lazy.js'), 'utf8'))
          .replace(
            /import \{ signal \} from "@bingox\/reactivity";\nimport \{ component \} from "@bingox\/runtime-dom";/,
            "import { signal, component } from './index.js';",
          )
          .replace(/['"]@bingox\/(reactivity|runtime-dom)['"]/g, "'./$1/index.js'")
        await writeFile(join(dir, 'lazy-runtime.js'), lazyRuntime)
        await writeFile(
          join(dir, 'lazy.js'),
          "export { cancellableLazy } from './cancellable-lazy.js'\nexport { lazy } from './lazy-runtime.js'\n",
        )
      }
    }
    await cp(join(packages, '../LICENSE'), join(dir, 'LICENSE'))
    await manifest(dir, {
      name: core ? 'bingox' : '@bingox/' + pkg,
      license: workspace.license,
      version,
      type: 'module',
      private: true,
      main: './index.js',
      types: core ? './core/index.d.ts' : './index.d.ts',
      sideEffects: core ? ['./form.css', './dense.css'] : false,
      ...(core || store
        ? {
            exports: {
              ...(core ? { './form.css': './form.css', './dense.css': './dense.css' } : {}),
              '.': { types: core ? './core/index.d.ts' : './index.d.ts', import: './index.js' },
              ...Object.fromEntries(
                (core ? entries : ['debug']).map((name) => [
                  './' + name,
                  {
                    types: (core ? './core/' : './') + name + '.d.ts',
                    import: './' + name + '.js',
                  },
                ]),
              ),
            },
          }
        : {}),
      ...(usesCore ? { peerDependencies: { bingox: version } } : {}),
      ...(plugin ? { dependencies: babel, peerDependencies: { vite: '^7.0.0' } } : {}),
    })
    for (const module of core ? ['core', 'reactivity', 'scheduler', 'runtime-dom'] : [pkg]) {
      const out = core ? join(dir, module) : dir
      await mkdir(out, { recursive: true })
      const from = join(packages, module, 'dist')
      for (const file of await readdir(from)) {
        if (!file.endsWith('.d.ts')) continue
        let content = (await readFile(join(from, file), 'utf8')).replace(
          /\/\/# sourceMappingURL=.*/g,
          '',
        )
        // Only core embeds its internal packages. Router and store resolve the same core peer as JS.
        if (core) content = content.replace(/['"]@bingox\/([\w-]+)['"]/g, "'../$1/index.js'")
        await writeFile(join(out, file), content)
      }
      if (core && module === 'core') {
        await cp(join(out, 'lazy.d.ts'), join(out, 'lazy-runtime.d.ts'))
        const entry = (await readFile(join(out, 'lazy-entry.d.ts'), 'utf8')).replace(
          /['"]\.\/lazy\.js['"]/g,
          "'./lazy-runtime.js'",
        )
        await writeFile(join(out, 'lazy.d.ts'), entry)
      }
    }
  }
})
