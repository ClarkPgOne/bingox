// Measure the installed runtime. Instrumented work counts and timings use separate forms.
// Every run includes the candidate. An optional trusted local baseline runs in both orders.
import { launchPinned } from './pinned-browsers.mjs'
import { collectPairs } from './performance.mjs'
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
    batch: { type: 'string', default: '1' },
    browser: { type: 'string' },
    'invalid-last': { type: 'boolean' },
    'large-only': { type: 'boolean' },
    control: { type: 'boolean' },
    unrelated: { type: 'string', default: '0' },
    anonymous: { type: 'boolean' },
    select: { type: 'string' },
    'dirty-pairs': { type: 'string' },
  },
})
const count = values.smoke ? 1 : Number(values.samples ?? 20)
assert(Number.isSafeInteger(count) && count > 0)
const batch = Number(values.batch)
assert(Number.isSafeInteger(batch) && batch > 0, 'Batch must be a positive integer')
const invalidLast = !!values['invalid-last']
const unrelated = Number(values.unrelated)
assert(
  Number.isSafeInteger(unrelated) && unrelated >= 0,
  'Unrelated count must be a nonnegative integer',
)
const anonymous = !!values.anonymous
const dirtyPairs = Number(values['dirty-pairs'] ?? 0)
if (values['dirty-pairs'] !== undefined) {
  assert(values.control && values['large-only'], 'Dirty pairs require --control and --large-only')
  assert(
    Number.isInteger(dirtyPairs) && dirtyPairs >= 12 && dirtyPairs <= 200 && dirtyPairs % 4 === 0,
    'Use 12 to 200 dirty pairs in complete groups of four',
  )
}
const select = values.select ?? 'none'
assert(['none', 'internal', 'external'].includes(select), 'Unknown select placement')
assert(!anonymous || select !== 'external', 'An external select needs a form ID')
if (values.control) {
  assert.equal(values.baseline?.length, 1, 'A same-build control requires exactly one baseline')
  assert(!values.smoke, 'Control comparisons require both run orders')
}
const engines = { chromium, firefox, webkit }
const names = values.browser ? [values.browser] : values.smoke ? ['chromium'] : Object.keys(engines)
assert(
  names.every((name) => Object.hasOwn(engines, name)),
  'Unknown browser',
)
const sizes = values['large-only'] ? [1000] : values.smoke ? [50] : [50, 1000]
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
const invalidLast = ${invalidLast}
const placement = ${JSON.stringify(select)}
const neighborHTML=Array.from({length:${unrelated}},(_,i)=>
  (i+1)%20===0
    ? '<select required name="other'+i+'"><option value="">Choose</option></select>'
    : '<input required name="other'+i+'">'
).join('')
function mountCase(size,mode,metrics,position) {
  const names = Array.from({length:size},(_,i)=>'field'+i)
  const model = Object.fromEntries(names.map(name=>[name,signal('')]))
  const form = document.createElement('form')
  if (!${anonymous}) form.id='order'
  let neighbor
  if (neighborHTML) {
    neighbor=document.createElement('form')
    neighbor.innerHTML=neighborHTML
    document.body.append(neighbor)
  }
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
  const last=inputs[size-1]
  const input=position==='last'?last:inputs[0]
  const field=model[input.name]
  let choice
  if (placement !== 'none') {
    // Keep the original indices for the smart bindings at every tenth field.
    const slot=inputs[Math.floor(size/2)+1]
    choice=document.createElement('select')
    choice.name=slot.name
    choice.required=true
    choice.append(new Option('Ready','ready'))
    model[choice.name].value=choice.value
    if (placement === 'external') {
      slot.remove()
      choice.setAttribute('form',form.id)
      form.after(choice)
    } else slot.replaceWith(choice)
    assert(choice.form===form && form.elements.length===size,'select ownership or field count')
  }
  if(invalidLast)last.required=true
  let invalidEvents=0
  form.addEventListener('invalid',()=>invalidEvents++,true)
  if (placement==='external') choice.addEventListener('invalid',()=>invalidEvents++)
  let state, observed, observedValue, updates=0
  const dispose=createRoot(stop=>{
    state=createForm(()=>{
      if (metrics) metrics.modelReads++
      const snapshot=Object.fromEntries(names.map(name=>[name,model[name].value]))
      if(position)observedValue=snapshot[input.name]
      return snapshot
    },saved=>{for(const name of names) model[name].value=saved[name]})
    if(mode==='mixed') {
      for(let i=0;i<size;i+=10) {
        const props=smartInput({'bind:value':model[names[i]]},'value',null,false)
        formElement(inputs[i],props,[])
      }
    } else input.addEventListener('input',()=>{field.value=input.value})
    state.ref(form)
    effect(()=>{
      if (metrics) metrics.statusEffects++
      if (position) updates++
      observed=mode==='dirty'?[state.dirty]:[state.dirty,state.valid,state.pending,Object.keys(state.errors).length,state.edited.length]
    })
    return stop
  })
  return {
    form,
    edit(value) {
      input.value=value
      input.dispatchEvent(new Event('input',{bubbles:true}))
    },
    verify(value,expectedUpdates) {
      assert(field.value===value,'model must match input')
      if(position){
        // Verify the snapshot without subscribing the status effect to a second signal.
        assert(observedValue===value,'stale dirty snapshot')
        if(expectedUpdates!==undefined)assert(updates===expectedUpdates,'missing or duplicate dirty update')
        updates=0
      }
      const dirty=value!==''
      const expected=mode==='dirty'?[dirty]:[dirty,!invalidLast,false,Number(invalidLast),Number(dirty)]
      assert(JSON.stringify(observed)===JSON.stringify(expected),'unexpected form status')
      assert(!invalidEvents,'reading form status dispatched invalid')
    },
    checkNative() {
      // No tick or input event between these property writes and reads.
      const target=inputs[size-1], key=target.name
      if(invalidLast)assert(state.errors[key]===target.validationMessage,'wrong error name')
      target.required=true
      assert(!state.valid && state.errors[key]===target.validationMessage,'required')
      target.value='ok'
      assert(state.valid && !state.errors[key],'synchronous DOM value')
      target.setCustomValidity('Unavailable')
      assert(!state.valid && state.errors[key]==='Unavailable','custom validity')
      target.setCustomValidity('')
      assert(state.valid && !state.errors[key],'clear custom validity')
      if (choice) {
        choice.options[0].value=''
        assert(!state.valid && !choice.validity.valid && state.errors[choice.name]===choice.validationMessage,'invalid option')
        choice.options[0].value='ready'
        assert(state.valid && choice.validity.valid && !state.errors[choice.name],'restored option')
      }
      target.value=''
      target.setAttribute('form','another')
      assert(state.valid && !state.errors[key],'owner removed')
      target.removeAttribute('form')
      assert(!state.valid && !!state.errors[key],'owner restored')
      target.remove()
      assert(state.valid && !state.errors[key],'node removed')
      assert(!invalidEvents,'reading native status dispatched invalid')
    },
    close(){dispose();form.remove();choice?.remove();neighbor?.remove()}
  }
}

const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(performance.now())))
window.work=async ([size,mode,position])=>{
  const empty=()=>({
    iteratorVisits:0,iterations:0,modelReads:0,statusEffects:0,
    treeQueries:0,treeMatches:0,formQueries:0,formMatches:0,
    selectCollectionReads:0
  })
  const metrics=empty()
  const instance=mountCase(size,mode,metrics,position)
  const restore=[]
  try {
    await nextTick()
    await frame()
    // Count query results separately from JS iteration over form.elements.
    for(const prototype of [Document.prototype,Element.prototype]){
      const original=prototype.querySelectorAll
      prototype.querySelectorAll=function(selector){
        const matches=original.call(this,selector)
        if(instance.form.contains(this)){
          metrics.formQueries++
          metrics.formMatches+=matches.length
        }else{
          metrics.treeQueries++
          metrics.treeMatches+=matches.length
        }
        return matches
      }
      restore.push(()=>{prototype.querySelectorAll=original})
    }
    // Avoid reading length here. Materializing the live collection would
    // change the work required to answer an existence check.
    const tags=Document.prototype.getElementsByTagName
    Document.prototype.getElementsByTagName=function(tag){
      if(tag==='select')metrics.selectCollectionReads++
      return tags.call(this,tag)
    }
    restore.push(()=>{Document.prototype.getElementsByTagName=tags})
    Object.assign(metrics,empty())
    instance.edit('updated')
    await nextTick()
    await frame()
    instance.verify('updated')
    const result={...metrics}
    Object.assign(metrics,empty())
    instance.edit('again')
    await nextTick()
    await frame()
    instance.verify('again')
    result.repeat={...metrics}
    if(position){
      instance.edit('')
      await nextTick()
      instance.verify('',1)
    }
    instance.checkNative()
    return result
  } finally {
    for(const reset of restore)reset()
    instance.close()
  }
}

window.measure=async ([size,mode,count,warmup,batch,position])=>{
  const instance=mountCase(size,mode,undefined,position)
  const settle=[], raf=[]
  try {
    await nextTick()
    if(position){
      // Equal warm-up work for a single edit and a long throughput batch.
      instance.verify('')
      for(let i=0;i<warmup;i++){
        instance.edit('w'+String(i).padStart(6,'0'))
        await nextTick()
      }
      instance.verify('w'+String(warmup-1).padStart(6,'0'),warmup)
      warmup=0
    }
    await frame()
    // Start immediately after a frame, with a separate reactive flush for each edit in a batch.
    for(let i=0;i<count+warmup;i++){
      const values=Array.from({length:batch},(_,j)=>'x'+String(i*batch+j).padStart(6,'0'))
      const start=performance.now()
      for(const value of values){
        instance.edit(value)
        await nextTick()
      }
      const end=performance.now()
      const next=await frame()
      if(i>=warmup){settle.push((end-start)/batch);raf.push(next-start)}
      instance.verify(values[batch-1],batch)
    }
    // A repeated truthy status alone cannot detect a missing subscription.
    instance.edit('')
    await nextTick()
    instance.verify('',1)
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
  assert(!document.querySelector('form,select'),'mounted form or select after disposal')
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

// Never patch DOM prototypes in a timed document. Each A/B and A/A observation
// gets its own clean page and a separate instrumented check of the same build.
async function dirtyComparison(browser, engine, bundles) {
  const size = 1000,
    mode = 'dirty',
    warmup = 64
  await collectPairs(
    ['first', 'last'],
    dirtyPairs,
    async ({ scene: position, trial, control, slot }) => {
      const index = (control ? 2 : 0) + Number(slot === 'current')
      const { version, sha256, code, role } = bundles[index]
      async function onPage(run) {
        const page = await browser.newPage()
        try {
          const errors = []
          page.on('pageerror', (error) => errors.push(error.message))
          await page.addScriptTag({ content: code })
          const result = await run(page)
          assert.deepEqual(errors, [])
          return result
        } finally {
          await page.close()
        }
      }
      const { settle, raf } = await onPage((page) =>
        page.evaluate((args) => window.measure(args), [size, mode, count, warmup, batch, position]),
      )
      const work = await onPage((page) =>
        page.evaluate((args) => window.work(args), [size, mode, position]),
      )
      console.log(
        JSON.stringify({
          engine,
          browser: browser.version(),
          version,
          sha256,
          role,
          invalidLast,
          unrelated,
          anonymous,
          select,
          round: trial + 1,
          dirtyPairs,
          position,
          smoke: false,
          size,
          mode,
          count,
          batch,
          warmup,
          warmupUnit: 'edits',
          work,
          nativeChecks: true,
          settleMs: stats(settle),
          ...(batch === 1 ? { inputToNextRafMs: stats(raf) } : { batchToNextRafMs: stats(raf) }),
        }),
      )
      return settle.reduce((a, b) => a + b, 0) / count
    },
  )
}

const temp = mkdtempSync(join(tmpdir(), 'bx-forms-'))
try {
  const bundles = archives.map((archive, i) => ({
    ...prepare(archive, temp),
    role: i === archives.length - 1 ? 'candidate' : 'baseline',
  }))
  // Each copy runs in a fresh page. Reverse all four slots in the second round.
  if (values.control)
    bundles.push({ ...bundles[0], role: 'copy-a' }, { ...bundles[0], role: 'copy-b' })
  for (const engine of names) {
    const browser = await launchPinned(engines[engine])
    try {
      if (dirtyPairs) {
        await dirtyComparison(browser, engine, bundles)
        continue
      }
      const rounds =
        values.smoke || bundles.length === 1 ? [bundles] : [bundles, [...bundles].reverse()]
      for (const [round, order] of rounds.entries()) {
        for (const { version, sha256, code, role } of order) {
          const info = {
            engine,
            browser: browser.version(),
            version,
            sha256,
            role,
            invalidLast,
            unrelated,
            anonymous,
            select,
            round: round + 1,
            smoke: !!values.smoke,
          }
          const page = await browser.newPage()
          try {
            const errors = []
            page.on('pageerror', (e) => errors.push(e.message))
            await page.addScriptTag({ content: code })
            for (const size of sizes) {
              for (const mode of ['dirty', 'status', 'mixed']) {
                const work = await page.evaluate((args) => window.work(args), [size, mode])
                const warmup = values.smoke ? 1 : 5
                const { settle, raf } = await page.evaluate(
                  (args) => window.measure(args),
                  [size, mode, count, warmup, batch],
                )
                assert.deepEqual(errors, [])
                console.log(
                  JSON.stringify({
                    ...info,
                    size,
                    mode,
                    count,
                    batch,
                    warmup,
                    work,
                    nativeChecks: true,
                    settleMs: stats(settle),
                    // The frame callback follows the full burst, not each edit.
                    ...(batch === 1
                      ? { inputToNextRafMs: stats(raf) }
                      : { batchToNextRafMs: stats(raf) }),
                  }),
                )
              }
            }
            if (engine === 'chromium') {
              const report = await memory(page, sizes.at(-1), values.smoke ? 1 : 25)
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
