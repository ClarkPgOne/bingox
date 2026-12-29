import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { createServer } from 'vite'
import { launchPinned } from './pinned-browsers.mjs'

// Use a separate ESM package, just as an installed component library would.
// A resolver-only test misses the copy that the dependency optimizer can embed.
async function check(browser, temp, linked) {
  const root = join(temp, linked ? 'linked' : 'installed')
  execFileSync(process.execPath, ['packages/create-bingox/index.mjs', root])
  const vendor = join(root, 'vendor')
  if (linked) {
    // Development instrumentation must not depend on import.meta in script bundles.
    const result = await build({
      entryPoints: [join(vendor, 'core/components.js')],
      bundle: true,
      format: 'iife',
      logLevel: 'silent',
      write: false,
    })
    assert.deepEqual(result.warnings, [])
  }
  const modules = join(root, 'node_modules')
  const ui = join(modules, '@bingox/ui')
  mkdirSync(ui, { recursive: true })
  symlinkSync(resolve('packages/compiler/node_modules/@babel'), join(modules, '@babel'), 'junction')
  for (const pkg of ['core', 'store', 'router']) {
    const target = join(modules, pkg === 'core' ? 'bingox' : '@bingox/' + pkg)
    if (linked) symlinkSync(join(vendor, pkg), target, 'junction')
    else cpSync(join(vendor, pkg), target, { recursive: true })
  }
  writeFileSync(
    join(ui, 'package.json'),
    JSON.stringify({
      name: '@bingox/ui',
      type: 'module',
      main: './index.js',
      peerDependencies: { bingox: '*' },
    }),
  )
  writeFileSync(
    join(ui, 'index.js'),
    `
    import { signal } from 'bingox'
    import { provide } from 'bingox/components'
    export function ConfigProvider(props) {
      provide('locale',signal('en'))
      return props.children
    }
  `,
  )
  writeFileSync(
    join(root, 'src/main.tsx'),
    `
    import { mount, signal } from 'bingox'
    import { inject, provide } from 'bingox/components'
    import { snapshot } from '@bingox/store'
    import { ConfigProvider } from '@bingox/ui'
    function Editor(){
      'use bingox'
      const form = { lines: [{ qty: 2 }] }
      const locale = inject('locale')
      const saved = snapshot(form)
      form.lines[0].qty++
      return <output>{locale.value}/{saved.lines[0].qty}/{form.lines[0].qty}</output>
    }
    function App(){return <ConfigProvider><Editor/></ConfigProvider>}
    window.provide = provide
    mount(App, '#app')
  `,
  )
  if (linked) cpSync(join(vendor, 'core'), join(root, 'other'), { recursive: true })
  const plugin = await import(pathToFileURL(join(vendor, 'vite-plugin/index.js')))
  const service = await createServer({
    root,
    configFile: false,
    plugins: [plugin.default()],
    server: { host: '127.0.0.1', port: 0 },
  })
  try {
    await service.listen()
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(service.resolvedUrls.local[0])
    await page.locator('output').waitFor({ timeout: 10000 })
    assert.equal(await page.locator('output').textContent(), 'en/2/3')
    assert.deepEqual(errors, [])
    if (linked) {
      const [single, duplicate] = await page.evaluate(async () => {
        const check = (fn) => {
          try {
            fn('key', 0)
          } catch (error) {
            return error.message
          }
        }
        const first = check(window.provide)
        const second = await import('/other/components.js')
        return [first, check(second.provide)]
      })
      assert.match(single, /needs a root or component/)
      assert.doesNotMatch(single, /BINGO_DUPLICATE_RUNTIME/)
      assert.match(duplicate, /BINGO_DUPLICATE_RUNTIME/)
    }
    await page.close()
    console.log(
      linked ? 'linked' : 'installed',
      'Vite provider, injection and automatic form snapshot passed',
    )
  } finally {
    await service.close()
  }
}

mkdirSync('dist', { recursive: true })
const temp = mkdtempSync(resolve('dist/runtime-'))
try {
  const browser = await launchPinned(chromium)
  try {
    await check(browser, temp, true)
    await check(browser, temp, false)
  } finally {
    await browser.close()
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}
