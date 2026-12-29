import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compile } from '@bingox/compiler'
import { build } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'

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
const label = 'Save " data-extra="unexpected"><i>&'
const source = `
  function Button({ variant, loading, children, ...attrs }) {
    return <button style={{color:'orange'}} {...attrs} class={variant}
      disabled={loading} aria-busy={loading}>{children}</button>
  }
  function Wrapper({children, ...attrs}) {
    return <Button {...attrs}>{children}</Button>
  }
  function App() {
    let step = 0
    let busy = false
    window.change = value => {step=value}
    window.loading = value => {busy=value}
    const defaults = {
      type:'button', class:'fallback', disabled:true, style:{backgroundColor:'red'},
      onClick:()=>window.hits.push('superseded')
    }
    const first = () => window.hits.push('first')
    const next = event => window.hits.push(event.currentTarget.getAttribute('aria-label'))
    return <Wrapper {...defaults} {...{
      'aria-label': step ? 'Updated' : ${JSON.stringify(label)},
      'aria-pressed': step > 0, 'data-ready': step > 0,
      title: step ? undefined : 'initial',
      onClick: step === 0 ? first : step === 1 ? undefined : next,
      style: step ? {color:'blue'} : {color:'red',opacity:'0.5'}
    }} loading={busy} variant={step ? 'accent' : 'plain'}>Save</Wrapper>
  }
  function Icon() {
    let size = 8
    window.resizeIcon = () => {size=16}
    return <svg {...{viewBox:'0 0 '+size+' '+size}}>
      <circle {...{r:size/2, 'stroke-width':2}}/>
    </svg>
  }
`

async function bundle(options, entry) {
  const file = 'forwarding.tsx'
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

const mount = await bundle(
  {},
  `
  import {mount} from 'bingox'
  window.dispose=mount(App,'main')
  window.disposeIcon=mount(Icon,'aside')
`,
)
const server = await bundle(
  { server: true },
  `
  import {renderToString} from 'bingox/server'
  document.querySelector('main').innerHTML=renderToString(App)
  window.claim=document.querySelector('button')
`,
)
const hydrate = await bundle(
  { hydrate: true },
  `
  import {hydrate} from 'bingox/hydrate'
  window.dispose=hydrate(App,'main')
`,
)

async function initial(page) {
  assert.deepEqual(
    await page.evaluate(() => {
      const el = document.querySelector('button')
      return [
        el === (window.claim ?? el),
        el.type,
        el.textContent,
        el.disabled,
        el.className,
        el.title,
        el.style.color,
        el.style.opacity,
        el.style.backgroundColor,
        el.getAttribute('aria-label'),
        el.getAttribute('aria-pressed'),
        el.getAttribute('aria-busy'),
        el.dataset.ready,
        el.hasAttribute('onclick'),
        el.hasAttribute('data-extra'),
        document.querySelectorAll('main i').length,
      ]
    }),
    [
      true,
      'button',
      'Save',
      false,
      'plain',
      'initial',
      'red',
      '0.5',
      '',
      label,
      'false',
      'false',
      'false',
      false,
      false,
      0,
    ],
  )
}

async function update(page) {
  const changes = await page.evaluate(async () => {
    const el = document.querySelector('button')
    el.click()
    window.loading(true)
    await Promise.resolve()
    window.change(1)
    await Promise.resolve()
    const busy = [
      el.disabled,
      el.getAttribute('aria-busy'),
      el.getAttribute('aria-label'),
      el.getAttribute('aria-pressed'),
      el.dataset.ready,
      el.hasAttribute('title'),
      el.className,
      el.style.color,
      el.style.opacity,
    ]
    window.loading(false)
    await Promise.resolve()
    el.click()
    window.change(2)
    await Promise.resolve()
    el.click()
    const live = [
      el === document.querySelector('button'),
      el.disabled,
      el.getAttribute('aria-busy'),
    ]
    window.dispose()
    el.dispatchEvent(new MouseEvent('click'))
    return { busy, live, hits: window.hits, connected: el.isConnected }
  })
  assert.deepEqual(changes, {
    busy: [true, 'true', 'Updated', 'true', 'true', false, 'accent', 'blue', ''],
    live: [true, false, 'false'],
    hits: ['first', 'Updated'],
    connected: false,
  })
}

for (const engine of [chromium, firefox, webkit]) {
  const browser = await launchPinned(engine)
  try {
    for (const hydrating of [false, true]) {
      const page = await browser.newPage()
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      await page.setContent(
        '<!doctype html><main></main><aside></aside><script>window.hits=[]</script>',
      )
      if (hydrating) {
        await page.addScriptTag({ content: server })
        assert.deepEqual(errors, [])
        await initial(page)
      }
      await page.addScriptTag({ content: hydrating ? hydrate : mount })
      assert.deepEqual(errors, [])
      await initial(page)
      await update(page)
      if (!hydrating) {
        assert.deepEqual(
          await page.evaluate(async () => {
            const svg = document.querySelector('svg')
            const circle = svg.firstElementChild
            const initial = svg.getAttribute('viewBox')
            window.resizeIcon()
            await Promise.resolve()
            window.disposeIcon()
            return [
              circle.namespaceURI,
              initial,
              svg.getAttribute('viewBox'),
              circle.getAttribute('r'),
              circle.getAttribute('stroke-width'),
            ]
          }),
          ['http://www.w3.org/2000/svg', '0 0 8 8', '0 0 16 16', '8', '2'],
        )
      }
      assert.deepEqual(errors, [])
      await page.close()
      console.log(engine.name(), hydrating ? 'hydration' : 'mount', 'forwarding passed')
    }
  } finally {
    await browser.close()
  }
}
