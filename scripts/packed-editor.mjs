import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, firefox, webkit } from 'playwright'
import { checkRepeatableOrder } from './repeatable-order-smoke.mjs'
import { launchPinned } from './pinned-browsers.mjs'

// Build inside the installed starter. The compiler, store and runtime must
// resolve through its package graph, even for the server renderer.
async function build(target) {
  const write = (name, code) => writeFileSync(join(target, name), code)
  const run = (...args) => execFileSync('npm', args, { cwd: target, stdio: 'inherit' })
  const script = (dir) => {
    const files = readdirSync(join(target, dir)).filter((file) => /\.m?js$/.test(file))
    assert.equal(files.length, 1)
    return join(target, dir, files[0])
  }
  copyFileSync('examples/order-editor/RepeatableOrder.tsx', join(target, 'src/RepeatableOrder.tsx'))
  copyFileSync('examples/order-editor/GuardedOrder.tsx', join(target, 'src/GuardedOrder.tsx'))
  copyFileSync('examples/order-editor/Orders.tsx', join(target, 'src/Orders.tsx'))
  write(
    'src/Drafts.tsx',
    `
    import { Remember, remember, useDraft } from 'bingox/memory'
    import { createForm } from 'bingox/forms'
    function Editor(){
      let note = remember('base', {key:'note'})
      let status = 'ready'
      const form = createForm(() => ({note}), saved => { note = saved.note },{note:'base'})
      const draft = useDraft(form)
      const pending:{ accept?:()=>boolean }={}
      return <form ref={form.ref}>
        <input name="note" bind:value={note}/>
        <button type="button" onClick={()=>{pending.accept=draft.beginSave()}}>Capture</button>
        <button type="button" onClick={()=>{status=pending.accept?.()?'saved':'stale'}}>Acknowledge</button>
        <button type="button" onClick={()=>draft.discard()}>Discard</button>
        <button type="reset">Reset</button>
        <output>{status}</output>
      </form>
    }
    export default function Drafts(){
      const storage = typeof location !== 'undefined' && location.search === '?session' ? 'session' : 'local'
      return <Remember account="North" id="shared" storage={storage}><Editor/></Remember>
    }
  `,
  )
  write(
    'vite.config.ts',
    `
    import {defineConfig} from 'vite'
    import bingox from '@bingox/vite-plugin'
    export default defineConfig(({mode})=>({
      plugins: [bingox({server:true, hydrate:mode==='hydrate'})]
    }))
  `,
  )
  write(
    'src/server.ts',
    `
    import RepeatableOrder from './RepeatableOrder'
    import Drafts from './Drafts'
    import Orders from './Orders'
    import GuardedOrder from './GuardedOrder'
    import {renderToString} from 'bingox/server'
    export const repeatableMarkup = renderToString(RepeatableOrder)
    export const draftMarkup = renderToString(Drafts)
    export const guardedMarkup = renderToString(GuardedOrder)
    export const markup = renderToString(Orders)
  `,
  )
  write(
    'src/main.tsx',
    `
    import RepeatableOrder from './RepeatableOrder'
    import Drafts from './Drafts'
    import Orders from './Orders'
    import GuardedOrder from './GuardedOrder'
    import {mount} from 'bingox'
    import {hydrate} from 'bingox/hydrate'
    import {activateWhenVisible} from 'bingox/island'
    const host = document.querySelector('#app')!
    if (import.meta.env.MODE==='hydrate' && 'delayEditor' in window) {
      const gate = window.delayEditor
      const island = activateWhenVisible(host, async () => {
        await gate
        return {default: (node: Element) => hydrate(Orders, node)}
      }, {replay:true})
      Object.assign(window,{activate: island.activate, dispose: island.dispose})
    } else {
      const attach = import.meta.env.MODE==='hydrate' ? hydrate : mount
      const View=location.pathname==='/lines'?RepeatableOrder:location.pathname==='/drafts'?Drafts:location.pathname.startsWith('/edit/')?GuardedOrder:Orders
      Object.assign(window, { dispose: attach(View, '#app') })
    }
  `,
  )
  run('run', 'build')
  run('run', 'build', '--', '--mode', 'hydrate', '--outDir', 'client')
  run('run', 'build', '--', '--ssr', 'src/server.ts', '--outDir', 'server')
  const { markup, draftMarkup, guardedMarkup, repeatableMarkup } = await import(
    pathToFileURL(script('server'))
  )
  assert.match(markup, /Print quantity/)
  assert.match(markup, /\$30\.00/)
  assert.match(repeatableMarkup, /Product code/)
  return {
    repeatableMarkup,
    markup,
    draftMarkup,
    guardedMarkup,
    mount: script('dist/assets'),
    hydrate: script('client/assets'),
  }
}

async function check(page, app, mode) {
  const hydrating = mode === 'hydrate'
  const html = '<!doctype html><div id="app">' + (hydrating ? app.markup : '') + '</div>'
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: html }))
  await page.goto('http://127.0.0.1/orders')
  // The server may finish after an aborted save. Keep each request controllable.
  await page.evaluate(() => {
    window.requests = []
    window.fetch = (url, init) =>
      new Promise((resolve) => {
        window.requests.push({
          url,
          method: init.method,
          order: JSON.parse(init.body),
          signal: init.signal,
          finish: (status) => resolve(new Response(null, { status })),
        })
      })
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const quantity = page.getByLabel('Print quantity')
  const price = page.getByLabel('Price per print')
  const note = page.getByLabel('Delivery note')
  const total = page.locator('output')
  const status = page.locator('span[role="status"]')
  const submit = () => page.locator('form').evaluate((form) => form.requestSubmit())
  if (!hydrating) await page.addScriptTag({ path: app.mount, type: 'module' })
  await quantity.fill('3')
  const original = await quantity.elementHandle()
  if (hydrating) await page.addScriptTag({ path: app.hydrate, type: 'module' })
  await page.waitForFunction(() => typeof window.dispose === 'function')
  assert.ok(await original.evaluate((node) => document.activeElement === node && node.isConnected))
  assert.equal(await total.textContent(), '$42.50')
  await price.fill('14.50')
  await page.getByLabel('Frame quantity').fill('3')
  assert.equal(await total.textContent(), '$58.50')
  await quantity.fill('0')
  assert.ok(await quantity.evaluate((node) => !node.validity.valid))
  assert.equal(await total.textContent(), '$58.50')
  await quantity.fill('3')
  await note.fill('Leave at desk')
  await submit()
  assert.ok(await button('Saving').isDisabled())
  assert.deepEqual(
    await page.evaluate(() => {
      const { url, method, order } = window.requests[0]
      return { url, method, order }
    }),
    {
      url: '/api/orders',
      method: 'POST',
      order: {
        account: 'North',
        order: 'A',
        note: 'Leave at desk',
        lines: [
          { name: 'Prints', units: 3, cents: 1450 },
          { name: 'Frames', units: 3, cents: 500 },
        ],
      },
    },
  )

  await button('Switch account').click()
  assert.equal(await original.evaluate((node) => node.isConnected), false)
  assert.ok(await page.evaluate(() => window.requests[0].signal.aborted))
  assert.equal(await total.textContent(), '$30.00')
  assert.equal(await note.inputValue(), '')
  await note.fill('South only')
  await submit()
  await page.evaluate(() => window.requests[1].finish(503))
  assert.equal(await status.textContent(), 'Could not save')
  await quantity.fill('0')
  await button('Retry').click()
  assert.equal(await page.evaluate(() => window.requests.length), 2)
  await quantity.fill('2')
  await button('Retry').click()
  await page.evaluate(() => {
    window.requests[2].finish(200)
    window.requests[0].finish(200)
  })
  assert.equal(await status.textContent(), 'Saved $30.00')
  await button('Switch account').click()
  assert.equal(await note.inputValue(), 'Leave at desk')
  assert.equal(await status.textContent(), '')
  await button('Switch order').click()
  assert.ok(page.url().endsWith('?order=B'))
  assert.equal(await note.inputValue(), '')
  await page.evaluate(() => history.back())
  await page.getByRole('heading', { name: 'North / Order A' }).waitFor()
  assert.equal(await note.inputValue(), 'Leave at desk')
  assert.equal(await total.textContent(), '$58.50')

  // Keep switching between the same records. A stale subscription or scope
  // must not append storage slots, duplicate handlers or leak a previous draft.
  const count = await page.evaluate(() => sessionStorage.length)
  assert.ok(count > 0)
  await button('Switch account').evaluate(async (button) => {
    for (let i = 0; i < 60; i++) {
      button.click()
      await Promise.resolve()
      const expected = i % 2 ? '$58.50' : '$30.00'
      if (document.querySelector('output')?.textContent !== expected)
        throw Error('Stale draft at switch ' + i)
    }
  })
  assert.equal(await page.evaluate(() => sessionStorage.length), count)

  // Submit the old form in the same turn as the switch, before disposal.
  for (const name of ['Switch account', 'Switch order']) {
    const requests = await button(name).evaluate((control) => {
      const form = document.querySelector('form')
      control.click()
      form.requestSubmit()
      return window.requests.length
    })
    assert.equal(requests, 3, name + ' must not submit the previous draft')
    await button(name).click()
    assert.equal(await note.inputValue(), 'Leave at desk')
  }
  await submit()
  assert.equal(await page.evaluate(() => window.requests.length), 4)
  await page.evaluate(() => window.dispose())
  assert.ok(await page.evaluate(() => window.requests[3].signal.aborted))
  assert.equal(await page.locator('#app').innerHTML(), '')
}

async function checkPreedit(page, app) {
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><div id="app">' + app.markup + '</div>',
    }),
  )
  await page.goto('http://127.0.0.1/orders')
  await page.evaluate(() => {
    window.posts = []
    window.fetch = async (_url, init) => {
      window.posts.push(JSON.parse(init.body).note)
      return new Response(null, { status: 204 })
    }
    window.delayEditor = new Promise((resolve) => {
      window.attach = resolve
    })
  })
  await page.addScriptTag({ path: app.hydrate, type: 'module' })
  await page.waitForFunction(() => typeof window.activate === 'function')
  const input = page.getByLabel('Delivery note')
  await input.focus()
  const original = await input.elementHandle()
  await input.evaluate(async (n) => {
    const boot = window.activate()
    n.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    n.value = 'unconfirmed'
    n.dispatchEvent(new InputEvent('input', { isComposing: true, bubbles: true }))
    window.attach()
    await boot
    n.form.requestSubmit()
  })
  assert.ok(await original.evaluate((n) => n.isConnected && document.activeElement === n))
  assert.equal(await input.inputValue(), 'unconfirmed')
  assert.deepEqual(await page.evaluate(() => window.posts), [])
  assert.ok(
    await page.evaluate(() =>
      Object.values(sessionStorage).every((value) => !value.includes('unconfirmed')),
    ),
  )
  await input.evaluate((n) => {
    n.value = 'confirmed'
    n.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    n.form.requestSubmit()
  })
  assert.deepEqual(await page.evaluate(() => window.posts), ['confirmed'])
  await page.evaluate(() => window.dispose())
}

async function checkGuarded(page, app, mode) {
  const html =
    '<!doctype html><div id="app">' + (mode === 'hydrate' ? app.guardedMarkup : '') + '</div>'
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: html }))
  await page.goto('http://127.0.0.1/edit/A')
  await page.evaluate(() => {
    window.requests = []
    window.fetch = (_url, init) =>
      new Promise((resolve) => {
        window.requests.push({
          order: JSON.parse(init.body),
          finish: (status) => resolve(new Response(null, { status })),
        })
      })
  })
  await page.addScriptTag({ path: app[mode] })
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const note = page.getByLabel('Note')
  const units = page.getByLabel('Units')
  const order = async (name, value) => {
    await page.getByRole('heading', { name: 'Order ' + name }).waitFor()
    await page.waitForFunction(() => document.activeElement?.name === 'note')
    assert.equal(new URL(page.url()).pathname, '/edit/' + name)
    assert.equal(await note.inputValue(), value)
  }
  const reply = async (number, status, value) => {
    await page.waitForFunction((count) => window.requests.length === count, number)
    const payload = await page.evaluate((status) => {
      const request = window.requests.at(-1)
      request.finish(status)
      return request.order
    }, status)
    assert.deepEqual(payload, { id: 'A', units: 3, note: value })
  }
  await order('A', '')
  await units.fill('3')
  await note.fill('first')
  await click('Switch record')
  await click('Stay')
  await order('A', 'first')
  assert.equal(await page.locator('output').textContent(), '15')
  assert.equal(await page.evaluate(() => window.requests.length), 0)

  await click('Switch record')
  await click('Save and leave')
  await reply(1, 503, 'first')
  await page.getByText('Save failed').waitFor()
  await order('A', 'first')
  await click('Switch record')
  await click('Save and leave')
  await page.waitForFunction(() => window.requests.length === 2)
  await note.fill('new edit')
  await reply(2, 200, 'first')
  await page.getByText('Edited').waitFor()
  await order('A', 'new edit')

  await click('Switch record')
  await click('Save and leave')
  await reply(3, 200, 'new edit')
  await order('B', '')
  assert.equal(await units.inputValue(), '1')
  await note.fill('discard me')
  await click('Switch record')
  await click('Discard')
  await order('A', 'new edit')
  assert.equal(await units.inputValue(), '3')
  await page.goBack()
  await order('B', '')
  await page.goForward()
  await order('A', 'new edit')
  await page.evaluate(() => window.dispose())
  assert.equal(await page.evaluate(() => sessionStorage.length), 0)
}

// Use separate Documents with real shared storage. A stale receipt can
// arrive before a queued storage event in the editor that issued it.
async function checkDrafts(browser, app, mode) {
  const context = await browser.newContext()
  const html =
    '<!doctype html><div id="app">' + (mode === 'hydrate' ? app.draftMarkup : '') + '</div>'
  const errors = []
  await context.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: html }))
  async function open(query = '') {
    const page = await context.newPage()
    page.setDefaultTimeout(7500)
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto('http://127.0.0.1/drafts' + query)
    await page.addScriptTag({ path: app[mode] })
    return page
  }
  try {
    const first = await open()
    const other = await open()
    const enter = (page, text) => page.locator('input').fill(text)
    const click = (name) => first.getByRole('button', { name, exact: true }).click()
    await enter(first, 'sent')
    await click('Capture')
    await enter(other, 'second tab')
    await click('Acknowledge')
    assert.equal(await first.locator('output').textContent(), 'saved')
    const afterSave = await open()
    assert.equal(await afterSave.locator('input').inputValue(), 'second tab')
    await afterSave.close()
    await enter(first, 'follow-up')
    await enter(other, 'more recent')
    await click('Discard')
    assert.equal(await first.locator('input').inputValue(), 'sent')
    await other.evaluate(() => window.dispose())
    const restored = await open()
    assert.equal(await restored.locator('input').inputValue(), 'more recent')
    await enter(first, 'stale')
    await click('Capture')
    await enter(restored, 'changed during reset')
    await click('Reset')
    const afterReset = await open()
    assert.equal(await afterReset.locator('input').inputValue(), 'changed during reset')
    await click('Acknowledge')
    assert.equal(await first.locator('output').textContent(), 'stale')
    await click('Discard')
    assert.equal(await first.locator('input').inputValue(), 'sent')
    // A quota failure can expose another tab's write during the failed save.
    // Capturing and accepting this tab's in-memory edit must not clear the peer.
    await enter(restored, 'peer before quota')
    await first.evaluate(async () => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = () => {
        throw new DOMException('full', 'QuotaExceededError')
      }
      try {
        const note = document.querySelector('input')
        note.value = 'quota fallback'
        note.dispatchEvent(new Event('input', { bubbles: true }))
        await Promise.resolve()
      } finally {
        Storage.prototype.setItem = write
      }
    })
    await click('Capture')
    await click('Acknowledge')
    assert.equal(await first.locator('output').textContent(), 'saved')
    assert.equal(await first.locator('input').inputValue(), 'quota fallback')
    const afterQuota = await open()
    assert.equal(await afterQuota.locator('input').inputValue(), 'peer before quota')
    await afterQuota.close()
    // Reload the document without calling dispose. Unmount cleanup would
    // otherwise save the draft and hide a lost persistence subscription.
    const session = await open('?session')
    await enter(session, 'throw away')
    await session.getByRole('button', { name: 'Discard', exact: true }).click()
    for (const page of [first, session]) {
      await enter(page, 'fresh after discard')
      await page.reload()
      await page.addScriptTag({ path: app[mode] })
      assert.equal(await page.locator('input').inputValue(), 'fresh after discard')
    }
    assert.deepEqual(errors, [])
  } finally {
    await context.close()
  }
}

export async function checkPackedEditor(target) {
  const app = await build(target)
  for (const engine of [chromium, firefox, webkit]) {
    const browser = await launchPinned(engine)
    try {
      const pending = await browser.newPage()
      pending.setDefaultTimeout(7500)
      const failures = []
      pending.on('pageerror', (error) => failures.push(error.message))
      await checkPreedit(pending, app)
      assert.deepEqual(failures, [])
      await pending.close()
      console.log(engine.name(), 'packed editor deferred hydration preserved composition')
      for (const mode of ['mount', 'hydrate']) {
        await checkRepeatableOrder(browser, app, mode)
        console.log(
          engine.name(),
          mode,
          'packed repeatable orders and asynchronous field validation passed',
        )
        await checkDrafts(browser, app, mode)
        console.log(engine.name(), mode, 'shared drafts and reset receipts passed')
        const guarded = await browser.newPage()
        guarded.setDefaultTimeout(7500)
        guarded.on('pageerror', (error) => failures.push(error.message))
        try {
          await checkGuarded(guarded, app, mode)
        } catch (error) {
          console.error(
            engine.name(),
            mode,
            'guarded editor',
            failures,
            await guarded.locator('body').innerText(),
          )
          throw error
        }
        assert.deepEqual(failures, [])
        await guarded.close()
        console.log(
          engine.name(),
          mode,
          'packed editor stay, retry, concurrent edits, save, discard and traversal passed',
        )
        const page = await browser.newPage()
        page.setDefaultTimeout(7500)
        const errors = []
        page.on('pageerror', (error) => errors.push(error.message))
        await check(page, app, mode)
        assert.deepEqual(errors, [])
        await page.close()
        console.log(
          engine.name(),
          mode,
          'packed editor, focus, history, saves and 60 account switches passed',
        )
      }
    } finally {
      await browser.close()
    }
  }
}
