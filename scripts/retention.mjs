import assert from 'node:assert/strict'
import { setImmediate, setTimeout } from 'node:timers/promises'
import * as current from 'bingox'
import { createContext, onMounted, TransitionGroup } from 'bingox/components'
import { action } from 'bingox/async'
import { createRouter, createRouteCache, layout, route } from '@bingox/router'
import { defer, pipeToWritable, renderToStream, streamBoundary } from 'bingox/server'
import { groupBy, sumBy } from 'bingox/compute'
import * as before from '../benchmarks/complex/before-core.js'
import { reactive } from '@bingox/store'

if (!global.gc) throw Error('Run with node --expose-gc')
const count = 1000
const handles = []
function makeSample(api, kind) {
  const payload = { reads: 0 }
  const handle =
    kind === 'root'
      ? api.createRoot((dispose) => {
          payload.reads++
          return dispose
        })
      : api.effect(() => {
          payload.reads++
        })
  handle()
  // The application may keep calling old handles during repeat cleanup.
  handles.push(handle)
  return new WeakRef(payload)
}
// Keep only indexes across jobs. A successful deref() pins its target until the
// current job ends, even when no application reference remains.
function liveIndexes(refs) {
  const indexes = []
  for (let i = 0; i < refs.length; i++) {
    if (refs[i].deref() !== undefined) indexes.push(i)
  }
  return indexes
}

async function retained(refs, expected = 0) {
  for (let pass = 0; pass < 4; pass++) {
    await setImmediate()
    global.gc()
  }
  const first = liveIndexes(refs)
  if (first.length === expected) return first.length
  // V8 can keep transient roots during background compilation. Recheck the
  // same cohort in later jobs with full collections off the sampling stack.
  let live = first
  for (const delay of [10, 25, 50, 100]) {
    await setTimeout(delay)
    await global.gc({ type: 'major', execution: 'async' })
    live = liveIndexes(refs)
    if (live.length === expected) break
  }
  console.log('GC recheck', {
    initial: first.length,
    remaining: live.length,
    indexes: live.slice(0, 8),
  })
  return live.length
}
for (const [id, api] of Object.entries({ before, current })) {
  for (const kind of ['root', 'effect']) {
    const refs = Array.from({ length: count }, () => makeSample(api, kind))
    const n = await retained(refs, api === before ? count : 0)
    console.log(id, kind, n + '/' + count, 'payloads still reachable with stopped handles saved')
    if (api === current) assert.equal(n, 0, kind + ' retained its callback data')
  }
}
for (const handle of handles) handle()

// Neither the read-only cache nor a stopped reaction may keep the provider's
// frame, original data, child views or update callback alive after disposal.
const Shared = createContext()
function contextSample() {
  const payload = reactive({ child: { value: 1 } })
  const refs = [new WeakRef(payload), new WeakRef(payload.child)]
  const dispose = current.createRoot((release) => {
    Shared.provide(payload, (next) => {
      payload.child = next.child
    })
    current.component(() => {
      const view = Shared.use()
      refs.push(new WeakRef(view), new WeakRef(view.child), new WeakRef(Shared.useSetter()))
      handles.push(
        current.effect(() => {
          void view.child.value
        }),
      )
      return null
    }, {})
    return release
  })
  dispose()
  handles.push(dispose)
  return refs
}
const contexts = Array.from({ length: count }, contextSample).flat()
const contextRetained = await retained(contexts)
console.log('disposed contexts', contextRetained + '/' + contexts.length, 'objects still reachable')
assert.equal(contextRetained, 0, 'disposed contexts retained providers or read-only views')

const state = reactive({ child: { value: 0 } })
const stop = current.effect(() => {
  void state.child.value
})
const refs = []
for (let i = 1; i <= count; i++) {
  refs.push(new WeakRef(state.child))
  state.child = { value: i }
  current.flushSync()
}
const n = await retained(refs)
console.log('replaced branches', n + '/' + count, 'still reachable under a live parent')
assert.equal(n, 0)
assert.equal(state.child.value, count)
stop()

// A dirty computed can stay alive indefinitely without being read. Its old dependency
// slots must not keep a removed branch's nested objects alive until the next read.
function lazySample() {
  const source = reactive({ branch: { payload: { size: 2 } } })
  const size = current.computed(() => source.branch.payload.size)
  assert.equal(size.value, 2)
  const ref = new WeakRef(source.branch.payload)
  source.branch = { payload: { size: 1 } }
  return { ref, size }
}
const lazy = Array.from({ length: count }, lazySample)
const kept = await retained(lazy.map(({ ref }) => ref))
console.log(
  'dirty computed',
  kept + '/' + count,
  'old payloads still reachable before the next read',
)
assert.equal(kept, 0)
for (const { size } of lazy) assert.equal(size.value, 1)

// Exercise both the inline field and the separate slots used by a shared branch.
// Check the raw data and both proxy levels while the dirty computations remain live.
function sharedSample() {
  const old = { nested: { bytes: new Uint8Array(4096) }, other: { value: 1 } }
  const source = reactive({ branch: old })
  const bytes = current.computed(() => source.branch.nested.bytes.length)
  const other = current.computed(() => source.branch.other.value)
  assert.equal(bytes.value, 4096)
  assert.equal(other.value, 1)
  const refs = [
    new WeakRef(old),
    new WeakRef(old.nested.bytes),
    new WeakRef(source.branch),
    new WeakRef(source.branch.nested),
    new WeakRef(source.branch.other),
  ]
  source.branch = { nested: { bytes: new Uint8Array(0) }, other: { value: 2 } }
  return { refs, bytes, other }
}
const shared = Array.from({ length: count }, sharedSample)
const previous = shared.flatMap(({ refs }) => refs)
const survivors = await retained(previous)
console.log('shared computed', survivors + '/' + previous.length, 'old objects still reachable')
assert.equal(survivors, 0)
for (const { bytes, other } of shared) {
  assert.equal(bytes.value, 0)
  assert.equal(other.value, 2)
}

// A cached object result can keep the old payload alive independently of its
// dependency slots. Warm the child caches and then leave the computed dirty.
function staleResult() {
  const source = reactive({ branch: { payload: new Uint8Array(1024) } })
  const value = current.computed(() => {
    void source.branch.payload
    return source.branch.payload
  })
  const discarded = new WeakRef(value.value)
  source.branch = { payload: new Uint8Array(1) }
  return { value, discarded }
}
const stale = Array.from({ length: count }, staleResult)
const staleCount = await retained(stale.map((s) => s.discarded))
console.log('stale computed results', staleCount + '/' + stale.length, 'still reachable')
assert.equal(staleCount, 0)
for (const { value } of stale) assert.equal(value.value.length, 1)

// Holding a computed beyond root disposal must not keep the last result alive.
// Also dispose from within the read, before the result has been assigned.
function stoppedResult(_, index) {
  const source = current.signal(new Uint8Array(1024))
  const { value, dispose } = current.createRoot((dispose) => ({
    value: current.computed(() => {
      if (index % 2) dispose()
      return source.value
    }),
    dispose,
  }))
  const discarded = new WeakRef(value.value)
  dispose()
  source.value = new Uint8Array(1)
  return { value, discarded }
}
const stopped = Array.from({ length: count }, stoppedResult)
const stoppedCount = await retained(stopped.map((s) => s.discarded))
console.log('stopped computed results', stoppedCount + '/' + count, 'still reachable')
assert.equal(stoppedCount, 0)
for (const { value } of stopped) assert.equal(value.value.length, 1)

// While the effect remains mounted, all the signals dropped from its read path
// must be collectible, even when its dependency buffer is reused.
function shrinkingRead() {
  const wide = current.signal(true)
  let cells = Array.from({ length: count }, (_, i) => current.signal(i))
  const discarded = cells.map((cell) => new WeakRef(cell))
  let total = 0
  const dispose = current.effect(() => {
    total = 0
    if (wide.value) for (const cell of cells) total += cell.value
  })
  assert.equal(total, (count * (count - 1)) / 2)
  cells = []
  wide.value = false
  current.flushSync()
  assert.equal(total, 0)
  return { discarded, dispose }
}
const shrink = shrinkingRead()
const stillLive = await retained(shrink.discarded)
console.log('shortened dependencies', stillLive + '/' + count, 'former signals still reachable')
assert.equal(stillLive, 0)
shrink.dispose()

// Keep the debug cells alive, but release the listener and its captured data.
const debug = await import('bingox/debug')
function stoppedTrace() {
  const log = []
  const cell = debug.trace(
    () =>
      current.createRoot((dispose) => {
        const state = debug.signal(0, 'count')
        state.value++
        dispose()
        return state
      }),
    (event) => log.push(event),
  )
  assert.equal(log.length, 1)
  return { cell, discarded: new WeakRef(log) }
}
const traces = Array.from({ length: count }, stoppedTrace)
const keptLogs = await retained(traces.map((t) => t.discarded))
console.log('disposed trace listeners', keptLogs + '/' + count, 'logs still reachable')
assert.equal(keptLogs, 0)
for (const { cell } of traces) cell.value++

// Retain a live parent and its trace while replacing nested reactive branches.
// A debug path must never become a strong reference to an old record.
const debugStore = await import('@bingox/store/debug')
function traceReplacements() {
  return current.createRoot((dispose) =>
    debug.trace(
      () => {
        const state = debugStore.reactive({ child: { value: 0 } }, 'state')
        const old = []
        for (let i = 1; i <= count; i++) {
          old.push(new WeakRef(state.child))
          state.child = { value: i }
        }
        return { old, state, dispose }
      },
      () => {},
    ),
  )
}
const deep = traceReplacements()
const oldPaths = await retained(deep.old)
console.log('live deep trace', oldPaths + '/' + count, 'old branches still reachable')
assert.equal(oldPaths, 0)
assert.equal(deep.state.child.value, count)
deep.dispose()

// Positive control for the recheck path. Retain exactly two replaced proxies
// while their parent is live. Both must be counted until explicitly released.
function holdReplacements() {
  const state = debugStore.reactive({ child: { value: 0 } }, 'control')
  const held = [state.child]
  state.child = { value: 1 }
  held.push(state.child)
  state.child = { value: 2 }
  return { state, held, refs: held.map((value) => new WeakRef(value)) }
}
const control = holdReplacements()
assert.equal(await retained(control.refs), 2, 'GC probe missed strongly held proxies')
control.held.length = 0
assert.equal(await retained(control.refs), 0, 'GC probe retained released proxies')
assert.equal(control.state.child.value, 2)
console.log('retention control detected both held proxies and their release')

// Exercise the optional DOM entries after the isolated reactive checks above.
// Use one externally held transport promise. Losing the last application
// reference must be enough to collect obsolete views and cache entries.
async function testAbandonedWork() {
  let resolve
  const transport = new Promise((done) => {
    resolve = done
  })
  // Real transports may retain the signal even after observing cancellation.
  const signals = []
  function slow(signal) {
    signals.push(signal)
    return transport
  }
  const refs = []
  async function refresh(mode, id) {
    let time = 0
    const cache = createRouteCache({
      now: () => time,
      maxAge: 1,
      staleWhileRevalidate: 10,
      maxEntries: mode === 'evict' ? 1 : 8,
    })
    const old = { id }
    const next = { id: -id }
    refs.push(new WeakRef(old), new WeakRef(next))
    await cache.get('old', () => old)
    time = 2
    assert.equal(await cache.get('old', slow), old)
    await setImmediate()
    if (mode === 'invalidate') cache.invalidate('old')
    if (mode === 'clear') cache.clear()
    await cache.get('new', () => next)
    assert.equal(cache.has('old'), false)
    assert.equal(cache.peek('new'), next)
  }
  let rendered = 0,
    cleaned = 0
  function boundary(id, started) {
    const payload = { id }
    refs.push(new WeakRef(payload))
    return streamBoundary('body', () => {
      current.onCleanup(() => {
        cleaned++
      })
      return defer(
        () => {
          started()
          return transport
        },
        () => {
          rendered++
          return String(payload.id)
        },
      )
    })
  }
  async function disconnect(id) {
    const controller = new AbortController()
    const reason = new Error('disconnect')
    let sink, started
    const ready = new Promise((done) => {
      started = done
    })
    const writer = new WritableStream({
      start(value) {
        sink = value
      },
    })
    const source = renderToStream([boundary(id, started)], controller.signal)
    const stopped = assert.rejects(
      pipeToWritable(source, writer, { signal: controller.signal }),
      (error) => error === reason,
    )
    await ready
    if (id % 2) controller.abort(reason)
    else sink.error(reason)
    await stopped
    assert.equal(writer.locked, false)
  }
  try {
    for (let i = 0; i < 64; i++) {
      for (const mode of ['clear', 'invalidate', 'evict']) await refresh(mode, i)
      await disconnect(i)
    }
    await setImmediate()
    assert.equal(cleaned, 64)
    assert.equal(await retained(refs), 0, 'Unsettled transports retained stale route data or views')
    assert.equal(signals.length, 64 * 3)
    for (const signal of signals) {
      assert.equal(signal.aborted, true)
      assert.equal(signal.reason.name, 'AbortError')
    }
  } finally {
    resolve(null)
  }
  await setImmediate()
  assert.equal(rendered, 0)
  console.log(
    'Abandoned cache and stream payloads',
    '0/' + refs.length,
    'retained before transport settlement',
  )
}

await testAbandonedWork()

const { JSDOM } = await import('jsdom')
const { hydrate, listBlock, element } = await import('bingox/hydrate')
const { embed } = await import('bingox/embed')
const { ErrorBoundary } = await import('bingox/errors')
const { window } = new JSDOM('', { url: 'https://example.test/' })
for (const name of [
  'window',
  'location',
  'history',
  'Event',
  'document',
  'Node',
  'Element',
  'Text',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLTableElement',
  'HTMLSelectElement',
  'HTMLOptGroupElement',
])
  globalThis[name] = window[name]

// A leave promise can outlive its entire group. Keep it reachable even
// after releasing the group, its mounted callbacks and their payloads.
async function disposedTransitions() {
  const size = 128
  const nodes = []
  const payloads = []
  let release
  const waiting = new Promise((resolve) => {
    release = resolve
  })
  let active = 0
  const items = current.signal(Array.from({ length: size }, (_, id) => ({ id })))
  const stop = current.mount(
    () =>
      TransitionGroup({
        get each() {
          return items.value
        },
        by: (item) => item.id,
        children(item) {
          const node = document.createElement('div')
          const payload = item()
          nodes.push(new WeakRef(node))
          payloads.push(new WeakRef(payload))
          onMounted(() => {
            node.textContent = String(payload.id)
            active++
            return () => {
              active--
            }
          })
          return node
        },
        leave() {
          return waiting
        },
      }),
    document.createElement('section'),
  )
  await current.nextTick()
  assert.equal(active, size)
  items.value = []
  await current.nextTick()
  assert.equal(active, size)
  assert.ok(nodes.every((ref) => ref.deref()?.hasAttribute('inert')))
  stop()
  assert.equal(active, 0)
  await current.nextTick()
  const kept = await retained([...nodes, ...payloads])
  release()
  assert.equal(kept, 0, 'pending transition held a disposed node or payload')
  console.log(
    'Disposed transitions',
    kept + '/' + size * 2,
    'nodes and payloads retained during leave',
  )
}
await disposedTransitions()

function removedRows() {
  const host = document.createElement('div')
  host.innerHTML = '<input>'.repeat(count)
  const items = current.signal(Array.from({ length: count }, (_, id) => ({ id, text: String(id) })))
  const controls = Array.from(host.children, (input) => new WeakRef(input))
  const data = items.value.map((item) => new WeakRef(item))
  const dispose = hydrate(
    () =>
      listBlock({
        get each() {
          return items.value
        },
        by: (item) => item.id,
        children: (item) =>
          element(
            'input',
            {
              'bind:value': [
                () => item().text,
                (next) => {
                  item().text = next
                },
              ],
            },
            [],
          ),
      }),
    host,
  )
  assert.equal(host.lastElementChild, controls.at(-1).deref())
  assert.equal(host.lastElementChild.value, String(count - 1))
  items.value = []
  current.flushSync()
  assert.equal(host.childElementCount, 0)
  return { host, items, dispose, data, controls }
}

const removed = removedRows()
for (const key of ['data', 'controls']) {
  const live = await retained(removed[key])
  console.log('removed hydrated rows', live + '/' + count, key, 'still reachable')
  assert.equal(live, 0)
}
removed.items.value = [{ id: 1, text: 'again' }]
current.flushSync()
assert.equal(removed.host.firstElementChild.value, 'again')
removed.dispose()

function embeddedHandle() {
  const host = document.createElement('div')
  const data = { title: 'mounted' }
  const handle = embed((p) => () => p.data.title, host, { data })
  assert.equal(host.textContent, 'mounted')
  handle.dispose()
  return { handle, discarded: [new WeakRef(host), new WeakRef(data)] }
}
const widgets = Array.from({ length: count }, embeddedHandle)
const keptWidgets = await retained(widgets.flatMap((w) => w.discarded))
console.log('disposed embeds', keptWidgets + '/' + count * 2, 'hosts and props still reachable')
assert.equal(keptWidgets, 0)
for (const { handle } of widgets) handle.dispose()
// An outstanding import can live for the lifetime of the page. Unmounted
// consumers must release their props even while another consumer is waiting.
let finishLoad
const pendingLoad = new Promise((resolve) => {
  finishLoad = resolve
})
const Waiting = current.lazy(() => pendingLoad)
function waitingSample() {
  const payload = { id: 1 }
  current.mount(() => current.component(Waiting, { payload }), document.createElement('div'))()
  return new WeakRef(payload)
}
const waiting = Array.from({ length: count }, waitingSample)
const waitingRetained = await retained(waiting)
console.log('disposed lazy consumers', waitingRetained + '/' + count, 'props still reachable')
assert.equal(waitingRetained, 0, 'pending lazy load retained disposed props')
// A user-supplied promise may ignore its AbortSignal. Keep it alive while checking
// that cancellation detached the continuation and disposal released the row graph.
function abandonedAction() {
  return current.createRoot((dispose) => {
    const row = reactive({ cents: 10 })
    const total = sumBy.track(
      () => [row],
      (item) => item.cents,
    )
    const submit = action(() => pendingLoad)
    assert.equal(total.value, 10)
    submit()
    const refs = [row, submit, total].map((value) => new WeakRef(value))
    dispose()
    return refs
  })
}
// A failed selector must not leave the previous result map pinning deleted
// records. Keep each aggregate live until after collection and retry.
function failedGroup() {
  return current.createRoot((dispose) => {
    const rows = current.signal([{ category: 'initial' }])
    const groups = groupBy.track(
      () => rows.value,
      (row) => {
        if (row.category === 'invalid') throw new Error('invalid group')
        return row.category
      },
    )
    const ref = new WeakRef(groups.value.get('initial')[0])
    rows.value = [{ category: 'invalid' }]
    assert.throws(() => groups.value, /invalid group/)
    return { rows, groups, dispose, ref }
  })
}
const failedGroups = Array.from({ length: count }, failedGroup)
const staleGroups = await retained(failedGroups.map((item) => item.ref))
console.log('failed group replacements', staleGroups + '/' + count, 'old records still reachable')
assert.equal(staleGroups, 0, 'failed aggregate retained old group rows')
for (const { rows, groups, dispose } of failedGroups) {
  rows.value = [{ category: 'recovered' }]
  assert.equal(groups.value.get('recovered').length, 1)
  dispose()
}
failedGroups.length = 0

const abandoned = Array.from({ length: count }, abandonedAction).flat()
const retainedActions = await retained(abandoned)
console.log(
  'disposed actions and aggregates',
  retainedActions + '/' + abandoned.length,
  'objects still reachable',
)
assert.equal(retainedActions, 0)

// Consumers may save both the action handle and a freshness check across a
// route change. Neither should keep the callback's captured record alive.
const savedActions = []
function retainedAction() {
  return current.createRoot((dispose) => {
    const record = { edits: 0 }
    const save = action(function () {
      record.edits++
      savedActions.push({ save, isCurrent: this.isCurrent })
      return pendingLoad
    })
    save()
    assert.equal(record.edits, 1)
    dispose()
    return new WeakRef(record)
  })
}
const discardedRecords = Array.from({ length: count }, retainedAction)
const liveRecords = await retained(discardedRecords)
console.log('disposed action handles', liveRecords + '/' + count, 'records still reachable')
assert.equal(liveRecords, 0)
assert.equal(savedActions.length, count)
for (const { save, isCurrent } of savedActions) {
  assert.equal(isCurrent(), false)
  assert.equal(save.pending, false)
}

// A shared pending decision can outlive an entire application. A cancelled
// navigation must release its route table even if the promise stays reachable.
let finishGuard
const blockedGuard = new Promise((resolve) => {
  finishGuard = resolve
})
function guardedPage() {
  const data = { title: 'home' }
  current.createRoot((dispose) => {
    const router = createRouter(
      { '/': () => data.title },
      {
        mode: 'history',
        beforeEach: (to) => (to.path === '/' ? true : blockedGuard),
      },
    )
    router.navigate('/pending')
    dispose()
  })
  return new WeakRef(data)
}
const pages = Array.from({ length: count }, guardedPage)
const retainedPages = await retained(pages)
console.log('disposed routers', retainedPages + '/' + count, 'page records still reachable')
assert.equal(retainedPages, 0)
// A cached loader also closes over parent data. Releasing the cache entry
// must detach that context even if user code ignores its shared abort signal.
async function pendingPageData() {
  let release
  const gate = new Promise((done) => {
    release = done
  })
  const refs = []
  let aborted = 0
  const page = () => null
  function parent() {
    const payload = { value: refs.length }
    refs.push(new WeakRef(payload))
    return payload
  }
  function stall({ signal }) {
    signal.addEventListener(
      'abort',
      () => {
        aborted++
      },
      { once: true },
    )
    return gate
  }
  async function visit() {
    const cache = createRouteCache()
    const [router, dispose] = current.createRoot((stop) => [
      createRouter(
        {
          '/': page,
          '/item': layout(page, { page: route(page, stall, { cache: {} }) }, parent),
        },
        { cache, mode: 'history' },
      ),
      stop,
    ])
    try {
      const slow = router.navigate('/item/page')
      await setImmediate()
      await router.navigate('/')
      assert.equal(await slow, false)
    } finally {
      dispose()
      cache.clear()
    }
  }
  try {
    for (let i = 0; i < 64; i++) await visit()
    assert.equal(refs.length, 64)
    assert.equal(aborted, 64)
    const live = await retained(refs)
    console.log('Abandoned cached parent payloads', live + '/' + refs.length, 'still reachable')
    assert.equal(live, 0)
  } finally {
    release(null)
  }
}
await pendingPageData()

// A preload may outlive its router, and a transport may retain the signal or
// just its abort reason even after settlement. Neither should pin the cache.
async function disposedPreloads() {
  const gate = Promise.withResolvers()
  const refs = []
  const signals = []
  const reasons = []
  const page = () => null
  let started = 0
  function preload(signal) {
    started++
    if (started % 3 === 1) signals.push(signal)
    if (started % 3 === 2)
      signal.addEventListener('abort', () => reasons.push(signal.reason), { once: true })
    return gate.promise
  }
  async function visit(method) {
    const cache = createRouteCache()
    const [router, dispose] = current.createRoot((stop) => [
      createRouter(
        { '/': page, '/item': route(page, undefined, { preload }) },
        { mode: 'history', cache },
      ),
      stop,
    ])
    const pending = router[method]('/item')
    await setImmediate()
    dispose()
    assert.equal(await pending, false)
    // This value was never seen by the router or the transport.
    const record = { id: started }
    await cache.get('unrelated', () => record)
    refs.push(new WeakRef(cache), new WeakRef(record))
  }
  try {
    for (let i = 0; i < 48; i++) {
      await visit('preload')
      await visit('prefetch')
    }
    assert.equal(started, 96)
    assert.equal(await retained(refs), 0, 'Pending preloads retained disposed router caches')
  } finally {
    gate.resolve()
  }
  assert.equal(await retained(refs), 0, 'Settled preload signals or reasons retained caches')
  assert.equal(signals.length, 32)
  assert.equal(reasons.length, 32)
  for (const signal of signals) assert.equal(signal.aborted, true)
  for (const reason of reasons) assert.equal(reason.name, 'AbortError')
  console.log(
    'Disposed preloads',
    '0/' + refs.length,
    'objects retained before or after settlement',
  )
}
await disposedPreloads()

// A foreground navigation can join an expired entry's stale refresh. Keep
// the transport signals alive beyond settlement and vary which owner leaves first.
async function joinedRefresh() {
  const gate = Promise.withResolvers()
  const signals = []
  const discarded = []
  const active = []
  const readers = []
  const page = () => null
  function stall({ signal }) {
    signals.push(signal)
    return gate.promise
  }
  async function visit(mode, cancel, removeFirst, keepReader = false) {
    let now = 0
    const cache = createRouteCache({
      now: () => now,
      maxAge: 1,
      staleWhileRevalidate: 2,
      maxEntries: 1,
    })
    const old = { id: signals.length }
    const next = { id: signals.length }
    const refs = keepReader ? active : discarded
    refs.push(new WeakRef(old), new WeakRef(cache), new WeakRef(next))
    const [router, dispose] = current.createRoot((stop) => [
      createRouter(
        { '/': page, '/item': route(page, stall, { cache: { key: 'item' } }) },
        { mode: 'history', cache },
      ),
      stop,
    ])
    await cache.get('item', () => old)
    now = 2
    assert.equal(await router.navigate('/item'), true)
    assert.equal(router.data, old)
    assert.equal(router.navigate('/'), true)
    now = 4
    const pending = router.navigate('/item')
    if (keepReader) readers.push(cache.revalidate('item', () => 'unexpected'))
    const signal = signals.at(-1)
    async function remove() {
      if (mode === 'clear') cache.clear()
      else if (mode === 'invalidate') cache.invalidate('item')
      else await cache.get('other', () => 0)
    }
    if (removeFirst) await remove()
    await setImmediate()
    assert.equal(signal.aborted, false)
    if (cancel === 'supersede') assert.equal(router.navigate('/'), true)
    dispose()
    assert.equal(await pending, false)
    if (!removeFirst) await remove()
    assert.equal(signal.aborted, !keepReader)
    if (!keepReader) assert.equal(signal.reason.name, 'AbortError')
    await cache.get('new', () => next)
  }
  try {
    for (const mode of ['clear', 'invalidate', 'evict']) {
      for (const cancel of ['dispose', 'supersede']) {
        for (const removeFirst of [true, false]) {
          for (let i = 0; i < 16; i++) await visit(mode, cancel, removeFirst)
        }
      }
      await visit(mode, 'dispose', true, true)
    }
    assert.equal(await retained(discarded), 0, 'Cancelled refresh retained data before settlement')
    assert.equal(await retained(active, active.length), active.length, 'Lost active reader data')
  } finally {
    gate.resolve('refreshed')
  }
  assert.deepEqual(await Promise.all(readers), ['refreshed', 'refreshed', 'refreshed'])
  const refs = [...discarded, ...active]
  assert.equal(await retained(refs), 0, 'Held signals retained data after refresh settlement')
  assert.equal(signals.length, 3 * (4 * 16 + 1))
  assert.equal(signals.filter((signal) => !signal.aborted).length, readers.length)
  console.log(
    'Joined refreshes',
    '0/' + refs.length,
    'objects retained with transport signals held',
  )
}
await joinedRefresh()
finishGuard(true)
finishLoad({ default: () => null })
await setImmediate()

// The observer intentionally outlives the boundary. Keep its callback outside
// the sample so only the boundary's fallback closes over the discarded data.
const detached = []
const pulse = current.signal(false)
let updates = 0
function independentObserver() {
  current.createRoot((dispose) => {
    detached.push(dispose)
    current.effect(() => {
      if (pulse.value) updates++
    })
  }, true)
  return 'mounted'
}
function boundarySample() {
  const payload = { title: 'failed' }
  const host = document.createElement('div')
  const unmount = current.mount(
    () =>
      current.component(ErrorBoundary, {
        get children() {
          return independentObserver()
        },
        fallback: () => payload.title,
      }),
    host,
  )
  assert.equal(host.textContent, 'mounted')
  unmount()
  return new WeakRef(payload)
}
const boundaries = Array.from({ length: count }, boundarySample)
try {
  const live = await retained(boundaries)
  pulse.value = true
  current.flushSync()
  assert.equal(updates, count, 'detached observers must stay active')
  console.log('disposed boundaries', live + '/' + count, 'fallback payloads still reachable')
  assert.equal(live, 0, 'detached observers retained disposed boundaries')
} finally {
  for (const dispose of detached) dispose()
}
// A transport can keep the success callback long after a form is gone.
// Neither the original model nor a control belongs to a pending receipt.
const { createForm } = await import('bingox/forms')
const { Remember, remember, useDraft } = await import('bingox/memory')
const receipts = []
const receiptSnapshots = []
function closedEditor() {
  const model = { note: 'waiting' }
  const form = document.createElement('form')
  const stop = current.mount(
    () =>
      current.component(Remember, {
        id: 'receipt',
        include: [],
        children: () => {
          const note = remember.cell(current.signal(model.note), 'note')
          const state = createForm(
            () => ({ note: note.value }),
            (saved) => {
              model.note = saved.note
            },
          )
          state.ref(form)
          const snapshot = state.snapshot
          state.snapshot = () => {
            const value = snapshot()
            receiptSnapshots.push(new WeakRef(value))
            return value
          }
          const draft = useDraft(state)
          const acknowledge = draft.beginSave()
          receipts.push(acknowledge)
          if (receipts.length % 2 === 0) assert.equal(acknowledge(), true)
          return form
        },
      }),
    document.createElement('main'),
  )
  stop()
  return [new WeakRef(form), new WeakRef(model)]
}
const closed = Array.from({ length: count }, closedEditor).flat()
const liveEditors = await retained(closed)
console.log(
  'disposed draft acknowledgements',
  liveEditors + '/' + closed.length,
  'objects still reachable',
)
assert.equal(liveEditors, 0)
assert.equal(receipts.length, count)
assert.equal(receiptSnapshots.length, count)
const liveSnapshots = await retained(receiptSnapshots)
console.log('disposed draft snapshots', liveSnapshots + '/' + count, 'still reachable')
assert.equal(liveSnapshots, 0)
for (const acknowledge of receipts) assert.equal(acknowledge(), false)

// Exercise each invalidation path while the same editor is still live.
// Keep the last pending receipt as a positive control for the weak probes.
const liveReceipts = []
const liveSnapshotRefs = []
let exerciseEditor
const stopEditor = current.mount(
  () =>
    current.component(Remember, {
      id: 'open-editor',
      include: [],
      children: () => {
        const state = createForm(
          () => ({ note: 'unchanged' }),
          () => {},
        )
        const snapshot = state.snapshot
        state.snapshot = () => {
          const value = snapshot()
          liveSnapshotRefs.push(new WeakRef(value))
          return value
        }
        const draft = useDraft(state)
        exerciseEditor = () => {
          for (let i = 0; i < count; i++) {
            const acknowledge = draft.beginSave()
            liveReceipts.push(acknowledge)
            switch (i % 5) {
              case 0:
                assert.equal(acknowledge(), true)
                break
              case 1:
                state.reset()
                break
              case 2:
                draft.discard()
                break
              case 3:
                state.markSaved(state.snapshot())
                break
              // Leave every fifth save pending until the next save supersedes it.
            }
          }
        }
        return document.createElement('div')
      },
    }),
  document.createElement('main'),
)
try {
  exerciseEditor()
  assert.equal(await retained(liveSnapshotRefs, 1), 1)
  assert.deepEqual(liveIndexes(liveSnapshotRefs), [liveSnapshotRefs.length - 1])
  for (const acknowledge of liveReceipts.slice(0, -1)) assert.equal(acknowledge(), false)
  assert.equal(liveReceipts.at(-1)(), true)
  assert.equal(await retained(liveSnapshotRefs), 0)
  console.log(
    'open draft snapshots',
    '0/' + liveSnapshotRefs.length,
    'still reachable after last save',
  )
} finally {
  stopEditor()
}

window.close()
