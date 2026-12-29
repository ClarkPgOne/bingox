import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { compile } from '@bingox/compiler'
import { chromium, firefox, webkit } from 'playwright'
import { launchPinned } from './pinned-browsers.mjs'

const source = `
  import { onMounted, Transition, TransitionGroup } from 'bingox/components'
  import { flushSync, onCleanup } from 'bingox'
  function Box() {
    let box!: HTMLDivElement
    let color = 'red'
    onMounted(() => {
      window.measures.push([box.isConnected,box.offsetWidth,box.getAnimations().length])
      box.style.transform='translateX(100px)'
      box.style.opacity='0.5'
      box.style.setProperty('--progress','0.8')
    })
    onCleanup(() => window.cleanups++)
    return <div class="box" style={{color}} ref={el=>{box=el;window.early=el.isConnected;flushSync()}}
      onPointerMove={e=>{window.pointer=e.pointerId}}
      onAnimationStart={e=>{window.started=e.animationName}}
      onTransitionEnd={e=>{window.ended=e.propertyName}}
      onClick={()=>{color='blue'}} />
  }
  function SingleFragment() {
    return <Transition show={true}><><span>A</span></></Transition>
  }
  function GroupFragment() {
    return <TransitionGroup each={[1]} by={id=>id}>
      {()=><><span>A</span><span>B</span></>}
    </TransitionGroup>
  }
  function checkRoots(render) {
    return [SingleFragment,GroupFragment].map(view => {
      const host=document.createElement('div')
      host.innerHTML='<span>A</span><span>B</span>'
      try {
        render(view,host)
        return 'accepted'
      } catch (error) {
        return error.message
      }
    })
  }
  function App() {
    let show = true
    let rows = [1,2,3]
    return <section>
      <button onClick={()=>{show=!show}}>Toggle</button>
      <button onClick={()=>{rows=[3,2,1]}}>Sort</button>
      <button onClick={()=>{rows=[3,1]}}>Delete</button>
      <Transition show={show} duration={180}><Box/></Transition>
      <ul><TransitionGroup each={rows} by={id=>id} move duration={180}>
        {(row,index)=><li>{row()}-{index()}</li>}
      </TransitionGroup></ul>
    </section>
  }
`
async function bundle(options, entry) {
  const { outputFiles } = await build({
    stdin: {
      contents: compile(source, { ...options, filename: 'motion.tsx' }).code + '\n' + entry,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: 'iife',
    target: 'es2022',
    write: false,
  })
  return outputFiles[0].text
}
const direct = await bundle(
  {},
  `
  import {mount} from 'bingox'
  window.badRoots=checkRoots(mount)
  window.stopApp=mount(App,'main')
`,
)
const server = await bundle(
  { server: true },
  `
  import {renderToString} from 'bingox/server'
  window.badRoots=checkRoots(view=>renderToString(view))
  document.querySelector('main').innerHTML=renderToString(App,{keyed:true})
`,
)
const client = await bundle(
  { hydrate: true },
  `
  import {hydrate} from 'bingox/hydrate'
  window.badRoots=checkRoots(hydrate)
  window.stopApp=hydrate(App,'main',{keyed:true})
`,
)
const rejectedRoots = Array(2).fill('BingoX: a transition needs one root element')
for (const engine of [chromium, firefox, webkit]) {
  const browser = await launchPinned(engine)
  try {
    for (const hydrating of [false, true]) {
      const page = await browser.newPage({ reducedMotion: 'no-preference' })
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.setDefaultTimeout(4000)
      await page.setContent(`<!doctype html><style>
        .box {width:120px;height:18px;animation:pulse 1s infinite}
        @keyframes pulse {from {outline-width:1px} to {outline-width:2px}}
      </style><main></main><script>window.measures=[];window.cleanups=0</script>`)
      if (hydrating) {
        await page.addScriptTag({ content: server })
        assert.deepEqual(await page.evaluate(() => window.badRoots), rejectedRoots)
        await page.evaluate(() => {
          window.serverBox = document.querySelector('.box')
          window.lastRow = document.querySelector('li:last-child')
          window.cleanups = 0
        })
        assert.deepEqual(await page.evaluate(() => window.measures), [])
      }
      await page.addScriptTag({ content: hydrating ? client : direct })
      assert.deepEqual(errors, [])
      assert.deepEqual(await page.evaluate(() => window.badRoots), rejectedRoots)
      assert.deepEqual(await page.evaluate(() => window.measures), [[true, 120, 1]])
      assert.equal(await page.evaluate(() => window.early), hydrating)
      if (hydrating)
        assert.equal(
          await page.evaluate(
            () =>
              window.serverBox === document.querySelector('.box') &&
              window.lastRow === document.querySelector('li:last-child'),
          ),
          true,
        )
      assert.deepEqual(
        await page.evaluate(async () => {
          const el = document.querySelector('.box')
          el.dispatchEvent(new PointerEvent('pointermove', { pointerId: 37 }))
          el.dispatchEvent(new AnimationEvent('animationstart', { animationName: 'pulse' }))
          el.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'width' }))
          el.click()
          await Promise.resolve()
          return [
            el.style.color,
            el.style.transform,
            el.style.opacity,
            el.style.getPropertyValue('--progress'),
            window.pointer,
            window.started,
            window.ended,
          ]
        }),
        ['blue', 'translateX(100px)', '0.5', '0.8', 37, 'pulse', 'width'],
      )
      assert.deepEqual(
        await page.evaluate(async () => {
          const last = document.querySelector('li:last-child')
          document.querySelectorAll('button')[1].click()
          await Promise.resolve()
          await Promise.resolve()
          return [
            last === document.querySelector('li'),
            last.textContent,
            last.getAnimations().length,
          ]
        }),
        [true, '3-0', 1],
      )
      assert.deepEqual(
        await page.evaluate(async () => {
          const box = document.querySelector('.box')
          const buttons = document.querySelectorAll('button')
          buttons[0].click()
          buttons[2].click()
          await Promise.resolve()
          return [
            box.isConnected,
            box.hasAttribute('inert'),
            box.getAnimations().length,
            document.querySelectorAll('li').length,
            window.cleanups,
          ]
        }),
        [true, true, 2, 3, 0],
      )
      await page.waitForFunction(
        () => !document.querySelector('.box') && document.querySelectorAll('li').length === 2,
      )
      assert.deepEqual(await page.locator('li').allTextContents(), ['3-0', '1-1'])
      assert.equal(await page.evaluate(() => window.cleanups), 1)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      assert.deepEqual(
        await page.evaluate(async () => {
          document.querySelector('button').click()
          await Promise.resolve()
          const box = document.querySelector('.box')
          const count = box.getAnimations().length
          document.querySelector('button').click()
          await Promise.resolve()
          window.stopApp()
          return [count, box.isConnected, window.cleanups]
        }),
        [1, false, 2],
      )
      assert.deepEqual(errors, [])
      await page.close()
      console.log(engine.name(), hydrating ? 'hydration' : 'mount', 'motion passed')
    }
  } finally {
    await browser.close()
  }
}
