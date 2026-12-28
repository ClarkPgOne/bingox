// Run the ownership checks against compiled JSX in a fresh browser context.
// Synthetic composition events cover ordering only. Keep real keyboard checks separate.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { compile } from '@bingox/compiler'

const source = `
import { mount, nextTick, signal, createRoot, onCleanup, effect, flushSync } from 'bingox'
import { createForm, formElement } from 'bingox/forms'
import { createRouter, route } from '@bingox/router'
import { hydrateStream } from 'bingox/hydrate'

function Editor() {
  const first={name:'equal'}, second={name:'equal'}
  const row=signal(first)
  window.editor={first,second,row}
  return <div>
    <input id="committed" bind:committed={row.value.name} />
    <input id="delayed" bind:value={row.value.name} debounce={30} />
  </div>
}
window.startEditor=()=>mount(Editor,'#app')
window.startNative=(kind,row)=>mount(()=>{
  if(kind==='committed') return <input bind:committed={row.value.name} />
  if(kind==='delayed') return <input bind:value={row.value.name} debounce={40} />
  if(kind==='money') return <form><input name="price" bind:money={row.value.name} debounce={40} /></form>
  if(kind==='number') return <input type="number" bind:number={row.value.name} debounce={40} />
  return <input bind:value={row.value.name} debounce={250} />
},'#app')
window.startAccessor=(row,set)=>mount(()=>formElement('input',{
  'bind:committed':[()=>row.value.name,set]
},[]),'#app')
window.testApi={nextTick,createRoot,createForm,effect,createRouter,route,hydrateStream,signal,onCleanup,flushSync}
`
const compiled = compile(source, {}).code
const js = (
  await build({
    stdin: { contents: compiled, resolveDir: process.cwd() },
    bundle: true,
    write: false,
    minify: true,
    format: 'iife',
    target: 'es2022',
  })
).outputFiles[0].text
export async function checkOwnership(browser) {
  const ctx = await browser.newContext()
  try {
    await ctx.route('**/*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><main id="app"></main>',
      }),
    )
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto('https://example.test/home')
    await page.addScriptTag({ content: js })
    await checkShadowLifetime(page)
    await checkShadowRestart(page)
    await checkOuterCapture(page)
    await checkCanceledKey(page)
    await checkNativeFocus(page)
    await checkMoneyEdits(page)
    if (browser.browserType().name() === 'chromium') await checkImplicitRestart(page)

    for (const kind of ['committed', 'delayed'])
      for (const swap of ['none', 'before', 'listener', 'refocus']) {
        const edit = await page.evaluate(
          async ([kind, swap]) => {
            const dispose = window.startEditor()
            const { first, second, row } = window.editor
            const f = document.querySelector('#' + kind)
            const event = (name, options) =>
              f.dispatchEvent(new CompositionEvent(name, { bubbles: true, ...options }))
            f.focus()
            event('compositionstart')
            f.value = 'from A'
            f.dispatchEvent(
              new InputEvent('input', { isComposing: true, bubbles: true, data: 'from A' }),
            )
            if (swap === 'before') row.value = second
            if (swap === 'listener' || swap === 'refocus')
              f.addEventListener(
                'compositionend',
                () => {
                  if (swap === 'refocus') f.blur()
                  row.value = second
                  if (swap === 'refocus') f.focus()
                },
                { once: true },
              )
            await window.testApi.nextTick()
            event('compositionend', { data: 'from A' })
            await new Promise((r) => setTimeout(r, 60))
            const ended = [first.name, second.name]
            f.value = 'from A'
            const finalInput = new InputEvent('input', {
              inputType: 'insertFromComposition',
              data: 'from A',
              bubbles: true,
            })
            f.dispatchEvent(finalInput)
            await new Promise((r) => setTimeout(r, 60))
            const result = {
              kind,
              swap,
              ended,
              afterEcho: [first.name, second.name],
              inputType: finalInput.inputType,
            }
            dispose()
            return result
          },
          [kind, swap],
        )
        const cancelled = swap === 'before' || (kind === 'delayed' && swap === 'listener')
        const expected = cancelled ? ['equal', 'equal'] : ['from A', 'equal']
        assert.deepEqual(edit.ended, expected, kind + ' composition')
        assert.deepEqual(edit.afterEcho, expected, kind + ' trailing input')
      }
    // The provisional text matches the replacement, so a value comparison
    // alone cannot identify which accessor owns the final conversion.
    const accessor = await page.evaluate(async () => {
      const { signal, nextTick } = window.testApi
      const row = signal({ name: 'old' })
      const writes = []
      const stop = window.startAccessor(row, (value) => {
        writes.push(value)
        row.value.name = value
      })
      try {
        const field = document.querySelector('input')
        field.addEventListener('compositionend', () => (row.value = { name: 'kan' }))
        field.dispatchEvent(new CompositionEvent('compositionstart'))
        field.value = 'kan'
        const data = '\u6f22'
        field.dispatchEvent(new CompositionEvent('compositionend', { data }))
        await nextTick()
        field.value = data
        field.dispatchEvent(new InputEvent('input', { data, inputType: 'insertFromComposition' }))
        return [field.value, row.value.name, writes]
      } finally {
        stop()
      }
    })
    assert.deepEqual(accessor, ['kan', 'kan', ['kan']])
    // Some constructors drop unknown inputType values. Exercise the explicitly
    // marked conversion separately from the native constructor path above.
    const converted = await page.evaluate(async () => {
      const dispose = window.startEditor()
      try {
        const { first, second, row } = window.editor
        const input = document.querySelector('#committed')
        input.dispatchEvent(new CompositionEvent('compositionstart'))
        input.value = 'kan'
        row.value = second
        input.dispatchEvent(new CompositionEvent('compositionend'))
        input.value = '\u6f22'
        const echo = new InputEvent('input')
        Object.defineProperty(echo, 'inputType', { value: 'insertFromComposition' })
        input.dispatchEvent(echo)
        const restored = input.value
        input.value = 'fresh'
        input.dispatchEvent(new InputEvent('input', { isComposing: true }))
        input.dispatchEvent(new InputEvent('input'))
        await window.testApi.nextTick()
        return [restored, first.name, second.name]
      } finally {
        dispose()
      }
    })
    assert.deepEqual(converted, ['equal', 'equal', 'fresh'])
    for (const kind of ['committed', 'delayed']) {
      const result = await page.evaluate(async (kind) => {
        window.stopEditor = window.startEditor()
        const { first, second, row } = window.editor
        const f = document.querySelector('#' + kind)
        f.focus()
        f.dispatchEvent(new CompositionEvent('compositionstart'))
        f.value = 'kan'
        f.dispatchEvent(new CompositionEvent('compositionend', { data: '\u6f22' }))
        await window.testApi.nextTick()
        f.value = '\u6f22'
        const conversion = new InputEvent('input')
        Object.defineProperty(conversion, 'inputType', { value: 'insertFromComposition' })
        f.dispatchEvent(conversion)
        await new Promise((resolve) => setTimeout(resolve, 60))
        const converted = first.name
        // Omit the trailing input this time. Type the same character for real
        // in a new focus session on the empty replacement record.
        f.dispatchEvent(new CompositionEvent('compositionstart'))
        f.value = 'x'
        f.dispatchEvent(new CompositionEvent('compositionend', { data: 'x' }))
        f.blur()
        second.name = ''
        row.value = second
        await window.testApi.nextTick()
        f.focus()
        return [converted, first.name, f.value]
      }, kind)
      assert.deepEqual(result, ['\u6f22', 'x', ''])
      await page.keyboard.type('x')
      const typed = await page.evaluate(async (kind) => {
        await new Promise((resolve) => setTimeout(resolve, 60))
        const f = document.querySelector('#' + kind)
        const result = [window.editor.second.name, f.value]
        window.stopEditor()
        return result
      }, kind)
      assert.deepEqual(typed, ['x', 'x'])
    }
    // Native typing can flush a record switch between capture listeners.
    // Verify the selection, model and event provenance on every pinned engine.
    for (const kind of ['committed', 'delayed']) {
      for (const timing of ['beforeinput', 'input', 'cancel', 'blur', 'focus-next']) {
        await page.evaluate(
          ([kind, timing]) => {
            window.stopEditor = window.startEditor()
            const { row, second } = window.editor
            row.value = { name: 'old' }
            window.editor.first = row.value
            second.name = 'other'
            window.testApi.flushSync()
            const field = document.querySelector('#' + kind)
            field.focus()
            field.setSelectionRange(0, 1)
            window.editor.events = []
            for (const type of ['beforeinput', 'input']) {
              field.parentNode.addEventListener(
                type,
                (event) => {
                  window.editor.events.push([type, event.isTrusted, event.data])
                  if (type === 'input' && (timing === 'blur' || timing === 'focus-next')) {
                    row.value = second
                    if (timing === 'blur') field.blur()
                    else field.parentNode.querySelector('input:not(#' + kind + ')').focus()
                  } else if (type === timing || (type === 'beforeinput' && timing === 'cancel')) {
                    row.value = second
                    if (timing === 'cancel') event.preventDefault()
                  }
                },
                { capture: true, once: true },
              )
            }
          },
          [kind, timing],
        )
        await page.keyboard.press('Shift+KeyX')
        const result = await page.evaluate(async (kind) => {
          await new Promise((resolve) => setTimeout(resolve, 60))
          const { first, second, events } = window.editor
          const field = document.querySelector('#' + kind)
          const result = [first.name, second.name, field.value, events]
          window.stopEditor()
          return result
        }, kind)
        const expected = timing === 'beforeinput' ? 'Xther' : 'other'
        const events = [['beforeinput', true, 'X']]
        if (timing !== 'cancel') events.push(['input', true, 'X'])
        assert.deepEqual(result, ['old', expected, expected, events], kind + ' ' + timing)
      }
    }
    for (const kind of [
      'fieldset',
      'shadow',
      'external',
      'late-fieldset',
      'late-hidden-fieldset',
      'late-shadow',
      'late-contents',
      'late-zero',
      'late-boxless',
      'late-boxless-hidden',
      'late-boxless-added',
      'late-boxless-replaced',
      'late-boxless-nested',
      'late-boxless-sibling',
      'late-boxless-linked-late',
      'late-boxless-wrapper',
      'late-boxless-after-frame',
      'late-boxless-split',
      'late-boxless-template',
      'late-boxless-no-box',
      'late-boxless-form-hidden',
      'late-boxless-wrapper-hidden',
    ]) {
      const validity = await page.evaluate(async (kind) => {
        const { createForm, createRoot, effect } = window.testApi
        const host = document.createElement('div')
        document.body.append(host)
        const late = kind.startsWith('late-')
        const root = late
          ? document.createElement('div')
          : kind === 'shadow'
            ? host.attachShadow({ mode: 'open' })
            : host
        root.innerHTML = kind.endsWith('fieldset')
          ? '<fieldset><form><input required name="x"></form></fieldset>'
          : '<form id="a"><button>Save</button></form><input name="x" form="a">'
        const input = root.querySelector('input'),
          form = root.querySelector('form'),
          button = root.querySelector('button')
        if (kind === 'late-hidden-fieldset') {
          form.remove()
          form.hidden = true
        }
        if (kind === 'late-boxless-hidden') {
          const cancel = document.createElement('button')
          cancel.type = 'button'
          cancel.hidden = true
          form.prepend(cancel)
        }
        if (kind === 'late-boxless-added') button.remove()
        if (kind === 'late-boxless-replaced') form.innerHTML = '<button hidden>Cancel</button>'
        if (kind === 'late-boxless-nested') {
          form.innerHTML = '<label style="display:contents"><input name="local"></label>'
          form.append(button)
          button.style.display = 'none'
        }
        if (
          kind === 'late-boxless-sibling' ||
          kind === 'late-boxless-wrapper' ||
          kind === 'late-boxless-linked-late'
        ) {
          button.setAttribute('form', form.id)
          button.remove()
          if (kind !== 'late-boxless-linked-late') root.append(button)
          if (kind === 'late-boxless-wrapper') {
            const box = document.createElement('section')
            box.append(form)
            root.append(box)
          }
        }
        const hidden = [
          'late-boxless-template',
          'late-boxless-no-box',
          'late-boxless-form-hidden',
          'late-boxless-wrapper-hidden',
        ].includes(kind)
        const isolated =
          kind === 'late-boxless-after-frame' || kind === 'late-boxless-split' || hidden
        if (isolated) {
          button.setAttribute('form', form.id)
          button.remove()
          form.remove()
        }
        if (kind === 'late-boxless-template') form.append(document.createElement('template'))
        if (kind === 'late-boxless-form-hidden') form.hidden = true
        if (kind === 'late-boxless-wrapper-hidden') {
          root.hidden = true
          root.append(form)
        }
        if (kind.startsWith('late-boxless')) root.style.display = 'contents'
        if (kind === 'late-contents' || kind.startsWith('late-boxless'))
          form.style.display = 'contents'
        if (kind === 'late-zero') form.style.cssText = 'width:0;height:0;overflow:visible'
        const s = createForm(
          () => ({ x: '' }),
          () => {},
        )
        let shown
        const stop = createRoot((dispose) => {
          s.ref(form)
          effect(() => {
            shown = s.valid
            if (button) button.disabled = !shown
          })
          return dispose
        })
        const frame = () => new Promise((r) => requestAnimationFrame(r))
        if (late) {
          const tree = host.attachShadow({
            mode: hidden || kind === 'late-hidden-fieldset' ? 'closed' : 'open',
          })
          if (hidden) {
            const style = document.createElement('style')
            style.textContent = 'form > [aria-hidden], [hidden] {display:none!important}'
            tree.append(style)
          }
          // Keep the external sibling outside the observed detached container.
          if (button && kind !== 'late-shadow') tree.append(input)
          await frame()
          if (kind === 'late-boxless-added' || kind === 'late-boxless-replaced') {
            await frame()
            form.replaceChildren(button)
            await frame()
            await frame()
          }
          if (kind === 'late-boxless-linked-late') {
            await frame()
            root.append(button)
            await frame()
          }
          if (isolated) {
            await frame()
            await frame()
            if (kind === 'late-boxless-split' || hidden) tree.append(button)
            else root.append(form, button)
            await frame()
            await frame()
          }
          tree.append(
            kind === 'late-boxless-split' || (hidden && kind !== 'late-boxless-wrapper-hidden')
              ? form
              : root,
          )
          if (kind === 'late-hidden-fieldset') root.querySelector('fieldset').append(form)
          await frame()
        }
        await frame()
        const before = button ? !button.disabled : shown
        if (kind.endsWith('fieldset')) root.querySelector('fieldset').disabled = true
        else input.required = true
        await frame()
        await frame()
        const res = {
          kind,
          owned: input.form === form && !form.querySelector('[aria-hidden=true]'),
          visible:
            kind === 'late-boxless-nested'
              ? form.querySelector('input').getBoundingClientRect().width > 0
              : !button || button.getBoundingClientRect().width > 0,
          before,
          after: [button ? !button.disabled : shown, s.valid],
          native: form.checkValidity(),
        }
        stop()
        host.remove()
        return res
      }, kind)
      const wasValid = !kind.endsWith('fieldset')
      assert.deepEqual(validity, {
        kind,
        owned: true,
        visible: true,
        before: wasValid,
        after: [!wasValid, !wasValid],
        native: !wasValid,
      })
    }
    const handoff = await page.evaluate(async () => {
      const { createRouter, route, createRoot } = window.testApi
      let account = 'A',
        calls = 0,
        stop
      const Home = () => null
      history.replaceState(null, '', '/account')
      const router = createRoot((dispose) => {
        stop = dispose
        return createRouter(
          {
            '/account': route(Home, () => {
              calls++
              return account
            }),
            '/home': Home,
          },
          {
            mode: 'history',
            beforeEach: (to) => to.path !== '/account' || account === 'B',
            loaderData: { version: 1, url: '/account', layouts: [], data: 'A' },
          },
        )
      })
      const initial = await router.ready
      await router.navigate('/home')
      account = 'B'
      history.replaceState(null, '', '/account')
      window.dispatchEvent(new PopStateEvent('popstate'))
      const accepted = await router.ready
      const result = { initial, accepted, account, calls, shown: router.data }
      stop()
      return result
    })
    assert.deepEqual(handoff, {
      initial: false,
      accepted: true,
      account: 'B',
      calls: 1,
      shown: 'B',
    })
    for (const kind of ['host', 'pair', 'attribute']) {
      const stream = await page.evaluate(async (kind) => {
        const { hydrateStream, signal, onCleanup, flushSync } = window.testApi
        const root = document.querySelector('main')
        const markup = '<div data-bingox-boundary="a">value</div><!--bx:ready-->'
        root.innerHTML = markup
        let mounts = 0,
          cleanups = 0
        const x = signal('value')
        const stream = hydrateStream(root, {
          a: () => {
            mounts++
            onCleanup(() => cleanups++)
            return () => String(x.value)
          },
        })
        const old = root.firstElementChild
        if (kind === 'host') old.replaceWith(old.cloneNode(true))
        if (kind === 'pair') root.innerHTML = markup
        if (kind === 'attribute') old.setAttribute('data-bingox-boundary', 'b')
        await new Promise((r) => requestAnimationFrame(r))
        x.value = 'updated'
        flushSync()
        const result = {
          kind,
          mounts,
          cleanups,
          text: root.textContent,
          retry: stream.retry('a'),
          finish: stream.finish(),
        }
        stream.dispose()
        root.replaceChildren()
        return result
      }, kind)
      const removed = kind === 'attribute'
      assert.equal(stream.cleanups, 1)
      assert.equal(stream.mounts, removed ? 1 : 2)
      if (removed) assert.notEqual(stream.text, 'updated')
      else {
        assert.equal(stream.text, 'updated')
        assert.deepEqual(stream.finish, [])
      }
    }
    assert.deepEqual(errors, [])
  } finally {
    await ctx.close()
  }
}

// An earlier capture listener can run before the root's input handler.
// Exercise the actual keyboard action, including non-inserting edits.
async function checkOuterCapture(page) {
  const engine = page.context().browser().browserType().name()
  for (const kind of ['committed', 'delayed']) {
    for (const layout of [
      'shadow',
      'window',
      'document',
      'same-row',
      'same-window',
      'same-shadow',
    ]) {
      const same = layout.startsWith('same-')
      const keys = ['Shift+KeyX', 'Backspace', 'Delete', 'blocked', 'command']
      // The pinned WebKit build does not clear a search input on Escape.
      if (engine !== 'webkit') keys.push('Escape')
      for (const key of keys) {
        await page.evaluate(
          ([kind, layout, key, same]) => {
            const dispose = window.startEditor()
            const { row, second } = window.editor
            const first = { name: 'old' }
            second.name = 'other'
            row.value = first
            window.testApi.flushSync()
            const field = document.querySelector('#' + kind)
            const next = document.body.appendChild(document.createElement('button'))
            const panel = document.body.appendChild(document.createElement('section'))
            if (key === 'Escape') field.type = 'search'
            if (layout.endsWith('shadow')) panel.attachShadow({ mode: 'closed' }).append(field)
            const outer = layout.endsWith('shadow')
              ? panel
              : layout.endsWith('window')
                ? window
                : layout === 'document'
                  ? document
                  : field.parentNode
            if (key === 'blocked') {
              outer.addEventListener('beforeinput', (event) => event.stopPropagation(), {
                capture: true,
                once: true,
              })
            }
            let captured
            const capture = (event) => {
              captured = [event.isTrusted, event.composed, field.value]
              if (!same) row.value = second
              next.focus()
            }
            outer.addEventListener('input', capture, { capture: true, once: true })
            field.focus()
            field.setSelectionRange(0, 1)
            window.readOuterEdit = async () => {
              await window.testApi.nextTick()
              const result = [
                captured,
                document.activeElement === next,
                first.name,
                second.name,
                field.value,
              ]
              outer.removeEventListener('input', capture, true)
              dispose()
              next.remove()
              panel.remove()
              delete window.readOuterEdit
              return result
            }
          },
          [kind, layout, key, same],
        )
        // insertText is a native editing command, separate from key input.
        if (key === 'command')
          await page.evaluate(() => document.execCommand('insertText', false, 'X'))
        else await page.keyboard.press(key === 'blocked' ? 'Backspace' : key)
        const result = await page.evaluate(() => window.readOuterEdit())
        const text =
          key === 'Escape' ? '' : key === 'Shift+KeyX' || key === 'command' ? 'Xld' : 'ld'
        assert.deepEqual(
          result,
          [[true, true, text], true, same ? text : 'old', 'other', same ? text : 'other'],
          [kind, layout, key].join(' '),
        )
      }
    }
  }
}

// A separator can advance to another record while the previous key is pending.
async function checkCanceledKey(page) {
  for (const dispose of [false, true]) {
    for (const focusFirst of [false, true]) {
      await page.evaluate(
        ([dispose, focusFirst]) => {
          const first = { name: 'old' }
          const row = window.testApi.signal(first)
          const stop = window.startNative('text', row)
          const field = document.querySelector('#app input')
          const next = document.body.appendChild(document.createElement('button'))
          const seen = []
          field.addEventListener('blur', () => seen.push(first.name))
          const host = field.parentNode
          function advance(event) {
            if (event.data === 'x') return
            host.removeEventListener('beforeinput', advance)
            seen.push(event.isTrusted, field.value, first.name)
            if (!focusFirst) event.preventDefault()
            next.focus()
            if (focusFirst) event.preventDefault()
            if (dispose) stop()
            else row.value = { name: 'other' }
          }
          host.addEventListener('beforeinput', advance)
          field.focus()
          field.setSelectionRange(3, 3)
          window.readCanceled = async () => {
            // Canceled insertions settle at the next task without a target input.
            await new Promise((resolve) => setTimeout(resolve))
            const result = [seen, first.name, field.value, row.value.name]
            if (!dispose) stop()
            next.remove()
            delete window.readCanceled
            return result
          }
        },
        [dispose, focusFirst],
      )
      await page.keyboard.press('x')
      await page.keyboard.press(dispose ? 'Backspace' : ',')
      const result = await page.evaluate(() => window.readCanceled())
      const current = dispose ? 'oldx' : 'other'
      assert.deepEqual(result, [[true, 'oldx', 'old', 'oldx'], 'oldx', current, current])
    }
  }
}

async function checkNativeFocus(page) {
  for (const kind of ['money', 'number']) {
    for (const refocus of [false, true]) {
      await page.evaluate(
        ([kind, refocus]) => {
          const row = window.testApi.signal({ name: 1205 })
          const stop = window.startNative(kind, row)
          const field = document.querySelector('#app input')
          const next = document.body.appendChild(document.createElement('button'))
          field.focus()
          if (kind === 'money') field.setSelectionRange(0, 1)
          let captured
          window.addEventListener(
            'input',
            (event) => {
              captured = [event.isTrusted, field.value]
              next.focus()
              if (refocus) field.focus()
            },
            { capture: true, once: true },
          )
          window.readNative = async () => {
            await new Promise((resolve) => setTimeout(resolve, 80))
            const result = [captured, row.value.name, field.value, field.validity.valid]
            stop()
            next.remove()
            delete window.readNative
            return result
          }
        },
        [kind, refocus],
      )
      await page.keyboard.press(kind === 'money' ? 'Backspace' : 'ArrowUp')
      const result = await page.evaluate(() => window.readNative())
      assert.deepEqual(
        result,
        kind === 'money'
          ? [[true, '2.05'], 205, refocus ? '2.05' : '$2.05', true]
          : [[true, '1206'], 1206, '1206', true],
      )
    }
  }
}

// Set up a composition with no trailing echo, then use native editing. Only
// the browser can exercise trusted selection replay over a formatted amount.
async function checkMoneyEdits(page) {
  for (const mode of ['form', 'window', 'outer-blur', 'command', 'plain-command']) {
    const command = mode.endsWith('command')
    await page.evaluate(
      async ([mode, command]) => {
        const first = { name: mode === 'plain-command' ? 2345 : 1205 }
        const second = { name: 3456 }
        const row = window.testApi.signal(first)
        const stop = window.startNative('money', row)
        const field = document.querySelector('#app input')
        const form = field.form
        const wait = () => new Promise((resolve) => setTimeout(resolve, 80))
        field.focus()
        if (mode !== 'plain-command') {
          field.dispatchEvent(new CompositionEvent('compositionstart'))
          field.value = '23.45'
          field.dispatchEvent(new InputEvent('input', { isComposing: true }))
          field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
          await wait()
        }
        const captured = []
        const submitted = []
        form.addEventListener('submit', (event) => {
          event.preventDefault()
          submitted.push([row.value.name, new FormData(form).get('price')])
        })
        const capture = mode === 'outer-blur' ? window : form
        capture.addEventListener(
          'input',
          (event) => {
            captured.push([event.isTrusted, event.inputType, field.value])
            if (!command) field.blur()
          },
          { capture: true, once: true },
        )
        const block = (event) => event.stopPropagation()
        if (command) {
          field.blur()
          row.value = second
          field.focus()
          field.select()
          document.execCommand('insertText', false, '56.78')
        } else {
          field.setSelectionRange(0, 1)
          const outer = mode === 'form' ? form : window
          outer.addEventListener('beforeinput', block, { capture: true, once: true })
        }
        window.readMoney = async () => {
          await wait()
          form.requestSubmit()
          const result = [captured, first.name, second.name, field.validity.valid, submitted]
          window.removeEventListener('beforeinput', block, true)
          stop()
          delete window.readMoney
          return result
        }
      },
      [mode, command],
    )
    if (!command) await page.keyboard.press('2')
    const result = await page.evaluate(() => window.readMoney())
    assert.deepEqual(
      result,
      command
        ? [[[true, 'insertText', '56.78']], 2345, 5678, true, [[5678, '56.78']]]
        : [[[true, 'insertText', '23.45']], 2345, 3456, true, [[2345, '$23.45']]],
      'Money submission after ' + mode,
    )
  }
}

// The first visible event of the second composition is a trusted partial
// edit. Native dispatch can flush a reactive switch between capture listeners.
async function checkImplicitRestart(page) {
  const session = await page.context().newCDPSession(page)
  async function compose(text) {
    await session.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    })
    await session.send('Input.insertText', { text })
    await page.waitForTimeout(80)
  }
  try {
    for (const kind of ['committed', 'delayed', 'money']) {
      const money = kind === 'money'
      const modes = ['baseline', 'refocus', 'same digit', 'intermediate']
      if (money) modes.push('plain window', 'plain document', 'document')
      for (const mode of modes) {
        await page.evaluate(
          ([kind, money, mode]) => {
            const first = { name: money ? 1205 : 'first' }
            const second = { name: money ? 9900 : 'other' }
            const row = mode.startsWith('plain') ? { value: first } : window.testApi.signal(first)
            const stop = window.startNative(kind, row)
            const field = document.querySelector('#app input')
            const outer = mode.endsWith('document') ? document : window
            const options = { capture: true, once: true }
            let seen
            window.armRestart = async () => {
              if (mode === 'refocus') {
                field.blur()
                field.focus()
              }
              if (mode === 'intermediate') {
                row.value = { name: money ? 3456 : '34.56' }
                await window.testApi.nextTick()
              }
              for (const type of ['compositionstart', 'beforeinput'])
                window.addEventListener(type, (event) => event.stopPropagation(), options)
              outer.addEventListener(
                'input',
                (event) => {
                  seen = [event.isTrusted, event.isComposing, field.value]
                  row.value = second
                },
                options,
              )
              field.setSelectionRange(4, 5)
              return first.name
            }
            window.readRestart = () => {
              const result = [seen, first.name, second.name, field.value, field.validity.valid]
              stop()
              delete window.armRestart
              delete window.readRestart
              return result
            }
            field.focus()
            field.select()
          },
          [kind, money, mode],
        )
        await compose('23.45')
        const first = money ? 2345 : '23.45'
        assert.equal(await page.evaluate(() => window.armRestart()), first)
        const digit = mode === 'same digit' ? '5' : '6'
        await compose(digit)
        const edit = (mode === 'intermediate' ? '34.5' : '23.4') + digit
        assert.deepEqual(
          await page.evaluate(() => window.readRestart()),
          [[true, true, edit], first, money ? 9900 : 'other', money ? '99.00' : 'other', true],
          'Implicit ' + kind + ' restart, ' + mode,
        )
      }
    }
  } finally {
    await session.detach()
  }
}

// Chromium and WebKit can hide window.event from listeners inside a closed
// root. Test both orders around focus, which installs the binding's listener.
async function checkShadowRestart(page) {
  for (const kind of ['committed', 'delayed', 'money']) {
    const money = kind === 'money'
    for (const early of [true, false]) {
      const result = await page.evaluate(
        async ([kind, money, early]) => {
          const first = { name: money ? 1205 : 'first' }
          const second = { name: money ? 9900 : 'other' }
          const row = window.testApi.signal(first)
          const stop = window.startNative(kind, row)
          const host = document.body.appendChild(document.createElement('div'))
          try {
            const root = host.attachShadow({ mode: 'closed' })
            const field = root.appendChild(document.querySelector('#app input'))
            const listen = () =>
              root.addEventListener('input', () => (row.value = second), {
                capture: true,
                once: true,
              })
            if (early) listen()
            field.focus()
            if (!early) listen()
            field.dispatchEvent(new CompositionEvent('compositionstart'))
            field.value = '23.45'
            field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
            await new Promise((resolve) => setTimeout(resolve, 60))
            const edit = { bubbles: true, composed: true, inputType: 'insertCompositionText' }
            field.setRangeText('6', 4, 5)
            field.dispatchEvent(new InputEvent('input', { ...edit, isComposing: true, data: '6' }))
            await window.testApi.nextTick()
            const draft = field.value
            field.value = '23.47'
            field.dispatchEvent(new InputEvent('input', { ...edit, data: '7' }))
            await new Promise((resolve) => setTimeout(resolve, 60))
            return [draft, first.name, second.name, field.value]
          } finally {
            stop()
            host.remove()
          }
        },
        [kind, money, early],
      )
      assert.deepEqual(
        result,
        ['23.46', money ? 2345 : '23.45', money ? 9900 : 'other', money ? '99.00' : 'other'],
        kind + ' closed-root restart ' + (early ? 'before' : 'after') + ' focus',
      )
    }
  }
}

// A focus transfer can skip blur. Check both the old and new root after
// disposal, including the root that no longer contains the field.
async function checkShadowLifetime(page) {
  const result = await page.evaluate(async () => {
    const host = document.body.appendChild(document.createElement('div'))
    const shadow = host.attachShadow({ mode: 'open' })
    const main = document.querySelector('#app')
    function counts() {
      const result = []
      for (const root of [window, document, shadow]) {
        for (const type of ['beforeinput', 'input']) {
          // Each binding tests the event target before handling the edit.
          // Count callbacks without retaining the registered functions.
          let reads = 0
          const event = new InputEvent(type, { bubbles: true })
          Object.defineProperty(event, 'target', {
            get() {
              reads++
              return root
            },
          })
          root.dispatchEvent(event)
          result.push(reads)
        }
      }
      return result
    }
    const base = counts()
    const fields = []
    window.retainedInputs = () => fields.filter((ref) => ref.deref()).length
    let cycles = 0
    for (const id of ['committed', 'delayed']) {
      for (const reverse of [false, true]) {
        for (let i = 1; i <= 128; i++) {
          const dispose = window.startEditor()
          const field = document.getElementById(id)
          fields.push(new WeakRef(field))
          const first = reverse ? shadow : main
          const second = reverse ? main : shadow
          if (reverse) first.append(field)
          field.focus()
          if (!field.matches(':focus')) throw Error('Initial focus failed')
          second.append(field)
          field.focus()
          if (!field.matches(':focus')) throw Error('Transferred focus failed')
          dispose()
          field.remove()
          cycles++
          if (i % 32 === 0) {
            await new Promise((resolve) => requestAnimationFrame(resolve))
            const after = counts()
            if (
              after.some((n, j) => n !== base[j]) ||
              main.childElementCount ||
              shadow.childElementCount
            )
              return { id, reverse, cycles, base, after }
          }
        }
      }
    }
    host.remove()
    delete window.editor
    return { cycles }
  })
  assert.deepEqual(result, { cycles: 512 })
  if (page.context().browser().browserType().name() === 'chromium') {
    const session = await page.context().newCDPSession(page)
    try {
      await session.send('HeapProfiler.collectGarbage')
      const retained = await page.evaluate(() => window.retainedInputs())
      assert.equal(retained, 0, 'Released inputs should be collectible after root transfer')
    } finally {
      await session.detach()
    }
  }
  await page.evaluate(() => delete window.retainedInputs)
}
