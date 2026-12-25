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
  import { reactive } from '@bingox/store'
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
    if(typeof window!=='undefined') {
      const rows=signal({a:'first',b:'second'})
      const dynamic=createForm(()=>rows.value,s=>{rows.value=s})
      window.profile={form,note,required,show,rows,dynamic}
    }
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

  function RecordEditor() {
    const row = reactive({ first: '', last: '' })
    const state = createForm(() => row, saved => Object.assign(row, saved))
    if (typeof window !== 'undefined') window.recordRow = row
    return <form id="record" ref={state.ref}>
      <button disabled={!state.valid}>Save</button>
      <output>{state.errors.last ? 'blocked' : 'ok'}</output>
      <span>{state.dirty ? 'edited' : 'clean'}</span>
      <input name="first" bind:value={row.first}/>
      <input name="last" required bind:value={row.last}/>
    </form>
  }

  function App(){
    let external = 9007199254740992
    return <section>
      <Editor/>
      <Sale/>
      <Draft/>
      <Profile/>
      <RecordEditor/>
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

const table = await bundle(
  {},
  `import {createRoot} from 'bingox'
window.dispose = createRoot(stop => {
  const state = createForm(() => ({note:''}), () => {})
  state.ref(document.querySelector('form'))
  window.state = state
  return stop
})`,
)

for (const engine of [chromium, firefox, webkit]) {
  const browser = await launchPinned(engine)
  try {
    // Parsing this markup associates the field even without a form attribute.
    // Recreating the same tree with append() would not have that effect.
    const parsed = await browser.newPage()
    await parsed.setContent(
      '<!doctype html><table><form><tr><td><input required name="note"></td></tr></form></table>',
    )
    await parsed.addScriptTag({ content: table })
    assert.deepEqual(
      await parsed.evaluate(() => {
        const input = document.querySelector('input')
        const form = document.querySelector('form')
        const owned = input.form === form && !form.contains(input)
        const rejected = !window.state.valid && window.state.errors.note === input.validationMessage
        input.value = 'ready'
        const accepted = window.state.valid && !window.state.errors.note
        window.dispose()
        return { owned, rejected, accepted }
      }),
      { owned: true, rejected: true, accepted: true },
    )
    await parsed.close()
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
      // A direct reactive record does not dispatch input events on programmatic writes.
      // The save button precedes the bound controls, including during hydration.
      const record = page.locator('#record')
      for (const [key, value, valid, dirty] of [
        ['last', 'one', true, true],
        ['last', 'two', true, true],
        ['first', 'another', true, true],
        ['last', '', false, true],
        ['first', '', false, false],
      ]) {
        await page.evaluate(
          ([key, value]) => {
            window.recordRow[key] = value
          },
          [key, value],
        )
        assert.equal(await record.locator('[name=' + key + ']').inputValue(), value)
        assert.equal(await record.locator('button').isEnabled(), valid)
        assert.equal(await record.locator('output').textContent(), valid ? 'ok' : 'blocked')
        assert.equal(await record.locator('span').textContent(), dirty ? 'edited' : 'clean')
      }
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
      // Ownership also matters when only the surrounding group or option list changes.
      await page.evaluate(() => {
        const group = document.createElement('fieldset')
        group.id = 'outside'
        group.innerHTML = '<input required name="note" form="profile">'
        document.body.append(group)
      })
      await valid(false)
      await page.locator('#outside').evaluate((group) => {
        group.disabled = true
      })
      await valid(true)
      await page.locator('#outside').evaluate((group) => {
        group.disabled = false
      })
      await valid(false)
      await page.locator('#outside').evaluate((group) => group.remove())
      await valid(true)
      await page.evaluate(() => {
        const select = document.createElement('select')
        select.id = 'choices'
        select.name = 'note'
        select.required = true
        select.setAttribute('form', 'profile')
        select.append(document.createElement('optgroup'))
        document.body.append(select)
      })
      await valid(false)
      const choices = page.locator('#choices optgroup')
      await choices.evaluate((group) => group.append(new Option('Ready', 'yes', true, true)))
      await valid(true)
      await choices.evaluate((group) => group.replaceChildren())
      await valid(false)
      await page.locator('#choices').evaluate((select) => select.remove())
      await valid(true)
      // Attribute and tree changes can affect validity without an input event or model write.
      for (const external of [false, true]) {
        await page.evaluate((outside) => {
          const box = document.createElement('input')
          box.id = 'agreement'
          box.type = 'checkbox'
          box.required = true
          box.name = 'note'
          if (outside) box.setAttribute('form', 'profile')
          const parent = outside ? document.body : document.querySelector('#profile')
          parent.append(box)
        }, external)
        const box = page.locator('#agreement')
        await valid(false)
        await box.evaluate((node) => node.setAttribute('checked', ''))
        await valid(true)
        await box.evaluate((node) => node.removeAttribute('checked'))
        await valid(false)
        await box.evaluate((node) => node.remove())
        await valid(true)
        await page.evaluate((outside) => {
          const form = document.querySelector('#profile')
          const select = document.createElement('select')
          select.id = 'choice'
          select.name = 'note'
          select.required = true
          if (outside) select.setAttribute('form', 'profile')
          select.append(new Option('None', ''))
          ;(outside ? document.body : form).append(select)
        }, external)
        await valid(false)
        await page.locator('#choice option').evaluate((node) => {
          node.value = 'yes'
        })
        await valid(true)
        await page.locator('#choice option').evaluate((node) => {
          node.value = ''
        })
        await valid(false)
        // Start valid and change only the option. Some engines retain :valid.
        await page.locator('#choice').evaluate((select) => {
          select.replaceChildren(new Option('Ready', 'yes'))
        })
        await valid(true)
        await page.locator('#choice option').evaluate((node) => {
          node.value = ''
        })
        await valid(false)
        await page.locator('#choice').evaluate((select, outside) => {
          const group = document.createElement('fieldset')
          group.id = 'group'
          group.disabled = true
          group.innerHTML = '<legend><input required name="note"></legend>'
          if (outside) group.querySelector('input').setAttribute('form', 'profile')
          select.replaceWith(group)
        }, external)
        await valid(false)
        await page
          .locator('#group')
          .evaluate((group) => group.prepend(document.createElement('legend')))
        await valid(true)
        await page.locator('#group').evaluate((group) => group.firstElementChild.remove())
        await valid(false)
        await page.locator('#group').evaluate((group) => group.remove())
        await valid(true)
      }
      assert.deepEqual(
        await page.evaluate(() => {
          const { rows, dynamic } = window.profile
          rows.value = { a: 'first' }
          const removed = [dynamic.dirty, dynamic.edited]
          const snapshot = dynamic.snapshot()
          rows.value = { a: 'first', c: undefined }
          const replaced = dynamic.edited
          dynamic.markSaved(snapshot)
          const added = dynamic.edited
          dynamic.reset()
          return {
            removed,
            replaced,
            added,
            restored: Object.keys(rows.value),
            dirty: dynamic.dirty,
          }
        }),
        {
          removed: [true, ['b']],
          replaced: ['c', 'b'],
          added: ['c'],
          restored: ['a'],
          dirty: false,
        },
      )
      // Both reads should skip collection iteration, even with an invalid final control.
      assert.deepEqual(
        await page.evaluate(() => {
          const form = document.querySelector('#profile')
          const state = window.profile.form
          const region = document.createElement('div')
          region.innerHTML =
            '<input name="line">'.repeat(1000) +
            '<input name="ownerDocument"><input name="contains"><input name="matches">' +
            '<input name="getRootNode"><input name="querySelectorAll">'
          form.append(region)
          const controls = form.elements
          let scans = 0
          let invalid = 0
          const iterator = controls[Symbol.iterator]
          Object.defineProperty(controls, Symbol.iterator, {
            configurable: true,
            value() {
              scans++
              return iterator.call(this)
            },
          })
          const external = document.querySelector('#extra')
          const record = () => invalid++
          external.addEventListener('invalid', record)
          const mask = document.createElement('form')
          mask.name = 'querySelectorAll'
          const tagMask = document.createElement('form')
          tagMask.name = 'getElementsByTagName'
          document.body.append(mask, tagMask)
          try {
            const ready = state.valid && !Object.keys(state.errors).length
            const cleanScans = scans
            // Read before observer delivery, including a select that was not
            // present on the first read. A foreign select must not hide it.
            const group = document.createElement('fieldset')
            const foreign = document.createElement('select')
            const owned = document.createElement('select')
            const option = new Option('Ready', 'ready')
            owned.append(option)
            owned.required = true
            owned.name = 'note'
            foreign.required = true
            foreign.setAttribute('form', 'other')
            group.append(foreign, owned)
            region.append(group)
            const withSelect = state.valid && !state.errors.note
            option.value = ''
            const rejected = !state.valid && state.errors.note === owned.validationMessage
            owned.removeAttribute('name')
            const unnamed = !state.valid && !Object.keys(state.errors).length
            group.disabled = true
            const disabled = state.valid && !state.errors.note
            group.disabled = false
            owned.name = 'note'
            owned.setAttribute('form', 'other')
            const foreignOnly = state.valid && !state.errors.note
            owned.setAttribute('form', 'profile')
            form.after(owned)
            const linked = !state.valid && state.errors.note === owned.validationMessage
            option.value = 'ready'
            const recovered = state.valid && !state.errors.note
            owned.remove()
            group.remove()
            const selectChecks = {
              withSelect,
              rejected,
              unnamed,
              disabled,
              foreignOnly,
              linked,
              recovered,
            }
            const selectScans = scans - cleanScans
            external.setCustomValidity('Unavailable')
            const blocked = !state.valid && state.errors.note === 'Unavailable'
            const blockedScans = scans - cleanScans - selectScans
            state.setError('note', 'Server error')
            const server = !state.valid && state.errors.note === 'Server error'
            external.setCustomValidity('')
            external.dispatchEvent(new Event('change', { bubbles: true }))
            const cleared = state.valid && !state.errors.note
            return {
              ready,
              cleanScans,
              selectChecks,
              selectScans,
              blocked,
              blockedScans,
              server,
              cleared,
              invalid,
            }
          } finally {
            external.setCustomValidity('')
            tagMask.remove()
            mask.remove()
            external.removeEventListener('invalid', record)
            delete controls[Symbol.iterator]
            region.remove()
          }
        }),
        {
          ready: true,
          cleanScans: 0,
          selectChecks: {
            withSelect: true,
            rejected: true,
            unnamed: true,
            disabled: true,
            foreignOnly: true,
            linked: true,
            recovered: true,
          },
          selectScans: 0,
          blocked: true,
          blockedScans: 0,
          server: true,
          cleared: true,
          invalid: 0,
        },
      )
      // Read before observer delivery. Only the current owner's controls participate, in tree order.
      assert.deepEqual(
        await page.evaluate(() => {
          const form = document.querySelector('#profile')
          const state = window.profile.form
          const region = document.createElement('div')
          region.innerHTML = '<input name="note"><input name="note" form="draft">'
          form.append(region)
          const [first, second] = region.children
          const last = document.querySelector('#extra')
          let invalid = 0
          const record = () => invalid++
          document.addEventListener('invalid', record, true)
          const read = () => [state.valid, { ...state.errors }]
          try {
            first.setCustomValidity('First')
            second.setCustomValidity('Second')
            last.setCustomValidity('Last')
            const duplicate = read()
            last.disabled = true
            const foreign = read()
            second.removeAttribute('form')
            const reassigned = read()
            second.readOnly = true
            first.removeAttribute('name')
            const unnamed = read()
            first.setCustomValidity('')
            const cleared = read()
            return { duplicate, foreign, reassigned, unnamed, cleared, invalid }
          } finally {
            document.removeEventListener('invalid', record, true)
            last.setCustomValidity('')
            last.disabled = false
            region.remove()
          }
        }),
        {
          duplicate: [false, { note: 'Last' }],
          foreign: [false, { note: 'First' }],
          reassigned: [false, { note: 'Second' }],
          unnamed: [false, {}],
          cleared: [true, {}],
          invalid: 0,
        },
      )
      // The page can contain many invalid fields owned by other forms. Change the
      // current owner's id and its option value before any observers can run.
      assert.deepEqual(
        await page.evaluate(() => {
          const form = document.querySelector('#profile')
          const state = window.profile.form
          const unrelated = document.createElement('form')
          unrelated.innerHTML = (
            '<input name="other" required>' +
            '<select name="note" required><option value="">None</option></select>'
          ).repeat(40)
          const local = document.createElement('div')
          local.innerHTML =
            '<input name="note"><input name="id"><input name="hasAttribute">' +
            '<input name="getAttribute"><input name="querySelectorAll">'
          const input = local.firstElementChild
          const select = document.createElement('select')
          select.name = 'note'
          select.required = true
          select.setAttribute('form', 'profile')
          const option = new Option('Ready', 'yes')
          select.append(option)
          form.append(local)
          document.body.append(select, unrelated)
          const query = Document.prototype.querySelectorAll
          let unrelatedMatches = 0
          let scans = 0
          Document.prototype.querySelectorAll = function (selector) {
            scans++
            const matches = query.call(this, selector)
            for (const node of matches) if (unrelated.contains(node)) unrelatedMatches++
            return matches
          }
          const read = () => [state.valid, { ...state.errors }]
          try {
            form.removeAttribute('id')
            input.setCustomValidity('Local')
            const isolated = read()
            const isolatedScans = scans
            form.setAttribute('id', 'profile')
            select.setCustomValidity('External')
            const duplicate = read()
            form.before(select)
            const reordered = read()
            select.setCustomValidity('')
            input.setCustomValidity('')
            option.value = ''
            const liveInvalid = form.matches(':invalid')
            const blocked =
              !state.valid && !!state.errors.note && state.errors.note === select.validationMessage
            option.value = 'yes'
            const liveForm = liveInvalid && form.matches(':valid')
            scans = 0
            const ready = read()
            // A stale select selector alone need not force page-wide queries.
            const unnecessaryScans = liveForm ? scans : 0
            select.setCustomValidity('External')
            form.removeAttribute('id')
            const detached = read()
            return {
              isolated,
              isolatedScans,
              duplicate,
              reordered,
              unrelatedMatches,
              blocked,
              ready,
              unnecessaryScans,
              detached,
            }
          } finally {
            Document.prototype.querySelectorAll = query
            local.remove()
            select.remove()
            unrelated.remove()
            form.setAttribute('id', 'profile')
          }
        }),
        {
          isolated: [false, { note: 'Local' }],
          isolatedScans: 0,
          duplicate: [false, { note: 'External' }],
          reordered: [false, { note: 'Local' }],
          unrelatedMatches: 0,
          blocked: true,
          ready: [true, {}],
          unnecessaryScans: 0,
          detached: [true, {}],
        },
      )
      // Moving a form between trees switches its external controls synchronously.
      assert.deepEqual(
        await page.evaluate(() => {
          const form = document.querySelector('#profile')
          const state = window.profile.form
          const light = document.querySelector('#extra')
          const parent = form.parentNode
          const next = form.nextSibling
          const host = document.createElement('div')
          const root = host.attachShadow({ mode: 'open' })
          const field = document.createElement('input')
          field.name = 'note'
          field.setAttribute('form', 'profile')
          const frame = document.createElement('iframe')
          document.body.append(host, frame)
          try {
            light.setCustomValidity('Light')
            field.setCustomValidity('Shadow')
            root.append(form, field)
            const shadow = [state.valid, state.errors.note]
            field.setCustomValidity('')
            const clear = state.valid && !Object.keys(state.errors).length
            frame.contentDocument.body.append(form, field)
            field.setCustomValidity('Frame')
            const adopted = [state.valid, state.errors.note]
            parent.insertBefore(form, next)
            return { shadow, clear, adopted, light: [state.valid, state.errors.note] }
          } finally {
            if (form.parentNode !== parent) parent.insertBefore(form, next)
            light.setCustomValidity('')
            frame.remove()
            host.remove()
          }
        }),
        {
          shadow: [false, 'Shadow'],
          clear: true,
          adopted: [false, 'Frame'],
          light: [false, 'Light'],
        },
      )
      // Named controls shadow native properties even when added after mount.
      assert.deepEqual(
        await page.evaluate(() => {
          const form = document.querySelector('#profile')
          const state = window.profile.form
          const region = document.createElement('section')
          region.id = 'masked'
          region.innerHTML =
            '<input name="elements" required><input name="noValidate"><input name="reset"><input name="checkValidity">'
          form.append(region)
          const failed = state.validate()
          form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
          return [state.valid, !!state.errors.elements, failed, window.saved.length]
        }),
        [false, true, false, 0],
      )
      await page.waitForFunction(() => document.querySelector('#profile button').disabled)
      assert.equal(
        await page.evaluate(() => {
          const form = document.querySelector('#profile')
          HTMLFormElement.prototype.reset.call(form)
          document.querySelector('#masked').remove()
          return window.profile.form.validate()
        }),
        true,
      )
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
