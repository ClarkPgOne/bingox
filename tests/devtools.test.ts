import { createRoot } from 'bingox'
import { signal, trace } from 'bingox/debug'
import { connectDevtools } from 'bingox/devtools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createFeed } from '../tools/devtools/src/feed'

type Snapshot = {
  version: number
  session: string
  roots: { id: number; scope: string }[]
  totalRoots: number
  entries: {
    id: number
    rootId: number
    scope: string
    name: string
    before: string
    after: string
    inputs: string[]
  }[]
}
const page = window as Window & { __BINGO_DEVTOOLS__?: () => Snapshot }
function start(name: string, values = false, transport?: { publish(snapshot: unknown): void }) {
  return createRoot((dispose) => {
    const send = connectDevtools(name, { values, transport })
    const count = trace(() => signal(0, 'count'), send)
    return { dispose, send, count }
  })
}
it('shares an opt-in journal between roots and drops all events and senders on final cleanup', () => {
  const a = start('Editor'),
    b = start('Counter', true)
  const read = page.__BINGO_DEVTOOLS__!
  a.count.value++
  b.count.value++
  expect(read().entries).toMatchObject([
    { scope: 'Counter', id: 2, before: '0', after: '1' },
    { scope: 'Editor', id: 1, before: '[hidden]', after: '[hidden]' },
  ])
  a.dispose()
  a.send({ kind: 'dom', name: 'late', before: '', after: '', inputs: [] })
  b.count.value++
  expect(read().entries[0]).toMatchObject({ id: 3, after: '2' })
  b.dispose()
  expect(page.__BINGO_DEVTOOLS__).toBeUndefined()
  expect(read().entries).toEqual([])
  expect(read().roots).toEqual([])
  const next = start('New')
  expect(page.__BINGO_DEVTOOLS__!().session).not.toBe(read().session)
  next.dispose()
})
it('publishes isolated versioned snapshots to an optional adapter transport', () => {
  const published: any[] = []
  const transport = { publish: (snapshot: unknown) => published.push(snapshot) }
  const root = start('Transport', true, transport)
  root.count.value = 4
  expect(published.at(-1)).toMatchObject({
    version: 1,
    roots: [{ id: 1, scope: 'Transport' }],
    entries: [{ after: '4', scope: 'Transport' }],
  })
  const snapshot = published.at(-1)
  snapshot.entries[0].inputs.push('changed')
  expect(page.__BINGO_DEVTOOLS__!().entries[0].inputs).not.toContain('changed')

  const failing = start('Failing', false, {
    publish: () => {
      throw new Error('adapter')
    },
  })
  failing.count.value++
  expect(page.__BINGO_DEVTOOLS__!().entries[0].after).toBe('[hidden]')
  failing.dispose()
  root.dispose()
})
it('bounds every snapshot dimension and copies nested input paths', () => {
  const { send, dispose } = start('x'.repeat(170), true)
  const long = 'x'.repeat(180)
  const event = {
    kind: 'computed' as const,
    name: long,
    before: long,
    after: long,
    inputs: Array(45).fill(long),
  }
  for (let i = 0; i < 112; i++) send(event)
  const read = page.__BINGO_DEVTOOLS__!
  const { entries } = read()
  expect(entries).toHaveLength(100)
  expect(entries.at(-1)?.id).toBe(13)
  expect(entries[0].inputs).toHaveLength(32)
  expect(entries[0].inputs[0]).toHaveLength(160)
  expect(entries[0].scope).toHaveLength(160)
  entries[0].inputs[0] = 'changed'
  entries[0].name = 'other'
  expect(read().entries[0].inputs[0]).toHaveLength(160)
  expect(read().entries[0].name).toHaveLength(160)
  dispose()
})
it('does not overwrite preexisting page hooks or leave an orphan outside a root', () => {
  expect(() => connectDevtools('orphan')).toThrow(/onCleanup/)
  expect(page.__BINGO_DEVTOOLS__).toBeUndefined()
  const foreign = () => ({ version: 9, session: 'outside', entries: [], roots: [], totalRoots: 0 })
  page.__BINGO_DEVTOOLS__ = foreign
  try {
    const root = start('Skipped')
    root.dispose()
    expect(page.__BINGO_DEVTOOLS__).toBe(foreign)
  } finally {
    delete page.__BINGO_DEVTOOLS__
  }
})

it('removes disposed previews even when a different root has the newest entry and the same name', () => {
  const a = start('Editor', true),
    b = start('Editor')
  a.count.value = 23
  b.count.value = 11
  a.dispose()
  expect(page.__BINGO_DEVTOOLS__!().entries).toMatchObject([{ id: 2, after: '[hidden]' }])
  b.dispose()
})
it('does not read a page hook replaced by another script during cleanup', () => {
  const root = start('Editor', true)
  const read = page.__BINGO_DEVTOOLS__!
  root.count.value = 42
  Object.defineProperty(page, '__BINGO_DEVTOOLS__', {
    configurable: true,
    get() {
      throw Error('foreign hook')
    },
  })
  try {
    root.dispose()
    root.send({ kind: 'dom', name: 'late', before: '', after: '', inputs: [] })
    expect(read().entries).toEqual([])
    expect(Object.getOwnPropertyDescriptor(page, '__BINGO_DEVTOOLS__')?.get).toBeDefined()
  } finally {
    delete page.__BINGO_DEVTOOLS__
  }
  const next = start('Next')
  expect(page.__BINGO_DEVTOOLS__!().session).not.toBe(read().session)
  next.dispose()
})

it('assigns session-local IDs to idle connections and keeps identically named owners separate', () => {
  const a = start('Editor', true)
  const b = start('Editor')
  const read = page.__BINGO_DEVTOOLS__!
  const first = read()
  expect(first.roots).toEqual([
    { id: 1, scope: 'Editor' },
    { id: 2, scope: 'Editor' },
  ])
  expect(first.entries).toEqual([])
  first.roots[0].scope = 'modified'
  expect(read().roots[0].scope).toBe('Editor')
  a.count.value = 10
  b.count.value = 20
  expect(read().entries).toMatchObject([
    { rootId: 2, after: '[hidden]' },
    { rootId: 1, after: '10' },
  ])
  a.dispose()
  const c = start('Editor')
  expect(read().roots.map((root) => root.id)).toEqual([2, 3])
  expect(read().entries).toMatchObject([{ rootId: 2 }])
  b.dispose()
  c.dispose()
  expect(read()).toMatchObject({ totalRoots: 0, roots: [], entries: [] })
})

it('bounds connection metadata while including every retained event owner', () => {
  const owners = Array.from({ length: 110 }, () => start('A'.repeat(190)))
  try {
    owners.at(-1)!.count.value++
    const { roots, totalRoots, entries } = page.__BINGO_DEVTOOLS__!()
    expect(totalRoots).toBe(110)
    expect(roots).toHaveLength(100)
    expect(roots.at(-1)?.id).toBe(entries[0].rootId)
    expect(roots[0].scope).toHaveLength(160)
  } finally {
    owners.forEach((owner) => owner.dispose())
  }
})

function panel() {
  let snapshot: unknown
  const poll = vi.fn((_expression: string, callback: (data: unknown) => void) => callback(snapshot))
  vi.stubGlobal('chrome', { devtools: { inspectedWindow: { eval: poll } } })
  const { feed, dispose } = createRoot((dispose) => ({ feed: createFeed(), dispose }))
  onTestFinished(() => {
    dispose()
    vi.unstubAllGlobals()
  })
  const publish = (next: unknown) => {
    snapshot = next
    window.dispatchEvent(new Event('bingo-visibility'))
  }
  return { feed, publish, poll, dispose }
}

it('refreshes idle connections independently of events and resets selection after disposal', () => {
  const { feed, publish, poll, dispose } = panel()
  const a = start('Cart')
  const read = page.__BINGO_DEVTOOLS__!
  publish(read())
  expect(feed.roots.value.map((root) => root.id)).toEqual([1])
  const b = start('Cart')
  publish(read())
  expect(feed.roots.value.map((root) => root.id)).toEqual([1, 2])
  feed.choose(2)
  b.count.value++
  publish(read())
  feed.selected.value = 1
  b.dispose()
  publish(read())
  expect(feed.root.value).toBe(0)
  expect(feed.selected.value).toBeNull()
  expect(feed.entries.value).toEqual([])
  feed.choose(1)
  a.dispose()
  const next = start('Cart')
  publish(page.__BINGO_DEVTOOLS__!())
  expect(feed.root.value).toBe(0)
  next.dispose()
  dispose()
  poll.mockClear()
  publish(undefined)
  expect(poll).not.toHaveBeenCalled()
})

it('supports older journals and clears private detail on invalid ownership metadata', () => {
  const { feed, publish } = panel()
  const root = start('Cart', true)
  root.count.value++
  const current = page.__BINGO_DEVTOOLS__!()
  root.dispose()
  const entry = current.entries[0]
  const legacy = { ...entry, rootId: undefined }
  publish({ version: 1, session: 'legacy', entries: [legacy] })
  expect(feed.status.value).toBe('Live')
  expect(feed.roots.value).toEqual([])
  expect(feed.entries.value[0].after).toBe('1')
  for (const change of [
    { roots: [current.roots[0], current.roots[0]], totalRoots: 2 },
    { roots: [{ id: 1, scope: 'Other' }] },
    { entries: [{ ...entry, rootId: 99 }] },
    { totalRoots: -1 },
    { entries: [legacy] },
  ]) {
    publish(current)
    feed.choose(1)
    expect(feed.status.value).toBe('Live')
    publish({ ...current, ...change })
    expect(feed.status.value).toBe('Invalid snapshot')
    expect(feed.entries.value).toEqual([])
    expect(feed.roots.value).toEqual([])
    expect(feed.root.value).toBe(0)
  }
})
