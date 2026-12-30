import assert from 'node:assert/strict'
import { cpSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'

// Compile both halves from the same UI sources. The distributed client-only UI bundle
// has already lowered JSX to DOM instructions and cannot be used as a server entry.
async function bundle(root, server) {
  const plugin = await import(pathToFileURL(join(root, 'vendor/vite-plugin/index.js')))
  const transform = plugin.default({ server, hydrate: !server }).transform
  await build({
    absWorkingDir: root,
    entryPoints: [server ? 'fixture/server.jsx' : 'fixture/client.jsx'],
    outfile: server ? 'server.mjs' : 'client.js',
    bundle: true,
    platform: server ? 'node' : 'browser',
    format: server ? 'esm' : 'iife',
    plugins: [
      {
        name: 'ui-render-target',
        setup(build) {
          // Direct icon imports use the same HTML adapter as the legacy
          // string API. The packaged SVG modules target the browser only.
          build.onResolve(
            { filter: /^@bingox\/ui\/icons\/[a-zA-Z0-9]+$/ },
            ({ path, resolveDir }) =>
              resolveDir === join(root, 'src/ui')
                ? { path: path.split('/').pop(), namespace: 'fixture-icon' }
                : undefined,
          )
          build.onLoad({ filter: /.*/, namespace: 'fixture-icon' }, ({ path }) => ({
            contents: `import { Icon } from './icon.jsx'
              export default (props) => Icon({ name: ${JSON.stringify(path)}, get label() { return props.label } })`,
            resolveDir: join(root, 'fixture'),
          }))
          build.onResolve({ filter: /^\.\/icon$/ }, ({ resolveDir }) =>
            resolveDir === join(root, 'src/ui')
              ? { path: join(root, 'fixture/icon.jsx') }
              : undefined,
          )
          build.onLoad({ filter: /\.[jt]sx$/ }, ({ path }) => {
            const source = readFileSync(path, 'utf8')
            const result = transform.call(
              {
                error(error) {
                  throw new Error(error.message)
                },
              },
              source,
              path,
              { ssr: server },
            )
            assert.ok(result, path)
            return { contents: result.code, loader: 'tsx' }
          })
        },
      },
    ],
  })
}

async function checkPanel(page) {
  const panel = page.locator('#panel')
  assert.equal(await panel.textContent(), 'dark:0')
  await panel.click()
  await panel.focus()
  const original = await panel.elementHandle()
  for (const id of ['left', 'right', 'missing', 'left']) {
    await page.evaluate((id) => window.place(id), id)
    const target = id === 'missing' ? 'main' : '#' + id
    await page.locator(target + ' #panel').waitFor()
    assert.deepEqual(
      await original.evaluate((el) => [
        document.activeElement === el,
        el === document.querySelector('#panel'),
        el.textContent,
        getComputedStyle(el).getPropertyValue('--bx-radius').trim(),
        el.closest('[lang]').lang,
      ]),
      [true, true, 'dark:1', '13px', 'en'],
    )
  }
  await page.evaluate(() => {
    const old = document.querySelector('#left')
    const next = old.cloneNode(false)
    old.removeAttribute('id')
    old.after(next)
    window.place('left')
  })
  await page.locator('#left #panel').waitFor()
  assert.equal(await original.evaluate((el) => el === document.activeElement), true)
  await panel.click()
  assert.equal(await original.textContent(), 'dark:2')
  await panel.focus()
  await original.dispose()
  await page.evaluate(() => window.show(false))
  await panel.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => document.activeElement.id), 'opener')
  await page.locator('#opener').click()
  await page.locator('#left #panel').waitFor()
  assert.equal(await panel.innerText(), 'dark:0')
  await page.evaluate(() => window.place('right'))
  await page.locator('#right #panel').waitFor()
}

export async function checkServer(directory) {
  // esbuild resolves module directories through symlinks (notably macOS /var).
  const root = realpathSync(directory)
  // The immutable 0.1.0 fixture predates the UI text handoff. Continue testing
  // its original hydration flow without changing the historical package.
  const earlyEdit = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version !== '0.1.0'
  cpSync('tests/fixtures/ui-server', join(root, 'fixture'), { recursive: true })
  cpSync('examples/server/src/Portal.tsx', join(root, 'fixture/Portal.tsx'))
  await bundle(root, true)
  await bundle(root, false)
  assert.equal(typeof document, 'undefined')
  const { render } = await import(pathToFileURL(join(root, 'server.mjs')))
  const html = render()
  assert.equal(render(), html)
  assert.match(html, /class="bx-input"/)
  assert.match(html, /class="bx-select"/)
  assert.match(html, /lang="en"/)
  assert.match(html, /data-icon="down"/)
  assert.doesNotMatch(html, /<svg|<script/i)
  for (const engine of [chromium, firefox, webkit]) {
    console.log('UI Node SSR and hydration in', engine.name())
    const browser = await launchPinned(engine)
    try {
      const page = await browser.newPage()
      const errors = []
      page.on('pageerror', (error) => errors.push(error.stack || error.message))
      page.setDefaultTimeout(10000)
      await page.setContent(
        '<html lang="zh"><body><main>' +
          html +
          '</main><aside id="left"></aside><aside id="right"></aside></body></html>',
      )
      await page.addStyleTag({ path: join(root, 'src/ui/style.css') })
      await page.evaluate(() => {
        window.claimed = Array.from(document.querySelectorAll('main *'))
      })
      const input = page.getByRole('textbox', { name: 'Name' })
      if (earlyEdit) await input.fill('Early')
      await page.addScriptTag({ path: join(root, 'client.js') })
      assert.deepEqual(errors, [])
      assert.equal(
        await page.evaluate(() =>
          window.claimed.every((el, i) => document.querySelectorAll('main *')[i] === el),
        ),
        true,
      )
      assert.equal(await page.locator('[data-icon="down"]').textContent(), '▾')
      const details = page.getByRole('button', { name: 'Details' })
      if (earlyEdit) {
        assert.equal(await input.inputValue(), 'Early')
        assert.equal(
          await page.locator('form').evaluate((form) => new FormData(form).get('name')),
          'Early',
        )
      }
      const picker = page.getByRole('combobox', { name: 'Tone' })
      assert.equal(await picker.textContent(), 'Blue')
      await input.fill('Kit')
      await picker.click()
      await page.getByRole('option', { name: 'Amber' }).click()
      await page.getByRole('listbox').waitFor({ state: 'hidden' })
      assert.equal(await picker.textContent(), 'Amber')
      await details.click()
      const dialog = page.getByRole('dialog')
      await dialog.waitFor()
      assert.equal(await dialog.locator('output').textContent(), 'Kit a')
      await dialog.getByRole('button', { name: 'Close' }).click()
      await dialog.waitFor({ state: 'hidden' })
      assert.equal(await details.evaluate((el) => el === document.activeElement), true)
      assert.deepEqual(
        await page.evaluate(() => Object.fromEntries(new FormData(document.querySelector('form')))),
        { name: 'Kit', tone: 'a' },
      )
      const expected = [
        'mounted',
        ...(earlyEdit ? ['name:Early'] : []),
        'name:Kit',
        'tone:a',
        'open',
        'close',
      ]
      assert.deepEqual(await page.evaluate(() => window.events), expected)
      await page.locator('#help').click()
      await page.locator('#hint:popover-open').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('#hint').waitFor({ state: 'hidden' })
      await checkPanel(page)
      assert.equal(await input.inputValue(), 'Kit')
      assert.equal(
        await page.evaluate(
          () =>
            window.claimed.find((el) => el.tagName === 'INPUT') === document.querySelector('input'),
        ),
        true,
      )
      await page.evaluate(() => window.dispose())
      assert.equal(await page.locator('main *, aside *').count(), 0)
      assert.deepEqual(await page.evaluate(() => window.events), [
        ...expected,
        'disposed',
        'mounted',
        'disposed',
      ])
      assert.deepEqual(errors, [])
      console.log(engine.name(), 'UI SSR and hydration passed')
    } finally {
      await browser.close()
    }
  }
}
