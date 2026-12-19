import { afterEach, expect, it, vi } from 'vitest'
import { createRoot, mount, nextTick } from 'bingox'
import { createForm } from 'bingox/forms'
import { Remember, remember, useDraft, type DraftController } from 'bingox/memory'

afterEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  sessionStorage.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

type Mode = 'memory' | 'session' | 'local'
function open(storage: Mode, id: string, account = 'alice', version = 1) {
  let draft!: DraftController
  let write!: (v: string) => void
  let read!: () => string
  function Editor() {
    let note = remember('base')
    let items = remember([{ name: 'base' }])
    write = (v: string) => {
      note = v
      items[0].name = v
    }
    read = () => note + ' ' + items[0].name
    draft = useDraft()
    return (
      <p>
        {note} {items[0].name}
      </p>
    )
  }
  const stop = mount(
    () => (
      <Remember id={id} account={account} version={version} storage={storage} ttl="5m">
        <Editor />
      </Remember>
    ),
    document.createElement('div'),
  )
  return { read, write, draft, stop }
}

for (const storage of ['memory', 'session', 'local'] as const) {
  it('accepts only the newest snapshot and restores a deep baseline in ' + storage, async () => {
    const e = open(storage, 'save')
    e.write('first')
    const first = e.draft.beginSave()
    e.write('second')
    const second = e.draft.beginSave()
    e.write('third')
    await nextTick()
    expect(first()).toBe(false)
    expect(second()).toBe(true)
    expect(second()).toBe(false)
    expect(e.read()).toBe('third third')
    const late = e.draft.beginSave()
    e.draft.discard()
    expect(late()).toBe(false)
    expect(e.read()).toBe('second second')
    e.stop()
    const clean = open(storage, 'save')
    expect(clean.read()).toBe('base base')
    clean.stop()
  })
  it('retains newer edits and clears only one restored identity in ' + storage, async () => {
    const scopes = [
      ['a', 'alice', 1],
      ['a', 'bob', 1],
      ['b', 'alice', 1],
      ['a', 'alice', 2],
    ] as const
    for (const [id, owner, version] of scopes) {
      const e = open(storage, id, owner, version)
      e.write('pending')
      const acknowledge = e.draft.beginSave()
      e.write('later')
      expect(acknowledge()).toBe(true)
      e.stop()
    }
    const e = open(storage, 'a')
    expect(e.read()).toBe('later later')
    e.write('discarded')
    e.draft.discard()
    expect(e.read()).toBe('base base')
    const late = e.draft.beginSave()
    e.stop()
    expect(late()).toBe(false)
    await nextTick()
    for (const [id, owner, version] of scopes) {
      const next = open(storage, id, owner, version)
      expect(next.read()).toBe(
        id === 'a' && owner === 'alice' && version === 1 ? 'base base' : 'later later',
      )
      next.draft.discard()
      next.stop()
    }
  })
  it('removes an accepted draft and allows future edits in ' + storage, async () => {
    const e = open(storage, 'accepted')
    e.write('accepted')
    await nextTick()
    expect(e.draft.beginSave()()).toBe(true)
    if (storage !== 'memory') expect(window[(storage + 'Storage') as 'localStorage'].length).toBe(0)
    e.write('newer')
    e.stop()
    const current = open(storage, 'accepted')
    expect(current.read()).toBe('newer newer')
    current.draft.discard()
    current.stop()
  })
}
it('cancels a pending DOM draft and a stale save when discarding', async () => {
  vi.useFakeTimers()
  let draft!: DraftController
  function Note() {
    let note = remember('old')
    const form = createForm(
      () => ({ note }),
      (saved) => {
        note = saved.note
      },
    )
    draft = useDraft(form)
    return (
      <form ref={form.ref}>
        <input name="note" bind:value={note} debounce={100} />
        <p>{note}</p>
      </form>
    )
  }
  const host = document.createElement('div')
  document.body.append(host)
  const stop = mount(
    () => (
      <Remember id="reset" storage="session">
        <Note />
      </Remember>
    ),
    host,
  )
  const input = host.querySelector('input')!
  function edit(text: string) {
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  edit('accepted')
  vi.advanceTimersByTime(100)
  await nextTick()
  expect(draft.beginSave()()).toBe(true)
  const late = draft.beginSave()
  edit('unsent')
  draft.discard()
  expect(late()).toBe(false)
  vi.advanceTimersByTime(200)
  await nextTick()
  expect(input.value).toBe('accepted')
  expect(host.textContent).toBe('accepted')
  stop()
  expect(sessionStorage.length).toBe(0)
})
it('does not resurrect a discarded draft when the storage API refuses deletion', async () => {
  const e = open('session', 'failed')
  e.write('old')
  await nextTick()
  const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw Error('denied')
  })
  e.draft.discard()
  e.stop()
  const next = open('session', 'failed')
  expect(next.read()).toBe('base base')
  next.stop()
  const later = open('session', 'failed')
  expect(later.read()).toBe('base base')
  later.stop()
  remove.mockRestore()
})
it('discards restored fields even if the form was initialized from the draft', async () => {
  let draft!: DraftController
  function Editor() {
    let note = remember('base')
    const form = createForm(
      () => ({ note }),
      (saved) => {
        note = saved.note
      },
    )
    draft = useDraft(form)
    return (
      <form ref={form.ref}>
        <input name="note" bind:value={note} />
        <p>{form.dirty ? 'dirty' : 'clean'}</p>
      </form>
    )
  }
  const host = document.createElement('div')
  const start = () =>
    mount(
      () => (
        <Remember id="restored" storage="session">
          <Editor />
        </Remember>
      ),
      host,
    )
  const stop = start()
  const node = host.querySelector('input')!
  node.value = 'draft'
  node.dispatchEvent(new Event('input', { bubbles: true }))
  stop()
  const done = start()
  expect(host.querySelector('input')!.value).toBe('draft')
  draft.discard()
  await nextTick()
  expect(host.querySelector('input')!.value).toBe('base')
  expect(host.textContent).toBe('clean')
  done()
  expect(sessionStorage.length).toBe(0)
})
it('needs an explicit boundary on the client', () => {
  expect(() => createRoot(() => useDraft())).toThrow(/Remember/)
})

function managedEditor(storage: Mode = 'local') {
  let receipt!: () => boolean
  let draft!: DraftController
  let edit!: (note: string) => void
  const host = document.createElement('div')
  document.body.append(host)
  function Form() {
    let note = remember('base', { key: 'guarded-note' })
    const form = createForm(
      () => ({ note }),
      (saved) => {
        note = saved.note
      },
      { note: 'base' },
    )
    draft = useDraft(form)
    edit = (text) => {
      note = text
    }
    return (
      <form ref={form.ref}>
        <input name="note" bind:value={note} />
        <output>{form.dirty ? 'dirty' : 'clean'}</output>
        <button
          type="button"
          onClick={() => {
            receipt = draft.beginSave()
          }}
        >
          Save
        </button>
        <button type="button" onClick={() => form.reset()}>
          Reset
        </button>
      </form>
    )
  }
  const stop = mount(
    () => (
      <Remember id="cross-tab" account="North" storage={storage}>
        <Form />
      </Remember>
    ),
    host,
  )
  return {
    host,
    edit,
    stop,
    draft,
    read: () => host.querySelector('input')!.value,
    save() {
      host.querySelector('button')!.click()
      return receipt
    },
  }
}

it.each(['acknowledge', 'discard', 'edit again', 'native reset', 'programmatic reset'] as const)(
  'preserves a different tab’s newer local draft on %s',
  async (operation) => {
    const editor = managedEditor()
    editor.edit('submitted')
    await nextTick()
    const accept = editor.save()
    if (operation === 'edit again') {
      editor.edit('local follow-up')
      await nextTick()
    }
    const key = localStorage.key(0)!
    const newer = JSON.stringify({ data: JSON.stringify('other tab'), expires: 0 })
    localStorage.setItem(key, newer)
    if (operation === 'discard') editor.draft.discard()
    else if (operation === 'native reset') editor.host.querySelector('form')!.reset()
    else if (operation === 'programmatic reset') editor.host.querySelectorAll('button')[1].click()
    else expect(accept()).toBe(true)
    editor.stop()
    expect(localStorage.getItem(key)).toBe(newer)
    const next = managedEditor()
    expect(next.read()).toBe('other tab')
    next.stop()
  },
)

it.each(['native', 'programmatic'] as const)(
  'rejects a draft receipt after a %s form reset',
  async (kind) => {
    const editor = managedEditor()
    editor.edit('accepted')
    expect(editor.save()()).toBe(true)
    editor.edit('obsolete')
    await nextTick()
    const stale = editor.save()
    if (kind === 'native') editor.host.querySelector('form')!.reset()
    else editor.host.querySelectorAll('button')[1].click()
    expect(editor.read()).toBe('accepted')
    expect(stale()).toBe(false)
    editor.edit('unsaved')
    editor.draft.discard()
    expect(editor.read()).toBe('accepted')
    expect(editor.host.querySelector('output')!.textContent).toBe('clean')
    editor.stop()
    expect(localStorage.length).toBe(0)
  },
)

it.each(['session', 'local'] as const)(
  'persists new edits before unmount after repeated managed discards in %s',
  async (storage) => {
    const editor = managedEditor(storage)
    const area = storage === 'session' ? sessionStorage : localStorage
    try {
      for (const value of ['first', 'second']) {
        editor.edit('to discard')
        await nextTick()
        const obsolete = editor.save()
        editor.draft.discard()
        await nextTick()
        expect(editor.read()).toBe('base')
        expect(area.length).toBe(0)
        editor.edit(value)
        await nextTick()
        expect(obsolete()).toBe(false)
        // Do not stop the original editor. Its cleanup saves a snapshot,
        // which would mask a detached persistence effect on a real reload.
        expect(area.length).toBe(1)
        const record = JSON.parse(area.getItem(area.key(0)!)!)
        expect(JSON.parse(record.data)).toBe(value)
      }
    } finally {
      editor.stop()
    }
  },
)
