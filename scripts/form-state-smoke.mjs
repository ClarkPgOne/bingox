import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { compile } from '@bingox/compiler'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'

const limit = '<input name="cap" bind:number={cap} debounce={60000}/>'
const quantity = '<input name="units" bind:number={units} max={cap}/>'
const price = '<input name="cents" bind:money={cents} max={cap}/>'
const source = `
  import { createForm } from 'bingox/forms'
  import { signal } from 'bingox'
  function Editor() {
    let cap = 10
    let units = 9
    let cents = 3
    const form = createForm(
      () => ({ cap, units, cents }),
      saved => {
        cap = saved.cap
        units = saved.units
        cents = saved.cents
      }
    )
    return <form ref={form.ref} onSubmit={e=>{
      e.preventDefault()
      window.saved.push(form.snapshot())
    }}>
      ${limit}
      ${quantity}
      ${price}
      <output>{form.pending ? 'pending' : form.dirty ? 'edited' : 'clean'}</output>
      <button type="submit">Save</button>
      <button type="reset">Reset</button>
    </form>
  }

  // Without a form controller and in reverse DOM order.
  function Sale() {
    let cents = 9
    let cap = 10
    return <form onSubmit={e=>{
      e.preventDefault()
      window.saved.push({ cap, cents })
    }}>
      ${price}
      ${limit}
      <button type="submit">Save</button>
    </form>
  }

  function Draft() {
    let note = 'base'
    return <form id="draft" novalidate onSubmit={e=>{
      e.preventDefault()
      window.saved.push(note)
    }}>
      <input name="note" bind:value={note} debounce={60000}/>
      <input name="missing" required />
      <button type="submit" formnovalidate>Save draft</button>
    </form>
  }

  function Profile(){
    const note=signal('')
    const required=signal(true)
    const show=signal(false)
    const form=createForm(()=>({note:note.value}),saved=>{note.value=saved.note})
    if(typeof window!=='undefined') window.profile={form,note,required,show}
    return <section>
      <form id="profile" ref={form.ref} onSubmit={e=>{
        e.preventDefault()
        window.saved.push(form.snapshot())
      }}>
        <button disabled={!form.valid} type="submit">Save profile</button>
        <input name="note" required={required.value} bind:value={note.value}/>
        {show.value && <label>Confirm<input name="note" required/></label>}
        <output>{form.errors.note ? 'blocked' : 'ok'}</output>
      </form>
      <input id="extra" form="profile" name="note" bind:value={note.value} debounce={60000}/>
    </section>
  }

  function App(){
    let external = 9007199254740992
    return <section>
      <Editor/>
      <Sale/>
      <Draft/>
      <Profile/>
      <input name="external" bind:number={external} />
    </section>
  }
`
async function bundle(options, entry) {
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
document.querySelector('main').innerHTML = renderToString(App)`,
)
const hydrate = await bundle(
  { hydrate: true },
  `import {hydrate} from 'bingox/hydrate'
window.dispose = hydrate(App, 'main')`,
)
const mount = await bundle(
  {},
  `import {mount} from 'bingox'
window.dispose = mount(App, 'main')`,
)

for (const engine of [chromium, firefox, webkit]) {
  const browser = await launchPinned(engine)
  try {
    for (const mode of ['mount', 'hydrate']) {
      const page = await browser.newPage()
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.setContent('<main></main>')
      await page.evaluate(() => {
        window.saved = []
      })
      if (mode === 'hydrate') await page.addScriptTag({ content: server })
      await page.addScriptTag({ content: mode === 'hydrate' ? hydrate : mount })
      const external = page.locator('[name=external]')
      assert.equal(await external.evaluate((node) => node.checkValidity()), false)
      await external.fill('2.5')
      assert.equal(await external.evaluate((node) => node.checkValidity()), true)
      for (const index of [0, 1]) {
        const editor = page.locator('form').nth(index)
        const cap = editor.locator('[name=cap]')
        const target = editor.locator(index ? '[name=cents]' : '[name=units]')
        const output = editor.locator('output')
        for (const event of ['requestSubmit', 'Enter', 'click']) {
          await cap.fill('5')
          if (!index) assert.equal(await output.textContent(), 'pending')
          if (event === 'requestSubmit') await editor.evaluate((form) => form.requestSubmit())
          if (event === 'Enter') await cap.press('Enter')
          if (event === 'click') await editor.locator('button[type=submit]').click()
          assert.equal(await page.evaluate(() => window.saved.length), 0, mode + ' ' + event)
          assert.equal(await target.evaluate((node) => node.checkValidity()), false)
          await cap.fill('10')
          await cap.blur()
          assert.equal(await target.evaluate((node) => node.checkValidity()), true)
        }
        await editor.evaluate((form) => form.requestSubmit())
        assert.deepEqual(await page.evaluate(() => window.saved.splice(0)), [
          index ? { cap: 10, cents: 9 } : { cap: 10, units: 9, cents: 3 },
        ])
        if (!index) {
          await target.fill('3.')
          await cap.fill('4')
          await editor.evaluate((form) => form.reset())
          assert.equal(await output.textContent(), 'clean')
          assert.equal(await cap.inputValue(), '10')
          assert.equal(await target.inputValue(), '9')
          assert.equal(await editor.evaluate((form) => form.checkValidity()), true)
        }
      }
      const legacy = page.locator('#draft')
      // Keep the note focused until requestSubmit so a blur cannot settle it first.
      await legacy.locator('[name=note]').fill('first')
      await legacy.evaluate((form) => form.requestSubmit())
      await legacy.locator('[name=note]').fill('second')
      await legacy.evaluate((form) => {
        form.noValidate = false
        form.requestSubmit(form.querySelector('button'))
      })
      assert.deepEqual(await page.evaluate(() => window.saved.splice(0)), ['first', 'second'])

      const valid = async (ready) => {
        await page.waitForFunction(
          (expected) => {
            const editor = document.querySelector('#profile')
            return (
              editor.querySelector('button').disabled === !expected &&
              editor.querySelector('output').textContent === (expected ? 'ok' : 'blocked')
            )
          },
          ready,
          { timeout: 3000 },
        )
      }
      await valid(false)
      await page.evaluate(() => {
        window.profile.note.value = 'ready'
      })
      await valid(true)
      await page.evaluate(() => {
        window.profile.note.value = ''
      })
      await valid(false)
      await page.evaluate(() => {
        window.profile.required.value = false
      })
      await valid(true)
      // Adding and removing a control can change validity without a model write.
      await page.evaluate(() => {
        window.profile.show.value = true
      })
      await valid(false)
      await page.evaluate(() => {
        window.profile.show.value = false
      })
      await valid(true)
      const extra = page.locator('#extra')
      await extra.evaluate((control) => {
        control.required = true
      })
      await valid(false)
      await extra.evaluate((control) => control.removeAttribute('form'))
      await valid(true)
      await extra.evaluate((control) => control.setAttribute('form', 'profile'))
      await valid(false)
      await extra.evaluate((control) => {
        control.required = false
      })
      await valid(true)
      await page.evaluate(() => window.profile.form.setError('note', 'Already used'))
      await valid(false)
      await page.locator('#extra').fill('available')
      await page.locator('#profile').evaluate((form) => form.requestSubmit())
      await valid(true)
      assert.deepEqual(await page.evaluate(() => window.saved.splice(0)), [{ note: 'available' }])
      await page.evaluate(() => window.dispose())
      assert.deepEqual(errors, [])
      await page.close()
      console.log(
        engine.name(),
        mode,
        'form state, constraints, delayed limits and safe integers passed',
      )
    }
  } finally {
    await browser.close()
  }
}
