import assert from 'node:assert/strict'
import { chromium, firefox, webkit } from 'playwright'
import { componentFixture } from './component-fixture.mjs'
import { launchPinned } from './pinned-browsers.mjs'

const fixture = componentFixture(
  'identity.tsx',
  `
  import { derived, nextTick, onCleanup } from 'bingox'
  import { createElementRef, onDOMUpdate } from 'bingox/components'
  const stopped = []
  const mounted = []
  const events = []
  function Field(p) {
    const name = p.name
    let draft = ''
    mounted.push(name)
    onCleanup(() => stopped.push(name))
    const field = createElementRef()
    onDOMUpdate(() => field.current, (node, scope) => {
      if (node) scope.listen(node, 'change', () => events.push(p.title))
    })
    return <label>{p.title}<input name={name} ref={field} bind:value={draft}/></label>
  }
  function App() {
    let rows = [{id:1,text:'A'}, {id:2,text:'B'}, {id:3,text:'C'}]
    const open = derived(() => rows.length > 0)
    let revision = 0
    window.editor = {
      mounted, stopped, events, nextTick,
      shorten() { rows = [{id:1,text:'Fresh'},rows[1]] },
      move() { rows = [rows[1], rows[0]] },
      change() { revision++ },
      close() { rows = [] }
    }
    return <section>
      {rows.length > 0 && <Field name="guard" title={rows.length} />}
      {open ? <Field name="choice" title="edit" key={revision}/> : <p>closed</p>}
      {rows.map(item => <Field key={item.id} name={'row' + item.id} title={item.text}/>)}
    </section>
  }
`,
)

const html = await fixture(
  { server: true },
  `
  import {renderToString} from 'bingox/server'
  document.querySelector('main').innerHTML = renderToString(App)
  window.serverNodes = Array.from(document.querySelectorAll('input'))
`,
)
const boot = [
  await fixture({}, "import {mount} from 'bingox'; window.stopApp = mount(App, 'main')"),
  await fixture(
    { hydrate: true },
    "import {hydrate} from 'bingox/hydrate'; window.stopApp = hydrate(App, 'main')",
  ),
]

for (const engine of [chromium, firefox, webkit]) {
  const browser = await launchPinned(engine)
  try {
    for (const [index, code] of boot.entries()) {
      const page = await browser.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.setContent('<!doctype html><main></main>')
      if (index) await page.addScriptTag({ content: html })
      await page.addScriptTag({ content: code })
      assert.deepEqual(errors, [])
      const result = await page.evaluate(async () => {
        const app = window.editor
        const controls = () => Array.from(document.querySelectorAll('input'))
        const nodes = controls()
        const claimed =
          !window.serverNodes || window.serverNodes.every((node, i) => node === nodes[i])
        const [guard, choice, row] = nodes
        for (const input of nodes) {
          input.value = 'edited'
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
        guard.focus()
        guard.setSelectionRange(1, 4, 'backward')
        app.shorten()
        await app.nextTick()
        const first = controls()
        const retained =
          first.length === 4 &&
          first.every((node, i) => node === nodes[i] && node.value === 'edited')
        const focus = [
          document.activeElement === guard,
          guard.selectionStart,
          guard.selectionEnd,
          guard.selectionDirection,
        ]
        row.dispatchEvent(new Event('change'))
        row.focus()
        row.setSelectionRange(2, 3)
        app.move()
        await app.nextTick()
        const moved = [
          controls()[3] === row,
          document.activeElement === row,
          row.selectionStart,
          row.selectionEnd,
        ]
        app.change()
        await app.nextTick()
        const keyed =
          controls()[1] !== choice && controls()[1].value === '' && controls()[0] === guard
        app.close()
        await app.nextTick()
        const closed = document.querySelector('main').textContent
        window.stopApp()
        row.dispatchEvent(new Event('change'))
        return {
          claimed,
          retained,
          focus,
          moved,
          keyed,
          closed,
          events: app.events,
          mounted: app.mounted.sort(),
          stopped: app.stopped.sort(),
        }
      })
      const names = ['choice', 'choice', 'guard', 'row1', 'row2', 'row3']
      assert.deepEqual(result, {
        claimed: true,
        retained: true,
        focus: [true, 1, 4, 'backward'],
        moved: [true, true, 2, 3],
        keyed: true,
        closed: 'closed',
        events: ['Fresh'],
        mounted: names,
        stopped: names,
      })
      assert.deepEqual(errors, [])
      console.log(
        engine.name(),
        index ? 'hydration' : 'mount',
        'branch, selection, keyed map and cleanup passed',
      )
      await page.close()
    }
  } finally {
    await browser.close()
  }
}
