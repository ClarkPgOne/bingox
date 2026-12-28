import { afterEach, expect, it, vi } from 'vitest'
import { reactive } from '@bingox/store'
import {
  computed,
  createRoot,
  effect,
  flushSync,
  mount,
  nextTick,
  onCleanup,
  signal,
  untrack,
} from 'bingox'
import { inject, provide } from 'bingox/components'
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

function shippingEditor(storage: Mode, id: string, accepted = false) {
  const ship = signal(false)
  const requested = signal(false)
  let draft!: DraftController
  let read!: () => string
  let write!: (line: string) => void
  let snapshot!: () => { ship: boolean; address: string }
  let dirty!: () => boolean
  let edited!: () => readonly string[]
  let reset!: () => void
  let onReset: (() => void) | undefined

  function Address() {
    let address = remember(accepted ? 'accepted' : '', { key: 'address' })
    read = () => address
    write = (line) => {
      address = line
    }
    return <input name="address" bind:value={address} />
  }
  function Editor() {
    const form = createForm(
      () => ({ ship: ship.value, address: ship.value ? read() : '' }),
      (saved) => {
        if (ship.value) write(saved.address)
        ship.value = saved.ship
        onReset?.()
      },
      { ship: accepted, address: accepted ? 'accepted' : '' },
    )
    draft = useDraft(form)
    effect(() => {
      if (requested.value) draft.discard()
    })
    snapshot = form.snapshot
    dirty = () => form.dirty
    edited = () => form.edited
    reset = form.reset
    return <form ref={form.ref}>{ship.value ? <Address /> : null}</form>
  }
  const stop = mount(
    () => (
      <Remember id={id} storage={storage}>
        <Editor />
      </Remember>
    ),
    document.body,
  )
  function show(visible: boolean) {
    ship.value = visible
    flushSync()
  }
  show(true)
  write('unsaved')
  flushSync()
  return {
    draft,
    requested,
    stop,
    show,
    snapshot,
    dirty,
    edited,
    reset,
    edit: (line: string) => write(line),
    duringReset(callback: () => void) {
      onReset = callback
    },
  }
}

for (const storage of ['memory', 'session', 'local'] as const) {
  it.each([false, true])(
    'corrects the implicit ' + storage + ' baseline independently of remounts (scheduled: %s)',
    (scheduled) => {
      const id = 'discard-siblings-' + scheduled
      const start = () => {
        const visible = signal(true)
        const requested = signal(false)
        let readZip = () => ''
        let writeZip: (value: string) => void = () => {}
        let edit!: (value: string) => void
        let draft!: DraftController
        let form!: ReturnType<typeof createForm<{ note: string; visible: boolean; zip: string }>>
        function Extra() {
          let zip = remember('', { key: 'postal' })
          readZip = () => zip
          writeZip = (value) => {
            zip = value
          }
          return <input name="zip" bind:value={zip} />
        }
        function Editor() {
          let note = remember('base', { key: 'memo' })
          edit = (value) => {
            note = value
          }
          form = createForm(
            () => ({ note, visible: visible.value, zip: visible.value ? readZip() : '' }),
            (saved) => {
              if (visible.value) writeZip(saved.zip)
              note = saved.note
              visible.value = saved.visible
            },
          )
          draft = useDraft(form)
          effect(() => {
            if (requested.value) draft.discard()
          })
          return <form ref={form.ref}>{visible.value ? <Extra /> : null}</form>
        }
        const stop = mount(
          () => (
            <Remember id={id} storage={storage}>
              <Editor />
            </Remember>
          ),
          document.body,
        )
        return {
          edit,
          stop,
          form,
          visible,
          requested,
          draft,
          zip: (value: string) => writeZip(value),
        }
      }
      const first = start()
      first.edit('unaccepted')
      first.stop()
      for (const zip of ['', 'unsaved']) {
        const current = start()
        try {
          expect(current.form.snapshot().note).toBe('unaccepted')
          current.zip(zip)
          flushSync()
          current.visible.value = false
          flushSync()
          if (scheduled) current.requested.value = true
          else current.draft.discard()
          flushSync()
          expect(current.form.snapshot()).toEqual({ note: 'base', visible: true, zip })
          expect(current.form.dirty).toBe(!!zip)
          expect(current.form.edited).toEqual(zip ? ['zip'] : [])
          current.form.reset()
          expect(current.form.snapshot()).toEqual({ note: 'base', visible: true, zip: '' })
          expect(current.form.dirty).toBe(false)
          if (!zip) current.edit('unaccepted')
        } finally {
          current.stop()
        }
      }
      const reopened = start()
      try {
        expect(reopened.form.snapshot()).toEqual({ note: 'base', visible: true, zip: '' })
      } finally {
        reopened.stop()
      }
    },
  )
  it.each(
    ['declared', 'auto', 'signal', 'adapter', 'computed adapter', 'computed object'].flatMap(
      (source) => [false, true].map((scheduled) => ({ source, scheduled })),
    ),
  )(
    'ignores a released ' +
      storage +
      ' $source reader when discarding a remembered switch (scheduled: $scheduled)',
    ({ source, scheduled }) => {
      const id = 'discard-return-' + source + scheduled
      const start = () => {
        const requested = signal(false)
        let readZip = () => ''
        let writeZip: (value: string) => void = () => {}
        const note = signal('unaccepted')
        let show!: (visible: boolean) => void
        let draft!: DraftController
        let form!: ReturnType<typeof createForm<{ ship: boolean; zip: string; note: string }>>
        const observed: string[] = []
        const assignments: string[] = []
        function Automatic() {
          let postal = ''
          const trimmed = computed(() => postal.trim())
          readZip = () => trimmed.value
          writeZip = (value) => {
            postal = value
          }
          effect(() => observed.push(trimmed.value))
          return <input name="zip" bind:value={postal} />
        }
        function Manual() {
          const raw = signal('')
          const reader = remember.cell(
            source === 'signal'
              ? raw
              : {
                  get value() {
                    return raw.value
                  },
                  set value(value) {
                    assignments.push(value)
                    raw.value = value
                  },
                },
            'address',
          )
          const postal = source === 'signal' ? raw : reader
          const trim = () => postal.value.trim()
          const trimmed = source === 'computed adapter' ? computed(trim) : undefined
          readZip = trimmed ? () => trimmed.value : trim
          writeZip = (value) => {
            postal.value = value
          }
          effect(() => observed.push(readZip()))
          return <input name="zip" bind:value={postal.value} />
        }
        function Declared() {
          let postal = remember('', { key: 'address' })
          readZip = () => postal.trim()
          writeZip = (value) => {
            postal = value
          }
          return <input name="zip" bind:value={postal} />
        }
        function Address() {
          let address = remember({ postal: '' }, { key: 'address' })
          const trimmed = computed(() => address.postal.trim())
          readZip = () => trimmed.value
          writeZip = (value) => {
            address.postal = value
          }
          // Warm the live cache before the parent infers the incoming default.
          effect(() => observed.push(trimmed.value))
          return <input name="zip" bind:value={address.postal} />
        }
        const Extra =
          source === 'declared'
            ? Declared
            : source === 'auto'
              ? Automatic
              : source === 'computed object'
                ? Address
                : Manual
        function Editor() {
          let ship = remember(true, { key: 'shipping' })
          remember.cell(note, 'note')
          show = (visible) => {
            ship = visible
            flushSync()
          }
          form = createForm(
            () => ({ ship, note: note.value, zip: ship ? readZip() : '' }),
            (saved) => {
              if (ship) writeZip(saved.zip)
              note.value = saved.note
              ship = saved.ship
            },
          )
          draft = useDraft(form)
          effect(() => {
            if (requested.value) draft.discard()
          })
          return <form ref={form.ref}>{ship ? <Extra /> : null}</form>
        }
        const stop = mount(
          () => (
            <Remember id={id} storage={storage} include={['postal']}>
              <Editor />
            </Remember>
          ),
          document.body,
        )
        return {
          form,
          draft,
          requested,
          observed,
          assignments,
          show,
          note,
          edit: (value: string) => writeZip(value),
          stop,
        }
      }
      const first = start()
      // A live field can reset to the very same text as the unaccepted child.
      first.note.value = ''
      first.edit(' unaccepted ')
      first.show(false)
      first.stop()
      const current = start()
      try {
        expect(current.form.snapshot()).toEqual({ ship: false, note: '', zip: '' })
        // The parent still holds the last child reader while the next one mounts.
        current.show(true)
        current.show(false)
        current.observed.length = current.assignments.length = 0
        if (scheduled) current.requested.value = true
        else current.draft.discard()
        flushSync()
        expect(current.form.snapshot()).toEqual({
          ship: true,
          note: 'unaccepted',
          zip: 'unaccepted',
        })
        expect(document.querySelector('input')!.value).toBe(' unaccepted ')
        expect(current.form.dirty).toBe(true)
        expect(current.form.edited).toEqual(['zip'])
        if (source !== 'declared') expect(current.observed).toEqual(['unaccepted'])
        if (source.endsWith('adapter')) expect(current.assignments).toEqual([' unaccepted '])
        current.form.reset()
        expect(current.form.snapshot()).toEqual({ ship: true, note: 'unaccepted', zip: '' })
        expect(current.form.dirty).toBe(false)
        expect(document.querySelector('input')!.value).toBe('')
      } finally {
        current.stop()
      }
      const reopened = start()
      try {
        expect(reopened.form.snapshot()).toEqual({ ship: true, note: 'unaccepted', zip: '' })
        expect(reopened.form.dirty).toBe(false)
      } finally {
        reopened.stop()
      }
    },
  )

  it.each([false, true])(
    'uses the incoming ' + storage + ' key for implicit defaults (scheduled: %s)',
    (scheduled) => {
      for (const [home, initial] of [
        ['', ''],
        ['Office', ''],
        ['Office', 'Home'],
      ]) {
        const id = 'destinations-' + scheduled + home + initial
        const start = () => {
          const request = signal(false)
          let show!: (value: boolean) => void
          let select!: (value: boolean) => void
          let read = () => ''
          let write: (value: string) => void = () => {}
          let draft!: DraftController
          let form!: ReturnType<
            typeof createForm<{ visible: boolean; office: boolean; label: string }>
          >
          function Label(props: { office: boolean }) {
            let label = remember(props.office ? 'Office' : initial, {
              key: props.office ? 'office' : 'home',
            })
            read = () => label
            write = (value) => {
              label = value
            }
            return <input name="label" bind:value={label} />
          }
          function Editor() {
            let visible = remember(true)
            let office = remember(false)
            show = (value) => {
              visible = value
              flushSync()
            }
            select = (value) => {
              office = value
            }
            form = createForm(
              () => ({ visible, office, label: visible ? read() : '' }),
              (saved) => {
                if (visible) write(saved.label)
                office = saved.office
                visible = saved.visible
              },
            )
            draft = useDraft(form)
            effect(() => {
              if (request.value) draft.discard()
            })
            return <form ref={form.ref}>{visible ? <Label office={office} /> : null}</form>
          }
          const stop = mount(
            () => (
              <Remember id={id} storage={storage}>
                <Editor />
              </Remember>
            ),
            document.body,
          )
          return { stop, draft, form, request, show, select, edit: (value: string) => write(value) }
        }
        const seed = start()
        seed.edit(home)
        seed.show(false)
        seed.select(true)
        seed.show(true)
        expect(seed.form.snapshot().label).toBe('Office')
        seed.edit('')
        seed.show(false)
        seed.stop()
        const current = start()
        try {
          current.show(true)
          current.show(false)
          if (scheduled) current.request.value = true
          else current.draft.discard()
          flushSync()
          expect(current.form.snapshot()).toEqual({ visible: true, office: false, label: home })
          expect(current.form.edited).toEqual(home ? ['label'] : [])
          expect(current.form.dirty).toBe(!!home)
          current.form.reset()
          expect(document.querySelector('input')!.value).toBe(initial)
          expect(current.form.dirty).toBe(false)
        } finally {
          current.stop()
        }
        const reopened = start()
        try {
          expect(reopened.form.snapshot().label).toBe(initial)
          reopened.show(false)
          reopened.select(true)
          reopened.show(true)
          expect(reopened.form.snapshot().label).toBe('')
        } finally {
          reopened.stop()
        }
      }
    },
  )

  it.each([false, true])(
    'keeps a restored ' + storage + ' address dirty when discard reveals it (scheduled: %s)',
    (scheduled) => {
      const editor = shippingEditor(storage, 'restore-address-' + scheduled, true)
      try {
        editor.show(false)
        const stale = editor.draft.beginSave()
        if (scheduled) editor.requested.value = true
        else editor.draft.discard()
        flushSync()
        expect(stale()).toBe(false)
        expect(editor.snapshot()).toEqual({ ship: true, address: 'unsaved' })
        expect(editor.dirty()).toBe(true)
        expect(editor.edited()).toEqual(['address'])
        editor.reset()
        expect(editor.snapshot()).toEqual({ ship: true, address: 'accepted' })
        expect(editor.dirty()).toBe(false)
      } finally {
        editor.stop()
      }
    },
  )

  it.each([true, false])(
    'discards only the ' + storage + ' fields mounted at entry (address visible: %s)',
    (visible) => {
      const editor = shippingEditor(storage, 'shipping-' + visible)
      try {
        const field = document.querySelector('input')!
        if (!visible) editor.show(false)
        expect(field.isConnected).toBe(visible)
        expect(editor.snapshot().address).toBe(visible ? 'unsaved' : '')
        const late = editor.draft.beginSave()
        editor.draft.discard()
        expect(late()).toBe(false)
        expect(document.querySelector('input')).toBeNull()
        expect(editor.dirty()).toBe(false)
        if (storage !== 'memory')
          expect((storage === 'session' ? sessionStorage : localStorage).length).toBe(
            visible ? 0 : 1,
          )
        editor.show(true)
        expect(editor.snapshot().address).toBe(visible ? '' : 'unsaved')
      } finally {
        editor.stop()
      }
    },
  )

  it.each([true, false])(
    'keeps a new ' + storage + ' owner mounted by reset (previous owner visible: %s)',
    (visible) => {
      const editor = shippingEditor(storage, 'replacement-' + visible)
      try {
        // Memory does its first write on unmount.
        editor.show(false)
        if (visible) editor.show(true)
        let restored: string | undefined
        editor.duringReset(() => {
          flushSync()
          editor.show(true)
          restored = editor.snapshot().address
          editor.edit('replacement edit')
          flushSync()
        })
        editor.draft.discard()
        expect(restored).toBe(visible ? '' : 'unsaved')
        expect(editor.snapshot().address).toBe('replacement edit')
        expect(editor.dirty()).toBe(true)
        if (storage !== 'memory') {
          const area = storage === 'session' ? sessionStorage : localStorage
          const record = JSON.parse(area.getItem(area.key(0)!)!)
          expect(JSON.parse(record.data)).toBe('replacement edit')
        }
        editor.show(false)
        editor.show(true)
        expect(editor.snapshot().address).toBe('replacement edit')
      } finally {
        editor.stop()
      }
    },
  )
}

it('rebases an incoming field without accepting a later edit to an ordinary computed sibling', () => {
  const start = () => {
    const requested = signal(false)
    const body = signal('base')
    let hide!: () => void
    let read = () => ''
    let write: (value: string) => void = () => {}
    let form!: ReturnType<typeof createForm<{ ship: boolean; address: string; title: string }>>
    function Address() {
      let address = remember('Home')
      read = () => address
      write = (value) => {
        address = value
      }
      return <input name="address" bind:value={address} />
    }
    function Editor() {
      let ship = remember(true)
      hide = () => {
        ship = false
      }
      const title = computed(() => body.value.toUpperCase())
      form = createForm(
        () => ({ ship, address: ship ? read() : '', title: title.value }),
        (saved) => {
          if (ship) write(saved.address)
          ship = saved.ship
          body.value = saved.title.toLowerCase()
        },
      )
      const draft = useDraft(form)
      effect(() => {
        if (requested.value) {
          draft.discard()
          body.value = 'newer'
        }
      })
      return <form ref={form.ref}>{ship ? <Address /> : null}</form>
    }
    const stop = mount(
      () => (
        <Remember id="computed-sibling">
          <Editor />
        </Remember>
      ),
      document.body,
    )
    return { stop, form, requested, hide }
  }
  const seed = start()
  seed.hide()
  seed.stop()
  const editor = start()
  try {
    expect(editor.form.snapshot().ship).toBe(false)
    editor.requested.value = true
    flushSync()
    expect(editor.form.snapshot()).toEqual({ ship: true, address: 'Home', title: 'NEWER' })
    expect(editor.form.edited).toEqual(['title'])
    editor.form.reset()
    expect(editor.form.snapshot()).toEqual({ ship: true, address: 'Home', title: 'BASE' })
    expect(editor.form.dirty).toBe(false)
  } finally {
    editor.stop()
  }
})

it('preserves a peer update to a slot released during discard', () => {
  const editor = shippingEditor('local', 'peer-shipping')
  try {
    const key = Object.keys(localStorage).find((key) => key.endsWith(',"address"]'))!
    const newer = JSON.stringify({ data: JSON.stringify('other tab'), expires: 0 })
    editor.duringReset(() => localStorage.setItem(key, newer))
    editor.draft.discard()
    expect(localStorage.getItem(key)).toBe(newer)
    editor.show(true)
    expect(editor.snapshot().address).toBe('other tab')
  } finally {
    editor.stop()
  }
})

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
it('infers the restored default when a form reads the signal behind an adapter', () => {
  const start = () => {
    const note = signal('base')
    let form!: ReturnType<typeof createForm<{ note: string }>>
    let draft!: DraftController
    function Editor() {
      remember.cell(
        {
          get value() {
            return note.value
          },
          set value(next) {
            note.value = next
          },
        },
        'note',
      )
      form = createForm(
        () => ({ note: note.value }),
        (saved) => {
          note.value = saved.note
        },
      )
      draft = useDraft(form)
      return null
    }
    const stop = mount(
      () => (
        <Remember id="discard-adapter">
          <Editor />
        </Remember>
      ),
      document.body,
    )
    return { stop, form, draft, note }
  }
  const seed = start()
  seed.note.value = 'draft'
  seed.stop()
  const editor = start()
  try {
    expect(editor.note.value).toBe('draft')
    editor.draft.discard()
    expect(editor.note.value).toBe('base')
    expect(editor.form.dirty).toBe(false)
    editor.form.reset()
    expect(editor.note.value).toBe('base')
  } finally {
    editor.stop()
  }
})

it('restores the original set of implicit model keys when discarding a draft', () => {
  const start = () => {
    let draft!: DraftController
    let form!: ReturnType<typeof createForm<{ id: string; detail?: string }>>
    let expand!: () => void
    function Editor() {
      let expanded = remember(false)
      expand = () => {
        expanded = true
      }
      form = createForm(
        () => (expanded ? { id: 'id', detail: 'extra' } : { id: 'id' }),
        (saved) => {
          expanded = Object.hasOwn(saved, 'detail')
        },
      )
      draft = useDraft(form)
      return <form ref={form.ref} />
    }
    const stop = mount(
      () => (
        <Remember id="discard-shape">
          <Editor />
        </Remember>
      ),
      document.body,
    )
    return { draft, form, expand, stop }
  }
  const initial = start()
  initial.expand()
  initial.stop()
  const editor = start()
  try {
    expect(editor.form.snapshot()).toEqual({ id: 'id', detail: 'extra' })
    editor.draft.discard()
    expect(editor.form.snapshot()).toEqual({ id: 'id' })
    expect(editor.form.edited).toEqual([])
    editor.form.reset()
    expect(editor.form.snapshot()).toEqual({ id: 'id' })
  } finally {
    editor.stop()
  }
})

it('needs an explicit boundary on the client', () => {
  expect(() => createRoot(() => useDraft())).toThrow(/Remember/)
})

it('releases a receipt when snapshot starts a newer save', () => {
  let draft!: DraftController
  let nested!: () => boolean
  let reenter = false
  let note = 'base'
  function Editor() {
    const form = createForm(
      () => {
        if (reenter) {
          reenter = false
          nested = draft.beginSave()
        }
        return { note }
      },
      (saved) => {
        note = saved.note
      },
    )
    draft = useDraft(form)
    return (
      <form ref={form.ref}>
        <input name="note" value={note} />
      </form>
    )
  }
  const host = document.createElement('div')
  document.body.append(host)
  const stop = mount(
    () => (
      <Remember id="reentrant-snapshot">
        <Editor />
      </Remember>
    ),
    host,
  )
  try {
    note = 'submitted'
    reenter = true
    const outer = draft.beginSave()
    expect(outer()).toBe(false)
    expect(nested()).toBe(true)
  } finally {
    stop()
  }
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

it.each([true, false])(
  'rejects receipts from a remounted field (managed form: %s)',
  async (managed) => {
    const show = signal(true)
    let draft!: DraftController
    let read!: () => string
    let write!: (s: string) => void
    function Note() {
      let note = remember('base', { key: 'note' })
      read = () => note
      write = (s) => {
        note = s
      }
      return <input name="note" bind:value={note} />
    }
    function Panel() {
      const form = createForm(
        () => ({ note: read?.() ?? 'base' }),
        (s) => write(s.note),
        { note: 'base' },
      )
      draft = useDraft(managed ? form : undefined)
      return (
        <form ref={form.ref}>
          {show.value ? <Note /> : null}
          <output>{form.dirty ? 'dirty' : 'clean'}</output>
        </form>
      )
    }
    const stop = mount(
      () => (
        <Remember id="managed-remount" storage="session">
          <Panel />
        </Remember>
      ),
      document.body,
    )
    try {
      write('submitted')
      await nextTick()
      const stale = draft.beginSave()
      show.value = false
      await nextTick()
      show.value = true
      await nextTick()
      expect(read()).toBe('submitted')
      write('later')
      await nextTick()
      expect(stale()).toBe(false)
      expect(read()).toBe('later')
      expect(sessionStorage.length).toBe(1)
      expect(draft.beginSave()()).toBe(true)
      expect(sessionStorage.length).toBe(0)
      if (managed) {
        write('edited')
        await nextTick()
        document.querySelector('form')!.reset()
        await nextTick()
        expect(read()).toBe('later')
      }
      write('edited again')
      await nextTick()
      draft.discard()
      await nextTick()
      expect(read()).toBe('later')
      if (managed) expect(document.querySelector('output')!.textContent).toBe('clean')
    } finally {
      stop()
    }
  },
)

for (const storage of ['local', 'session'] as const) {
  it.each(['retry', 'unavailable', 'peer'] as const)(
    'guards a newer edit across a failed ' + storage + ' read (%s)',
    async (mode) => {
      const editor = managedEditor(storage)
      const area = storage === 'local' ? localStorage : sessionStorage
      editor.edit('sent')
      await nextTick()
      const key = area.key(0)!
      const accept = editor.save()
      const get = vi.spyOn(Storage.prototype, 'getItem')
      const fail = () => {
        throw Error('storage unavailable')
      }
      if (mode === 'retry') get.mockImplementationOnce(fail)
      else get.mockImplementation(fail)
      editor.edit('later')
      expect(accept()).toBe(true)
      expect(get).toHaveBeenCalled()
      if (mode === 'peer')
        area.setItem(key, JSON.stringify({ data: JSON.stringify('other tab'), expires: 0 }))
      await nextTick()
      editor.stop()
      get.mockRestore()
      if (mode === 'retry')
        expect(JSON.parse(area.getItem(key)!).data).toBe(JSON.stringify('later'))
      const next = managedEditor(storage)
      expect(next.read()).toBe(mode === 'peer' ? 'other tab' : 'later')
      next.stop()
    },
  )
}

// A value first seen after a storage outage is not the value this editor
// restored. It can belong to a different editor using the same draft key.
it.each(['discard', 'save', 'follow-up'] as const)(
  'protects a previously unseen peer draft on %s after storage access resumes',
  async (operation) => {
    const blocked = () => {
      throw new Error('storage unavailable')
    }
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
    const first = managedEditor()
    first.edit('offline')
    first.stop()
    const key = write.mock.calls[0][0]
    read.mockRestore()
    write.mockRestore()
    const peer = JSON.stringify({ data: JSON.stringify('peer'), expires: 0 })
    localStorage.setItem(key, peer)
    const restored = managedEditor()
    try {
      expect(restored.read()).toBe('offline')
      if (operation === 'discard') restored.draft.discard()
      else {
        const accept = restored.save()
        if (operation === 'follow-up') restored.edit('later')
        expect(accept()).toBe(true)
      }
      await nextTick()
    } finally {
      restored.stop()
    }
    expect(localStorage.getItem(key)).toBe(peer)
    const next = managedEditor()
    expect(next.read()).toBe(operation === 'follow-up' ? 'later' : 'peer')
    next.stop()
    if (operation === 'follow-up') {
      localStorage.setItem(key, JSON.stringify({ data: JSON.stringify('newer'), expires: 0 }))
      const fresh = managedEditor()
      expect(fresh.read()).toBe('newer')
      fresh.stop()
    }
  },
)

it("does not claim another tab's newer value when a draft write fails", async () => {
  const editor = managedEditor()
  editor.edit('first')
  await nextTick()
  const key = localStorage.key(0)!
  const peer = JSON.stringify({ data: JSON.stringify('peer'), expires: 0 })
  localStorage.setItem(key, peer)
  const fail = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  editor.edit('failed')
  editor.stop()
  fail.mockRestore()
  const next = managedEditor()
  expect(next.read()).toBe('failed')
  next.draft.discard()
  next.stop()
  expect(localStorage.getItem(key)).toBe(peer)
})

it.each(['session', 'local'] as const)(
  'keeps a same-task follow-up edit when the initial %s read fails',
  async (storage) => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => {
      throw new Error('storage unavailable')
    })
    const editor = managedEditor(storage)
    editor.edit('sent')
    const accept = editor.save()
    editor.edit('later')
    expect(accept()).toBe(true)
    await nextTick()
    editor.stop()
    const restored = managedEditor(storage)
    expect(restored.read()).toBe('later')
    restored.stop()
  },
)

it('accepts a follow-up edit in the same task that removed an expired draft', () => {
  vi.useFakeTimers()
  const first = open('local', 'expired-note')
  first.write('old')
  first.stop()
  vi.advanceTimersByTime(300001)
  const editor = open('local', 'expired-note')
  expect(editor.read()).toBe('base base')
  editor.write('sent')
  const accept = editor.draft.beginSave()
  editor.write('later')
  expect(accept()).toBe(true)
  editor.stop()
  const restored = open('local', 'expired-note')
  expect(restored.read()).toBe('later later')
  restored.stop()
})

it('honors a discard while storage access is blocked for a second time', async () => {
  const editor = managedEditor()
  editor.edit('stale')
  await nextTick()
  const key = localStorage.key(0)!
  const fail = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  editor.edit('offline')
  editor.stop()
  fail.mockRestore()
  const blocked = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError')
  })
  const restored = managedEditor()
  expect(restored.read()).toBe('offline')
  restored.draft.discard()
  restored.stop()
  blocked.mockRestore()
  const next = managedEditor()
  expect(next.read()).toBe('base')
  next.stop()
  localStorage.setItem(key, JSON.stringify({ data: JSON.stringify('peer'), expires: 0 }))
  const peer = managedEditor()
  expect(peer.read()).toBe('peer')
  peer.stop()
})

it('recovers the later local edit when a save first encounters a peer during acknowledgement', () => {
  const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(() => {
    throw new Error('storage unavailable')
  })
  const editor = managedEditor()
  const key = read.mock.calls[0][0]
  read.mockRestore()
  editor.edit('sent')
  const accept = editor.save()
  const peer = JSON.stringify({ data: JSON.stringify('peer'), expires: 0 })
  localStorage.setItem(key, peer)
  editor.edit('later')
  expect(accept()).toBe(true)
  editor.stop()
  expect(localStorage.getItem(key)).toBe(peer)
  const restored = managedEditor()
  expect(restored.read()).toBe('later')
  restored.draft.discard()
  restored.stop()
  expect(localStorage.getItem(key)).toBe(peer)
})

it.each(['capture', 'acknowledgement'] as const)(
  'revokes the whole save when a field unmounts during %s',
  (phase) => {
    let draft!: DraftController
    const name = signal('baseline')
    let remove: (() => void) | undefined
    let disposeField!: () => void
    const markSaved = vi.fn()
    function Editor() {
      draft = useDraft({ snapshot: () => ({}), markSaved, reset() {} })
      remember.cell(name, 'name')
      disposeField = createRoot((dispose) => {
        remember.cell(
          signal({
            get label() {
              const stop = remove
              remove = undefined
              stop?.()
              return 'label'
            },
          }),
          'label',
        )
        return dispose
      })
      return null
    }
    const stop = mount(
      () => (
        <Remember id={'unmount-' + phase}>
          <Editor />
        </Remember>
      ),
      document.createElement('div'),
    )
    try {
      name.value = 'submitted'
      if (phase === 'capture') remove = disposeField
      const accept = draft.beginSave()
      if (phase === 'acknowledgement') remove = disposeField
      expect(accept()).toBe(false)
      expect(markSaved).not.toHaveBeenCalled()
      draft.discard()
      expect(name.value).toBe('baseline')
      expect(draft.beginSave()()).toBe(true)
    } finally {
      stop()
    }
  },
)

for (const storage of ['local', 'session'] as const) {
  const disk = storage === 'local' ? localStorage : sessionStorage
  it.each(['before', 'after'])(
    'masks the released ' + storage + ' draft when reopened %s physical removal',
    (when) => {
      const editor = shippingEditor(storage, 'reopen-while-removing')
      try {
        const remove = Storage.prototype.removeItem
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(function (
          this: Storage,
          key,
        ) {
          if (when === 'before') editor.show(true)
          remove.call(this, key)
          if (when === 'after') editor.show(true)
        })
        editor.draft.discard()
        expect(disk.length).toBe(0)
        expect(editor.snapshot()).toEqual({ ship: true, address: '' })
        expect(document.querySelector('input')!.value).toBe('')
      } finally {
        editor.stop()
      }
    },
  )

  it.each(['before', 'after'])(
    'keeps a new ' + storage + ' edit across repeated remounts %s physical removal',
    (when) => {
      const editor = shippingEditor(storage, 'edit-while-removing')
      try {
        const remove = Storage.prototype.removeItem
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(function (
          this: Storage,
          key,
        ) {
          if (when === 'after') remove.call(this, key)
          editor.show(true)
          editor.edit('newer')
          flushSync()
          editor.show(false)
          editor.show(true)
          if (when === 'before') remove.call(this, key)
        })
        editor.draft.discard()
        expect(editor.snapshot().address).toBe('newer')
        expect(document.querySelector('input')!.value).toBe('newer')
        expect(JSON.parse(disk.getItem(disk.key(0)!)!).data).toBe('"newer"')
        // The last owner must know which bytes the queued write persisted.
        expect(editor.draft.beginSave()()).toBe(true)
        expect(disk.length).toBe(0)
      } finally {
        editor.stop()
      }
    },
  )

  it.each(
    ['before', 'after'].flatMap((when) =>
      ['empty', 'peer', 'same bytes'].map((slot) => ({ when, slot })),
    ),
  )(
    'checks the queued ' + storage + ' acknowledgement across remounts $when removal ($slot)',
    ({ when, slot }) => {
      const editor = shippingEditor(storage, 'acknowledge-while-removing')
      try {
        const key = disk.key(0)!
        const old = disk.getItem(key)!
        const peer =
          slot === 'same bytes' ? old : JSON.stringify({ data: '"other tab"', expires: 0 })
        const remove = Storage.prototype.removeItem
        let accepted: boolean | undefined
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(function (
          this: Storage,
          key,
        ) {
          if (when === 'after') remove.call(this, key)
          editor.show(true)
          editor.edit('sent')
          flushSync()
          const acknowledge = editor.draft.beginSave()
          editor.edit('newer')
          flushSync()
          accepted = acknowledge()
          editor.show(false)
          editor.show(true)
          if (when === 'before') remove.call(this, key)
          // A peer may write even identical bytes after the physical deletion.
          if (slot !== 'empty') disk.setItem(key, peer)
        })
        editor.draft.discard()
        expect(accepted).toBe(true)
        expect(editor.snapshot().address).toBe('newer')
        const expected = slot === 'empty' ? 'newer' : slot === 'peer' ? 'other tab' : 'unsaved'
        expect(JSON.parse(disk.getItem(key)!).data).toBe(JSON.stringify(expected))
        editor.show(false)
        editor.show(true)
        expect(editor.snapshot().address).toBe(expected)
      } finally {
        editor.stop()
      }
    },
  )

  it.each(
    ['after', 'cleanup'].flatMap((when) =>
      (['signal', 'remembered', 'reactive', 'proxy-with-restore'] as const).map((kind) => ({
        when,
        kind,
      })),
    ),
  )(
    'keeps a later ' + storage + ' edit dirty during an effect ($when, $kind)',
    ({ when, kind }) => {
      const requested = signal(false)
      const subject = signal('base')
      const body =
        kind === 'reactive' || kind === 'proxy-with-restore'
          ? reactive({ value: 'base' })
          : signal('base')
      let form!: ReturnType<typeof createForm<{ subject: string; body: string }>>
      function Editor() {
        remember.cell(subject, 'subject')
        if (kind === 'remembered') remember.cell(body, 'body')
        form = createForm(
          () => ({ subject: subject.value, body: body.value }),
          (saved) => {
            if (kind !== 'proxy-with-restore') subject.value = saved.subject
            body.value = saved.body
          },
        )
        const draft = useDraft(form)
        effect(() => {
          if (requested.value) {
            draft.discard()
            if (when === 'after') body.value = 'newer'
          }
        })
        return (
          <form ref={form.ref}>
            <input name="body" bind:value={body.value} />
          </form>
        )
      }
      const stop = mount(
        () => (
          <Remember id="later-edit" storage={storage}>
            <Editor />
          </Remember>
        ),
        document.body,
      )
      try {
        subject.value = 'discard-me'
        flushSync()
        if (when === 'cleanup') {
          const remove = Storage.prototype.removeItem
          vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(function (
            this: Storage,
            key,
          ) {
            remove.call(this, key)
            const input = document.querySelector('input')!
            input.value = 'newer'
            input.dispatchEvent(new Event('input', { bubbles: true }))
          })
        }
        requested.value = true
        flushSync()
        expect(form.snapshot()).toEqual({ subject: 'base', body: 'newer' })
        expect(form.edited).toEqual(['body'])
        expect(form.dirty).toBe(true)
        form.reset()
        expect(form.snapshot().body).toBe('base')
      } finally {
        stop()
      }
    },
  )

  it.each(['removed', 'blocked', 'replaced'])(
    'checks the new ' + storage + ' owner after deferred removal (%s)',
    (outcome) => {
      const editor = shippingEditor(storage, 'reopen-' + outcome)
      try {
        const key = disk.key(0)!
        const old = disk.getItem(key)!
        editor.duringReset(() => {
          flushSync()
          editor.show(true)
        })
        if (outcome === 'blocked')
          vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => {
            throw Error('denied')
          })
        editor.draft.discard()
        expect(editor.snapshot().address).toBe('')
        expect(disk.getItem(key)).toBe(outcome === 'blocked' ? old : null)
        const accept = editor.draft.beginSave()
        editor.edit('newer')
        // Even identical bytes are a peer update after a successful removal.
        if (outcome === 'replaced') disk.setItem(key, old)
        expect(accept()).toBe(true)
        flushSync()
        const expected = outcome === 'replaced' ? 'unsaved' : 'newer'
        expect(JSON.parse(disk.getItem(key)!).data).toBe(JSON.stringify(expected))
        editor.show(false)
        editor.show(true)
        expect(editor.snapshot().address).toBe(expected)
      } finally {
        editor.stop()
      }
    },
  )

  it.each(
    ['implicit', 'explicit', 'acknowledged'].flatMap((mode) =>
      [false, true].map((child) => ({ mode, child })),
    ),
  )(
    'keeps a newer sibling edit while clearing ' +
      storage +
      ' drafts (child: $child, $mode baseline)',
    ({ mode, child }) => {
      const start = () => {
        const subject = signal('base')
        const body = signal('base')
        function Zip() {
          let zip = remember('', { key: 'zip' })
          return <input name="zip" bind:value={zip} />
        }
        let draft!: DraftController
        let form!: ReturnType<typeof createForm<{ subject: string; body: string }>>
        function Editor() {
          remember.cell(subject, 'subject')
          remember.cell(body, 'body')
          form = createForm(
            () => ({ subject: subject.value, body: body.value }),
            (saved) => {
              subject.value = saved.subject
              body.value = saved.body
            },
            mode === 'explicit' ? { subject: 'base', body: 'base' } : undefined,
          )
          draft = useDraft(form)
          return (
            <form ref={form.ref}>
              <input name="body" bind:value={body.value} />
              {child && subject.value === 'first' ? <Zip /> : null}
            </form>
          )
        }
        const stop = mount(
          () => (
            <Remember id="discard-sibling" storage={storage}>
              <Editor />
            </Remember>
          ),
          document.body,
        )
        return { draft, form, subject, body, stop }
      }
      const current = start()
      try {
        if (mode === 'acknowledged') expect(current.draft.beginSave()()).toBe(true)
        current.subject.value = 'first'
        current.body.value = 'second'
        flushSync()
        const edit = (name: string, value: string) => {
          const input = document.querySelector<HTMLInputElement>('[name=' + name + ']')!
          input.value = value
          input.dispatchEvent(new Event('input', { bubbles: true }))
          flushSync()
        }
        if (child) edit('zip', 'pending')
        const remove = Storage.prototype.removeItem
        let during: string | undefined
        const spy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (
          this: Storage,
          key,
        ) {
          remove.call(this, key)
          if (JSON.parse(key.slice(7))[2] === (child ? 'zip' : 'subject')) {
            if (child) edit('body', 'newer')
            else {
              current.body.value = 'newer'
              flushSync()
            }
            during = document.querySelector('input')!.value
          }
        })
        current.draft.discard()
        expect(during).toBe('newer')
        expect(current.form.snapshot()).toEqual({ subject: 'base', body: 'newer' })
        expect(current.form.edited).toEqual(['body'])
        expect(document.querySelector('input')!.value).toBe('newer')
        expect(spy).toHaveBeenCalledTimes(child ? 2 : 1)
        expect(disk.length).toBe(1)
        expect(JSON.parse(disk.getItem(disk.key(0)!)!).data).toBe('"newer"')
      } finally {
        current.stop()
      }
      const reopened = start()
      try {
        expect(reopened.form.snapshot()).toEqual({ subject: 'base', body: 'newer' })
        reopened.draft.discard()
        expect(reopened.form.dirty).toBe(false)
        expect(disk.length).toBe(0)
      } finally {
        reopened.stop()
      }
    },
  )

  it('keeps a ' + storage + ' edit made while clearing a restored form dirty', () => {
    const start = () => {
      let draft!: DraftController
      let edit!: (text: string) => void
      let form!: ReturnType<typeof createForm<{ subject: string }>>
      function Editor() {
        let note = remember('base', { key: 'memo' })
        edit = (text) => {
          note = text
        }
        form = createForm(
          () => ({ subject: note }),
          (saved) => {
            note = saved.subject
          },
        )
        draft = useDraft(form)
        return <form ref={form.ref} />
      }
      const stop = mount(
        () => (
          <Remember id="discard-edit" storage={storage}>
            <Editor />
          </Remember>
        ),
        document.body,
      )
      return { draft, edit, form, stop }
    }
    const initial = start()
    initial.edit('unaccepted')
    initial.stop()
    const editor = start()
    try {
      expect(editor.form.snapshot().subject).toBe('unaccepted')
      const remove = Storage.prototype.removeItem
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(function (
        this: Storage,
        key,
      ) {
        remove.call(this, key)
        editor.edit('newer')
        flushSync()
      })
      editor.draft.discard()
      expect(editor.form.snapshot().subject).toBe('newer')
      expect(editor.form.edited).toEqual(['subject'])
      expect(JSON.parse(disk.getItem(disk.key(0)!)!).data).toBe('"newer"')
      editor.form.reset()
      expect(editor.form.snapshot().subject).toBe('base')
      expect(editor.form.dirty).toBe(false)
    } finally {
      editor.stop()
    }
  })

  async function openNote() {
    const note = signal({ text: 'original' })
    let draft!: DraftController
    function Editor() {
      remember.cell(note, 'note')
      draft = useDraft()
      return null
    }
    const stop = mount(
      () => (
        <Remember id="ack-echo" storage={storage}>
          <Editor />
        </Remember>
      ),
      document.createElement('div'),
    )
    note.value = { text: 'submitted' }
    await nextTick()
    return { note, draft, stop }
  }

  it('retains a synchronous ' + storage + ' edit triggered by discard', async () => {
    const { note, draft, stop } = await openNote()
    try {
      const remove = Storage.prototype.removeItem
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(function (
        this: Storage,
        key,
      ) {
        remove.call(this, key)
        note.value = { text: 'later' }
        flushSync()
      })
      draft.discard()
      await nextTick()
      expect(note.value.text).toBe('later')
      expect(JSON.parse(disk.getItem(disk.key(0)!)!).data).toBe(JSON.stringify(note.value))
      draft.discard()
      expect(note.value.text).toBe('original')
      expect(disk.length).toBe(0)
    } finally {
      stop()
    }
  })

  it('keeps a revert flushed while reading the same field in ' + storage, async () => {
    const { note, draft, stop } = await openNote()
    try {
      const accept = draft.beginSave()
      note.value = {
        get text() {
          note.value = { text: 'submitted' }
          flushSync()
          return 'transient'
        },
      }
      expect(accept()).toBe(true)
      expect(note.value.text).toBe('submitted')
      expect(disk.length).toBe(0)
    } finally {
      stop()
    }
  })

  it.each(['echo', 'new edit', 'submitted'])(
    'settles synchronous ' + storage + ' echoes during acknowledgement (%s)',
    async (change) => {
      const { note, draft, stop } = await openNote()
      try {
        const accept = draft.beginSave()
        note.value = { text: 'later' }
        await nextTick()
        const original = Storage.prototype.setItem
        let writes = 0
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
          this: Storage,
          key,
          raw,
        ) {
          original.call(this, key, raw)
          // Model a same-document subscriber. Cap feedback even on a broken build.
          if (this !== disk || ++writes >= 8) return
          note.value =
            writes === 1 && change !== 'echo' ? { text: change } : JSON.parse(JSON.parse(raw).data)
          flushSync()
        })
        expect(accept()).toBe(true)
        await nextTick()
        expect(writes).toBeLessThan(8)
        if (change === 'echo') expect(writes).toBe(1)
        const expected = { text: change === 'echo' ? 'later' : change }
        expect(note.value).toEqual(expected)
        if (change === 'submitted') expect(disk.length).toBe(0)
        else expect(JSON.parse(disk.getItem(disk.key(0)!)!).data).toBe(JSON.stringify(expected))
        draft.discard()
        expect(note.value.text).toBe('submitted')
        expect(disk.length).toBe(0)
      } finally {
        stop()
      }
    },
  )

  it.each(['new edit', 'original', 'submitted'])(
    'keeps a synchronous edit to an earlier field during acknowledgement in ' + storage + ' (%s)',
    async (edit) => {
      const note = signal('original')
      let draft!: DraftController
      let armed = false
      let readDirty!: () => boolean
      function Editor() {
        remember.cell(note, 'note')
        remember.cell(
          signal({
            get title() {
              if (armed) {
                armed = false
                note.value = edit
                flushSync()
              }
              return 'stable'
            },
          }),
          'side',
        )
        const form = createForm(
          () => ({ note: note.value }),
          (data) => {
            note.value = data.note
          },
        )
        readDirty = () => form.dirty
        draft = useDraft(form)
        return null
      }
      const stop = mount(
        () => (
          <Remember id="ack-edit" storage={storage}>
            <Editor />
          </Remember>
        ),
        document.createElement('div'),
      )
      try {
        note.value = 'submitted'
        await nextTick()
        const accept = draft.beginSave()
        if (edit === 'submitted') note.value = 'transient'
        armed = true
        expect(accept()).toBe(true)
        await nextTick()
        expect(note.value).toBe(edit)
        expect(readDirty()).toBe(edit !== 'submitted')
        // Read the bytes before unmount. Teardown could otherwise hide a lost write.
        if (edit === 'submitted') expect(disk.length).toBe(0)
        else {
          expect(disk.length).toBe(1)
          expect(JSON.parse(disk.getItem(disk.key(0)!)!).data).toBe(JSON.stringify(edit))
        }
        draft.discard()
        expect(note.value).toBe('submitted')
        expect(disk.length).toBe(0)
      } finally {
        stop()
      }
    },
  )
}

it.each(['previous', 'same', 'next'])(
  'keeps a flushed edit to the %s slot when storage reenters acknowledgement',
  async (order) => {
    const a = signal('original')
    const b = signal('original')
    let draft!: DraftController
    function Editor() {
      remember.cell(a, 'a')
      remember.cell(b, 'b')
      draft = useDraft()
      return null
    }
    const stop = mount(
      () => (
        <Remember id="storage-edit" storage="local">
          <Editor />
        </Remember>
      ),
      document.createElement('div'),
    )
    try {
      a.value = b.value = 'submitted'
      await nextTick()
      const ack = draft.beginSave()
      const original = Storage.prototype.removeItem
      let armed = true
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
        if (armed && key.endsWith(order === 'previous' ? ',"b"]' : ',"a"]')) {
          armed = false
          const field = order === 'next' ? b : a
          field.value = 'original'
          flushSync()
        }
        original.call(this, key)
      })
      expect(ack()).toBe(true)
      expect(armed).toBe(false)
      expect(localStorage.length).toBe(1)
      const key = localStorage.key(0)!
      expect(key.endsWith(order === 'next' ? ',"b"]' : ',"a"]')).toBe(true)
      expect(JSON.parse(localStorage.getItem(key)!).data).toBe('"original"')
      draft.discard()
      expect([a.value, b.value]).toEqual(['submitted', 'submitted'])
      expect(localStorage.length).toBe(0)
    } finally {
      stop()
    }
  },
)

it('prevents a reentrant acknowledgement from overwriting the newer baseline', () => {
  let draft!: DraftController
  const name = signal('baseline')
  let reenter: (() => void) | undefined
  const markSaved = vi.fn()
  function Editor() {
    draft = useDraft({ snapshot: () => name.value, markSaved, reset() {} })
    remember.cell(
      signal({
        get label() {
          const callback = reenter
          reenter = undefined
          callback?.()
          return 'label'
        },
      }),
      'label',
    )
    remember.cell(name, 'name')
    return null
  }
  const stop = mount(
    () => (
      <Remember id="nested-accept">
        <Editor />
      </Remember>
    ),
    document.createElement('div'),
  )
  try {
    name.value = 'old'
    const old = draft.beginSave()
    let nested: boolean | undefined
    let recursive: boolean | undefined
    reenter = () => {
      recursive = old()
      name.value = 'new'
      nested = draft.beginSave()()
    }
    expect(old()).toBe(false)
    expect(recursive).toBe(false)
    expect(nested).toBe(true)
    expect(markSaved.mock.calls).toEqual([['new']])
    name.value = 'later'
    draft.discard()
    expect(name.value).toBe('new')
  } finally {
    stop()
  }
})

it('invalidates a save if a field getter resets the form before snapshotting', () => {
  let draft!: DraftController
  const title = signal('initial')
  let reset: (() => void) | undefined
  let armed = false
  function Editor() {
    const form = createForm(
      () => ({ title: title.value }),
      (saved) => {
        title.value = saved.title
      },
    )
    reset = form.reset
    draft = useDraft(form)
    remember.cell(title, 'title')
    remember.cell(
      signal({
        get label() {
          if (armed) {
            armed = false
            reset?.()
          }
          return 'label'
        },
      }),
      'label',
    )
    return <form ref={form.ref} />
  }
  const stop = mount(
    () => (
      <Remember id="reset-in-getter">
        <Editor />
      </Remember>
    ),
    document.createElement('div'),
  )
  try {
    title.value = 'sent'
    armed = true
    expect(draft.beginSave()()).toBe(false)
    expect(title.value).toBe('initial')
    title.value = 'other'
    draft.discard()
    expect(title.value).toBe('initial')
    expect(draft.beginSave()()).toBe(true)
  } finally {
    stop()
  }
})

it.each(['getItem', 'setItem', 'removeItem'] as const)(
  'keeps both field baselines and storage on the winning save during %s',
  async (method) => {
    const a = signal('initial-a')
    const b = signal('initial-b')
    let draft!: DraftController
    let reset!: () => void
    function Editor() {
      remember.cell(a, 'a')
      remember.cell(b, 'b')
      const form = createForm(
        () => ({ a: a.value, b: b.value }),
        (values) => {
          a.value = values.a
          b.value = values.b
        },
      )
      reset = () => form.reset()
      draft = useDraft(form)
      return null
    }
    const stop = mount(
      () => (
        <Remember id={'storage-' + method} storage="local">
          <Editor />
        </Remember>
      ),
      document.createElement('div'),
    )
    try {
      a.value = 'old-a'
      b.value = 'old-b'
      await nextTick()
      const acknowledge = draft.beginSave()
      if (method === 'setItem') a.value = 'edit'
      let accepted: boolean | undefined
      function reenter() {
        a.value = 'new-a'
        b.value = 'new-b'
        accepted = draft.beginSave()()
      }
      const original = Storage.prototype[method]
      vi.spyOn(Storage.prototype, method).mockImplementationOnce(function (
        this: Storage,
        key: string,
        value?: string,
      ) {
        reenter()
        return Reflect.apply(original, this, [key, value])
      })
      expect(acknowledge()).toBe(false)
      expect(accepted).toBe(true)
      expect(acknowledge()).toBe(false)
      expect(localStorage.length).toBe(0)
      a.value = b.value = 'later'
      reset()
      expect([a.value, b.value]).toEqual(['new-a', 'new-b'])
      a.value = b.value = 'later'
      draft.discard()
      expect([a.value, b.value]).toEqual(['new-a', 'new-b'])
    } finally {
      stop()
    }
  },
)

it.each(['unmount', 'supersede'])(
  'restores all staged fields after %s during the second storage removal',
  async (reason) => {
    const editor = open('local', 'cancel-' + reason)
    editor.write('edited')
    await nextTick()
    const ack = editor.draft.beginSave()
    const remove = Storage.prototype.removeItem
    let calls = 0
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (++calls === 2) {
        if (reason === 'unmount') editor.stop()
        else editor.draft.beginSave()
      }
      remove.call(this, key)
    })
    expect(ack()).toBe(false)
    if (reason !== 'unmount') editor.stop()
    const next = open('local', 'cancel-' + reason)
    try {
      expect(next.read()).toBe('edited edited')
    } finally {
      next.stop()
    }
  },
)

it('keeps computed context, identity and cleanup isolated during implicit discard', () => {
  const token = Symbol()
  const live = new Set<symbol>()
  let draft!: DraftController
  let form!: ReturnType<typeof createForm<{ name: string; stable: boolean }>>
  function Editor() {
    provide(token, 'local')
    const field = remember.cell(signal('name'), 'name')
    const name = computed(() => {
      const id = Symbol()
      live.add(id)
      onCleanup(() => live.delete(id))
      return { label: inject(token, 'fallback') + field.value }
    })
    form = createForm(
      () => ({ name: name.value.label, stable: name.value === name.value }),
      () => {},
    )
    draft = useDraft(form)
    return <form ref={form.ref} />
  }
  const stop = mount(
    () => (
      <Remember id="computed-discard">
        <Editor />
      </Remember>
    ),
    document.body,
  )
  try {
    expect(form.snapshot()).toEqual({ name: 'localname', stable: true })
    const original = [...live]
    expect(original).toHaveLength(1)
    draft.discard()
    expect(form.edited).toEqual([])
    expect([...live]).toEqual(original)
  } finally {
    stop()
  }
  expect(live.size).toBe(0)
})

it.each([false, true])(
  'keeps the unrelated computed cache on discard (direct restore: %s)',
  (direct) => {
    const locale = signal('en')
    const user = signal('Alex')
    let draft!: DraftController
    let form!: ReturnType<typeof createForm<{ title: string; note: string }>>
    const note = signal('')
    function Editor() {
      remember.cell(note, 'note')
      const first = computed(() => user.value + '-' + untrack(() => locale.value))
      const title = computed(() => first.value)
      form = createForm(
        () => ({ title: title.value, note: note.value }),
        (saved) => {
          if (direct) note.value = saved.note
        },
      )
      draft = useDraft(form)
      return (
        <form ref={form.ref}>
          <input name="note" bind:value={note.value} />
        </form>
      )
    }
    const stop = mount(
      () => (
        <Remember id="draft" storage="session">
          <Editor />
        </Remember>
      ),
      document.body,
    )
    try {
      expect(form.snapshot().title).toBe('Alex-en')
      locale.value = 'fr'
      flushSync()
      expect(form.snapshot().title).toBe('Alex-en')
      expect(form.dirty).toBe(false)
      note.value = 'discard-me'
      flushSync()
      draft.discard()
      expect(form.snapshot()).toEqual({ title: 'Alex-en', note: '' })
      expect(form.edited).toEqual([])
      expect(form.dirty).toBe(false)
    } finally {
      stop()
    }
  },
)

for (const storage of ['local', 'session'] as const) {
  it(
    'hides the discarded ' + storage + ' value when reset replaces the whole Remember boundary',
    () => {
      const generation = signal(1)
      let instances = 0
      let draft!: DraftController
      let form!: ReturnType<typeof createForm<{ note: string }>>
      let write!: (v: string) => void
      function Editor() {
        instances++
        const note = remember.cell(signal('base'), 'note')
        form = createForm(
          () => ({ note: note.value }),
          (saved) => {
            note.value = saved.note
            generation.value++
          },
          { note: 'base' },
        )
        write = (v) => {
          note.value = v
        }
        draft = useDraft(form)
        return <form ref={form.ref} />
      }
      const stop = mount(
        () => () => {
          void generation.value
          return (
            <Remember id="reset-whole" storage={storage}>
              <Editor />
            </Remember>
          )
        },
        document.body,
      )
      try {
        write('discard')
        flushSync()
        draft.discard()
        flushSync()
        expect(instances).toBe(2)
        expect(form.snapshot().note).toBe('base')
        expect(form.dirty).toBe(false)
      } finally {
        stop()
      }
    },
  )

  it.each(['before', 'after'])(
    'preserves a newer ' + storage + ' edit when an entire boundary reopens %s removal',
    (when) => {
      const disk = storage === 'local' ? localStorage : sessionStorage
      let editor = open(storage, 'same-key')
      try {
        editor.write('discard')
        flushSync()
        const remove = Storage.prototype.removeItem
        let initial, accepted
        vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(function (
          this: Storage,
          key,
        ) {
          if (when === 'after') remove.call(this, key)
          editor.stop()
          editor = open(storage, 'same-key')
          initial = editor.read()
          editor.write('sent')
          flushSync()
          const acknowledge = editor.draft.beginSave()
          editor.write('newer')
          flushSync()
          accepted = acknowledge()
          if (when === 'before') remove.call(this, key)
        })
        editor.draft.discard()
        expect(initial).toBe('base base')
        expect(accepted).toBe(true)
        expect(editor.read()).toBe('newer newer')
        expect(disk.length).toBe(2)
        editor.stop()
        editor = open(storage, 'same-key')
        expect(editor.read()).toBe('newer newer')
      } finally {
        editor.stop()
      }
    },
  )
}
