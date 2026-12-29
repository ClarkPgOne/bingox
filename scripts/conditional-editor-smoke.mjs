// Reproduce an Admin editor that replaces the draft object on every keystroke. The branch
// remains selected, so the browser must retain its input, focus and selection.
import assert from 'node:assert/strict'
import { chromium, firefox, webkit } from 'playwright'
import { componentFixture } from './component-fixture.mjs'
import { launchPinned } from './pinned-browsers.mjs'

const fixture = componentFixture(
  'member-editor.tsx',
  `
    import { computed, signal, nextTick, onCleanup } from 'bingox'
    const draft = signal({ name: '' })
    const open = computed(() => !!draft.value)
    const events = []
    function Field(p) {
      events.push('mount')
      onCleanup(() => events.push('dispose'))
      return <input value={p.name} onInput={e => draft.value = { name: e.currentTarget.value }}/>
    }
    function Dialog(p) {
      return <aside>{p.children}</aside>
    }
    function App() {
      window.edit = { draft, nextTick, events }
      return <section>
        <Dialog>{draft.value && <Dialog>
          <Field name={draft.value.name}/>
          {!!draft.value.name.length && <b>{draft.value.name}</b>}
          {draft.value.name.length > 3 ? <i>long</i> : null}
        </Dialog>}</Dialog>
        {open.value && <Field name={draft.value.name}/>}
      </section>
    }
  `,
)
const html = await fixture(
  { server: true },
  `
  import {renderToString} from 'bingox/server'
  document.querySelector('main').innerHTML = renderToString(App)
  window.serverNodes = [...document.querySelectorAll('input')]
`,
)
const boot = [
  await fixture({}, "import {mount} from 'bingox'; window.stopApp = mount(App,'main')"),
  await fixture(
    { hydrate: true },
    "import {hydrate} from 'bingox/hydrate'; window.stopApp = hydrate(App,'main')",
  ),
]
for (const engine of [chromium, firefox, webkit]) {
  const browser = await launchPinned(engine)
  try {
    for (const [hydrate, script] of boot.entries()) {
      const page = await browser.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.setContent('<!doctype html><main></main>')
      if (hydrate) await page.addScriptTag({ content: html })
      await page.addScriptTag({ content: script })
      assert.deepEqual(errors, [])
      const inputs = page.locator('input')
      assert.equal(await inputs.count(), 2)
      for (const index of [0, 1]) {
        const input = inputs.nth(index)
        const node = await input.elementHandle()
        if (hydrate) assert.ok(await node.evaluate((el, i) => el === window.serverNodes[i], index))
        await input.focus()
        await input.selectText()
        const name = index ? 'BingoX' : 'Alice'
        await page.keyboard.type(name)
        assert.deepEqual(
          await node.evaluate(async (el) => {
            await window.edit.nextTick()
            return [
              el.isConnected,
              el === document.activeElement,
              el.selectionStart,
              window.edit.draft.value.name,
              ...Array.from(document.querySelectorAll('input'), (i) => i.value),
            ]
          }),
          [true, true, name.length, name, name, name],
        )
        assert.equal(await page.locator('b').textContent(), name)
        assert.equal(await page.locator('i').count(), 1)
        await input.selectText()
        await page.keyboard.press('Backspace')
        await page.evaluate(() => window.edit.nextTick())
        assert.equal(await page.locator('b, i').count(), 0)
        assert.ok(await node.evaluate((el) => el === document.activeElement))
      }
      const lifecycle = await page.evaluate(async () => {
        const { draft, nextTick, events } = window.edit
        draft.value = null
        await nextTick()
        const closed = document.querySelectorAll('input').length
        draft.value = { name: 'New' }
        await nextTick()
        const value = document.querySelector('input').value
        window.stopApp()
        return { closed, value, events }
      })
      assert.deepEqual(lifecycle, {
        closed: 0,
        value: 'New',
        events: ['mount', 'mount', 'dispose', 'dispose', 'mount', 'mount', 'dispose', 'dispose'],
      })
      assert.deepEqual(errors, [])
      console.log(engine.name(), hydrate ? 'hydration' : 'mount', 'conditional editor passed')
      await page.close()
    }
  } finally {
    await browser.close()
  }
}
