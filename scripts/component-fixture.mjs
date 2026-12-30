import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compile } from '@bingox/compiler'
import { build } from 'esbuild'

// Point at an installed starter to exercise its packaged compiler and runtime together.
const root = process.env.BINGOX_FORWARDING_ROOT
const resolveDir = resolve(root || '.')
const plugin =
  root &&
  (
    await import(
      pathToFileURL(
        createRequire(resolve(resolveDir, 'package.json')).resolve('@bingox/vite-plugin'),
      )
    )
  ).default
export function componentFixture(file, source) {
  return async function bundle(options, entry) {
    const result = plugin
      ? plugin(options).transform.call(
          {
            error(error) {
              throw new Error(error.message)
            },
          },
          source,
          file,
          { ssr: !!options.server },
        )
      : compile(source, { filename: file, ...options })
    const { outputFiles } = await build({
      stdin: { contents: result.code + '\n' + entry, resolveDir },
      bundle: true,
      write: false,
      format: 'iife',
      target: 'es2022',
    })
    return outputFiles[0].text
  }
}
