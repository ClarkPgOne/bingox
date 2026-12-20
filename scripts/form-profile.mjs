// Measure the installed runtime. Instrumented work counts and timings use separate forms.
// Every run includes the candidate. An optional trusted local baseline runs in both orders.
import { launchPinned } from './pinned-browsers.mjs'
import { buildSync } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'
import { join, resolve } from 'node:path'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import assert from 'node:assert/strict'

const { values } = parseArgs({
  options: {
    baseline: { type: 'string', multiple: true },
    smoke: { type: 'boolean' },
    samples: { type: 'string' },
  },
})
const count = values.smoke ? 1 : Number(values.samples ?? 20)
assert(Number.isSafeInteger(count) && count > 0)
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const archives = (values.baseline ?? []).map((path) => ({ path: resolve(path) }))
archives.push({
  version,
  path: resolve('dist/development/npm', version, 'bingox-' + version + '.tgz'),
})

const fixture = `
import {createRoot,signal,effect,nextTick} from 'bingox'
import {createForm,formElement,smartInput} from 'bingox/forms'

function assert(ok,label) { if (!ok) throw Error(label) }
function mountCase(size,mode,metrics) {
  const names = Array.from({length:size},(_,i)=>'field'+i)
  const model = Object.fromEntries(names.map(name=>[name,signal('')]))
  const form = document.createElement('form')
  form.id='order'
  form.innerHTML=names.map(name=>'<input name="'+name+'">').join('')
  document.body.append(form)
  if (metrics) {
    // Count actual scans even when the runtime calls the native getter directly.
    const getter=Object.getOwnPropertyDescriptor(HTMLFormElement.prototype,'elements').get
    const collection=getter.call(form)
    const iterator=collection[Symbol.iterator]
    Object.defineProperty(collection,Symbol.iterator,{value:function*(){
      metrics.iterations++
      for (const control of iterator.call(this)) {
        metrics.iteratorVisits++
        yield control
      }
    }})
  }
  const inputs=form.querySelectorAll('input')
  const input=inputs[0]
  let state, observed
  const dispose=createRoot(stop=>{
    state=createForm(()=>{
      if (metrics) metrics.modelReads++
      return Object.fromEntries(names.map(name=>[name,model[name].value]))
    },saved=>{for(const name of names) model[name].value=saved[name]})
    if(mode==='mixed') {
      for(let i=0;i<size;i+=10) {
        const props=smartInput({'bind:value':model[names[i]]},'value',null,false)
        formElement(inputs[i],props,[])
      }
    } else input.addEventListener('input',()=>{model.field0.value=input.value})
    state.ref(form)
    effect(()=>{
      if (metrics) metrics.statusEffects++
      observed=mode==='dirty'?[state.dirty]:[state.dirty,state.valid,state.pending,Object.keys(state.errors).length,state.edited.length]
    })
    return stop
  })
  return {
    edit(value) {
      input.value=value
      input.dispatchEvent(new Event('input',{bubbles:true}))
    },
    verify(value) {
      assert(model.field0.value===value,'model must match input')
      assert(JSON.stringify(observed)===(mode==='dirty'?'[true]':'[true,true,false,0,1]'),'unexpected form status')
    },
    checkNative() {
      // No tick or input event between these property writes and reads.
      const target=inputs[size-1], key=target.name
      target.required=true
      assert(!state.valid && state.errors[key]===target.validationMessage,'required')
      target.value='ok'
      assert(state.valid && !state.errors[key],'synchronous DOM value')
      target.setCustomValidity('Unavailable')
      assert(!state.valid && state.errors[key]==='Unavailable','custom validity')
      target.setCustomValidity('')
      assert(state.valid && !state.errors[key],'clear custom validity')
      target.value=''
      target.setAttribute('form','another')
      assert(state.valid && !state.errors[key],'owner removed')
      target.removeAttribute('form')
      assert(!state.valid && !!state.errors[key],'owner restored')
      target.remove()
      assert(state.valid && !state.errors[key],'node removed')
    },
    close(){dispose();form.remove()}
  }
}

const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(performance.now())))
window.work=async ([size,mode])=>{
  const metrics={}
  const instance=mountCase(size,mode,metrics)
  try {
    await nextTick()
    await frame()
    Object.assign(metrics,{iteratorVisits:0,iterations:0,modelReads:0,statusEffects:0})
    instance.edit('updated')
    await nextTick()
    await frame()
    instance.verify('updated')
    const result={...metrics}
    instance.checkNative()
    return result
  } finally { instance.close() }
}

window.measure=async ([size,mode,count,warmup])=>{
  const instance=mountCase(size,mode)
  const settle=[], raf=[]
  try {
    await nextTick()
    await frame()
    // Start immediately after a frame, with one synthetic edit per frame.
    for(let i=0;i<count+warmup;i++){
      const value='x'+String(i).padStart(6,'0')
      const start=performance.now()
      instance.edit(value)
      await nextTick()
      const end=performance.now()
      const next=await frame()
      if(i>=warmup){settle.push(end-start);raf.push(next-start)}
      instance.verify(value)
    }
    return {settle,raf}
  } finally { instance.close() }
}

window.churn=async ([size,cycles])=>{
  for(let i=0;i<cycles;i++){
    const instance=mountCase(size,'mixed')
    try {
      instance.edit('changed')
      await nextTick()
      instance.verify('changed')
    } finally {instance.close()}
    await nextTick()
  }
  await frame()
  assert(!document.querySelector('form'),'mounted form after disposal')
}
`

function prepare({ path, version }, dir) {
  const bytes = readFileSync(path)
  const hash = createHash('sha256').update(bytes).digest('hex')
  const root = mkdtempSync(join(dir, 'runtime-'))
  execFileSync('tar', ['-xzf', '-', '-C', root], { input: bytes })
  const pkg = join(root, 'package')
  const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  assert.equal(manifest.name, 'bingox')
  if (version) assert.equal(manifest.version, version)
  const code = buildSync({
    stdin: { contents: fixture, resolveDir: process.cwd() },
    bundle: true,
    format: 'iife',
    minify: true,
    write: false,
    platform: 'browser',
    target: 'es2022',
    alias: { bingox: pkg },
  }).outputFiles[0].text
  return { code, version: manifest.version, sha256: hash }
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const n = sorted.length
  return {
    median: (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2,
    p95: sorted[Math.ceil(n * 0.95) - 1],
    values,
  }
}

async function memory(page, size, cycles) {
  const session = await page.context().newCDPSession(page)
  async function sample() {
    await session.send('HeapProfiler.collectGarbage')
    const { usedSize } = await session.send('Runtime.getHeapUsage')
    const { nodes, jsEventListeners, documents } = await session.send('Memory.getDOMCounters')
    return { usedBytes: usedSize, nodes, jsEventListeners, documents }
  }
  try {
    await page.evaluate((pair) => window.churn(pair), [size, 3])
    const before = await sample()
    await page.evaluate((pair) => window.churn(pair), [size, cycles])
    const after = await sample()
    // This experimental CDP method is optional. All DOM nodes above include attached nodes.
    let detachedRoots = null
    try {
      await session.send('DOM.enable')
      await session.send('DOM.getDocument', { depth: 0 })
      detachedRoots = (await session.send('DOM.getDetachedDomNodes')).detachedNodes.length
    } catch {}
    return {
      size,
      cycles,
      before,
      after,
      heapDeltaBytes: after.usedBytes - before.usedBytes,
      detachedRoots,
    }
  } finally {
    await session.detach()
  }
}

const temp = mkdtempSync(join(tmpdir(), 'bx-forms-'))
try {
  const bundles = archives.map((archive) => prepare(archive, temp))
  const engines = values.smoke ? { chromium } : { chromium, firefox, webkit }
  for (const [engine, launcher] of Object.entries(engines)) {
    const browser = await launchPinned(launcher)
    try {
      const rounds =
        values.smoke || bundles.length === 1 ? [bundles] : [bundles, [...bundles].reverse()]
      for (const [round, order] of rounds.entries()) {
        for (const { version, sha256, code } of order) {
          const info = {
            engine,
            browser: browser.version(),
            version,
            sha256,
            round: round + 1,
            smoke: !!values.smoke,
          }
          const page = await browser.newPage()
          try {
            const errors = []
            page.on('pageerror', (e) => errors.push(e.message))
            await page.addScriptTag({ content: code })
            for (const size of values.smoke ? [50] : [50, 1000]) {
              for (const mode of ['dirty', 'status', 'mixed']) {
                const work = await page.evaluate((args) => window.work(args), [size, mode])
                const warmup = values.smoke ? 1 : 5
                const { settle, raf } = await page.evaluate(
                  (args) => window.measure(args),
                  [size, mode, count, warmup],
                )
                assert.deepEqual(errors, [])
                console.log(
                  JSON.stringify({
                    ...info,
                    size,
                    mode,
                    count,
                    warmup,
                    work,
                    nativeChecks: true,
                    settleMs: stats(settle),
                    inputToNextRafMs: stats(raf),
                  }),
                )
              }
            }
            if (engine === 'chromium') {
              const report = await memory(page, values.smoke ? 50 : 1000, values.smoke ? 1 : 25)
              assert.deepEqual(errors, [])
              console.log(JSON.stringify({ ...info, mode: 'heap', ...report }))
            }
          } finally {
            await page.close()
          }
        }
      }
    } finally {
      await browser.close()
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true })
}
