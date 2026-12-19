import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { compile } from '@bingox/compiler'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'

// Hold requests open until the test chooses a completion order. The simulated
// transport deliberately ignores abort so the action must reject stale writes.
const jsx = `
  import { action } from 'bingox/async'
  import { sumBy } from 'bingox/compute'
  import { Remember, remember } from 'bingox/memory'

  function Editor() {
    let lines = remember([{ cents: 200, units: 2 }, { cents: 125, units: 1 }])
    let note = remember('')
    let limit = 10
    const total = sumBy(lines, line => line.cents * line.units)
    const save = action(async function () {
      const snapshot = { note, total }
      await new Promise((resolve, reject) => {
        window.requests.push({ snapshot, signal: this.signal, resolve, reject })
      })
      if (this.isCurrent()) window.commits.push(snapshot)
      return snapshot.note
    }, { mode: 'parallel' })

    return <form onSubmit={event => {
      event.preventDefault()
      void save()
    }}>
      <input aria-label="Quantity" bind:number={lines[0].units} min="1" max={limit} step="1" />
      <input aria-label="Price" bind:money={lines[0].cents} max={limit * 100} currency="USD" />
      <button type="button" onClick={() => limit = limit === 10 ? 2 : 10}>Change limits</button>
      <input aria-label="Note" bind:value={note} debounce={60000} />
      <strong>{total}</strong>
      <p>{note}</p>
      <button action={save} pending="Saving">Save</button>
      <output>{save.error ? 'Failed' : save.data}</output>
      {save.error && <button type="button" onClick={() => save.retry()}>Retry</button>}
    </form>
  }

  function Orders() {
    let account = 'A'
    let record = 'one'
    return <section>
      <button onClick={() => account = account === 'A' ? 'B' : 'A'}>Account</button>
      <button onClick={() => record = record === 'one' ? 'two' : 'one'}>Record</button>
      <Remember id={record} account={account} version={1}><Editor /></Remember>
    </section>
  }
`

async function bundle(options, entry, source = jsx) {
  const { outputFiles } = await build({
    stdin: { contents: compile(source, options).code + '\n' + entry, resolveDir: process.cwd() },
    bundle: true,
    format: 'iife',
    target: 'es2022',
    write: false,
  })
  return outputFiles[0].text
}

const server = await bundle(
  { server: true },
  `import {renderToString} from 'bingox/server'
   document.querySelector('main').innerHTML = renderToString(Orders)`,
)
const hydrate = await bundle(
  { hydrate: true },
  `import {hydrate} from 'bingox/hydrate'
   window.dispose = hydrate(Orders, 'main')`,
)
const mount = await bundle(
  {},
  `import {mount} from 'bingox'
   window.dispose = mount(Orders, 'main')`,
)

async function check(page, hydrating) {
  await page.setContent('<!doctype html><main></main>')
  await page.evaluate(() => {
    window.requests = []
    window.commits = []
  })
  await page.addScriptTag({ content: hydrating ? server : mount })
  const quantity = page.getByLabel('Quantity')
  const price = page.getByLabel('Price')
  const note = page.getByLabel('Note')
  const total = page.locator('strong')
  const receipt = page.locator('output')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const submit = () => page.locator('form').evaluate((form) => form.requestSubmit())
  const first = await quantity.elementHandle()
  await quantity.fill('3')
  if (hydrating) await page.addScriptTag({ content: hydrate })
  assert.ok(await first.evaluate((node) => node.isConnected))
  assert.equal(await total.textContent(), '725')
  // A stricter limit must block the committed quantity even without a new input.
  const changeLimits = () => button('Change limits').evaluate((node) => node.click())
  await changeLimits()
  assert.equal(await quantity.evaluate((node) => node.checkValidity()), false)
  await submit()
  assert.equal(await page.evaluate(() => window.requests.length), 0)
  await quantity.fill('2')
  await price.fill('3.25')
  assert.equal(await price.evaluate((node) => node.checkValidity()), false)
  await submit()
  assert.equal(await page.evaluate(() => window.requests.length), 0)
  // Relaxing the limits must accept both drafts, including the price in cents.
  await quantity.fill('3')
  await changeLimits()
  assert.equal(await page.locator('form').evaluate((form) => form.checkValidity()), true)
  await note.fill('First draft')
  assert.equal(await total.textContent(), '1100')
  assert.equal(await page.locator('p').textContent(), '')
  // A native submit without blur must flush the draft before the handler runs.
  await submit()
  const draft = { note: 'First draft', total: 1100 }
  assert.deepEqual(await page.evaluate(() => window.requests[0].snapshot), draft)
  assert.equal(await button('Saving').getAttribute('aria-busy'), 'true')

  await button('Account').click()
  assert.equal(await first.evaluate((node) => node.isConnected), false)
  assert.equal(await page.evaluate(() => window.requests[0].signal.aborted), true)
  assert.equal(await note.inputValue(), '')
  assert.equal(await total.textContent(), '525')
  await quantity.fill('4')
  await note.fill('Second account')
  await note.blur()
  assert.equal(await page.locator('p').textContent(), 'Second account')
  await button('Save').evaluate((button) => {
    button.click()
    button.click()
  })
  assert.equal(await page.evaluate(() => window.requests.length), 2)
  await page.evaluate(() => window.requests[1].reject(new Error('Try again')))
  assert.equal(await receipt.textContent(), 'Failed')
  await button('Retry').click()
  await page.evaluate(() => window.requests[2].resolve())
  await page.evaluate(() => window.requests[0].resolve())
  const saved = [{ note: 'Second account', total: 925 }]
  assert.deepEqual(await page.evaluate(() => window.commits), saved)
  assert.equal(await receipt.textContent(), 'Second account')

  await button('Account').click()
  assert.equal(await note.inputValue(), draft.note)
  assert.equal(await total.textContent(), String(draft.total))
  assert.equal(await receipt.textContent(), '')
  // Change records without blurring the edit. Pending writes belong to the old form.
  await note.fill('Uncommitted')
  await button('Record').evaluate((button) => button.click())
  assert.equal(await note.inputValue(), '')
  assert.equal(await total.textContent(), '525')
  await button('Record').click()
  assert.equal(await note.inputValue(), draft.note)
  assert.equal(await total.textContent(), String(draft.total))

  await button('Save').click()
  await page.evaluate(() => window.dispose())
  assert.equal(await page.evaluate(() => window.requests[3].signal.aborted), true)
  await page.evaluate(() => window.requests[3].resolve())
  assert.deepEqual(await page.evaluate(() => window.commits), saved)
  assert.equal(await page.locator('main').textContent(), '')
}

const search = await bundle(
  {},
  '',
  `
  import {mount} from 'bingox'
  import {queryParam} from 'bingox/forms'
  import {createRouter} from '@bingox/router'
  function Search() {
    const mode = location.hash ? 'hash' : 'history'
    const router = createRouter({'/orders': () => null}, {
      mode,
      beforeEach(to) {
        if (to.query.get('q') === 'blocked') return Promise.resolve(false)
        if (to.query.get('q') === 'draft') return new Promise(resolve=>window.deny=()=>resolve(false))
        return true
      }
    })
    window.router=router
    let value = queryParam('q','',{mode,push:true})
    return <section>
      <input aria-label="Search" bind:value={value} debounce={60000}/>
      <output>{router.url}</output>
    </section>
  }
  window.dispose = mount(Search,'main')
`,
)

async function checkQuery(page, mode) {
  const prefix = mode === 'hash' ? '/#' : ''
  await page.goto('http://127.0.0.1' + prefix + '/orders?q=old')
  await page.addScriptTag({ content: search })
  const input = page.getByLabel('Search')
  const wait = (value) =>
    page.waitForFunction(
      (text) =>
        document.querySelector('input').value === text &&
        document.querySelector('output').textContent === '/orders?q=' + text,
      value,
    )
  await wait('old')
  await input.fill('next')
  await input.blur()
  await wait('next')
  await input.fill('discard')
  await page.evaluate(() => history.back())
  await wait('old')
  await page.evaluate(() => history.forward())
  await wait('next')
  const length = await page.evaluate(() => history.length)
  await input.fill('draft')
  await input.blur()
  await page.waitForFunction(() => window.router.pending)
  assert.ok(page.url().endsWith('/orders?q=next'))
  await page.evaluate(() => {
    window.original = window.router.ready
    history.back()
  })
  await wait('old')
  assert.equal(await page.evaluate(() => window.original), false)
  await page.evaluate(() => {
    window.deny()
    history.forward()
  })
  await wait('next')
  assert.ok(page.url().endsWith('/orders?q=next'))
  await input.fill('blocked')
  await input.blur()
  await wait('next')
  assert.ok(page.url().endsWith('/orders?q=next'))
  assert.equal(await page.evaluate(() => history.length), length)
  await page.evaluate(() => history.back())
  await wait('old')
  await page.evaluate(() => window.dispose())
}

const guardedEntry = await bundle(
  {},
  `
  import {createRoot} from 'bingox'
  import {queryParam} from 'bingox/forms'
  import {createRouter} from '@bingox/router'
  window.launch=(mode='hash',push=false,base='/')=>createRoot(dispose=>{
    const decisions=[], signals=[]
    const router=createRouter({'/':()=>null,'/list':()=>null,'/next':()=>null},{
      mode,base,beforeEach(to,from,signal){
        if(!to.query.has('q')) return true
        signals.push(signal)
        return new Promise(r=>decisions.push(r))
      }
    })
    const field=queryParam.cell('q','',{mode,push})
    return {router,field,decisions,signals,dispose}
  })
`,
  '',
)

async function checkGuardedEntries(page) {
  await page.goto('http://127.0.0.1/#/list')
  await page.addScriptTag({ content: guardedEntry })
  const result = await page.evaluate(async () => {
    const tick = () => new Promise((done) => addEventListener('hashchange', done, { once: true }))
    const out = []
    {
      const { router, field, decisions, dispose } = window.launch()
      const changed = tick()
      router.navigate('/next')
      field.value = 'first'
      const original = router.ready
      await changed
      out.push(field.value)
      field.value = ''
      decisions[0](true)
      out.push(await original, router.url, field.value)
      dispose()
    }
    history.replaceState(null, '', '/#/list')
    {
      const { router, field, decisions, dispose } = window.launch()
      const changed = tick()
      location.hash = '/next'
      field.value = 'stale'
      out.push(location.hash)
      await changed
      decisions[0]?.(false)
      await router.ready
      out.push(location.hash, router.url)
      dispose()
    }
    history.replaceState({ host: 1 }, '', '/shop#top')
    {
      const { router, field, decisions, dispose } = window.launch('history', false, '/shop')
      field.value = 'rejected'
      decisions[0](false)
      out.push(
        await router.ready,
        field.value,
        location.pathname,
        location.hash,
        history.state.host,
      )
      dispose()
    }
    return out
  })
  assert.deepEqual(result, [
    'first',
    false,
    '/next',
    '',
    '#/next',
    '#/next',
    '/next',
    false,
    '',
    '/shop',
    '#top',
    1,
  ])
  // Identical URLs can still be different host entries. Back must cancel
  // the pending decision before it can truncate the forward stack.
  for (const mode of ['hash', 'history'])
    for (const action of ['replace-query', 'push-query', 'navigate']) {
      const back = await page.evaluate(
        async ({ mode, action }) => {
          const url = mode === 'hash' ? '/#/list' : '/list'
          history.replaceState({ id: 1 }, '', url)
          history.pushState({ id: 2 }, '', url)
          const { router, field, decisions, signals, dispose } = window.launch(
            mode,
            action === 'push-query',
          )
          if (action === 'navigate') router.navigate('/next?q=pending')
          else field.value = 'pending'
          const outstanding = router.ready
          const popped = new Promise((done) => addEventListener('popstate', done, { once: true }))
          history.back()
          await popped
          const cancelled = signals[0].aborted && !router.pending
          decisions[0](true)
          const state = [cancelled, await outstanding, router.url, field.value, history.state?.id]
          dispose()
          return state
        },
        { mode, action },
      )
      assert.deepEqual(back, [true, false, '/list', '', 1], mode + ' ' + action)
      await page.evaluate(() => history.forward())
      await page.waitForFunction(() => history.state?.id === 2)
    }
}

for (const engine of [chromium, firefox, webkit]) {
  const browser = await launchPinned(engine)
  try {
    for (const hydrating of [false, true]) {
      const page = await browser.newPage()
      const errors = []
      page.setDefaultTimeout(7500)
      page.on('pageerror', (error) => errors.push(error.message))
      await check(page, hydrating)
      assert.deepEqual(errors, [])
      await page.close()
      console.log(
        engine.name(),
        hydrating ? 'hydrate' : 'mount',
        'order edits, recovery, totals and save ownership OK',
      )
    }
    const page = await browser.newPage()
    const errors = []
    page.setDefaultTimeout(6000)
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route('**/*', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html><main></main>' }),
    )
    for (const mode of ['history', 'hash']) await checkQuery(page, mode)
    await checkGuardedEntries(page)
    assert.deepEqual(errors, [])
    await page.close()
    console.log(
      engine.name(),
      'history, hash, delayed edits, duplicate entries and guard rejection OK',
    )
  } finally {
    await browser.close()
  }
}
