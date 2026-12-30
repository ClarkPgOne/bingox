import { afterEach, expect, it, vi } from 'vitest'
import { deepSignal, reactive } from '@bingox/store'
import { computed, createDependency, effect, flushSync, mount, signal, untrack } from 'bingox'
import { createForm, createNestedForm, type FormState, type NestedFormState } from 'bingox/forms'
import { Remember, remember, useDraft, type DraftController } from 'bingox/memory'

afterEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  sessionStorage.clear()
})

// A valid remembered accessor can notify its readers without using a signal.
function external(value: string, changed?: (value: string) => void) {
  const dep = createDependency()
  return {
    get value() {
      dep.track()
      return value
    },
    set value(next: string) {
      if (next === value) return
      value = next
      dep.notify()
      changed?.(next)
    },
  }
}

for (const storage of ['memory', 'session', 'local'] as const) {
  for (const source of ['external', 'reactive'] as const) {
    it.each(
      [false, true].flatMap((scheduled) =>
        [false, true].flatMap((derived) =>
          [false, true].map((raw) => ({ scheduled, derived, raw })),
        ),
      ),
    )(
      'does not revive a discarded ' +
        storage +
        ' ' +
        source +
        ' draft (computed: $derived, scheduled: $scheduled, raw: $raw)',
      ({ derived, scheduled, raw }) => {
        const edit = scheduled && raw
        const start = () => {
          const requested = signal(false)
          const adapter = source === 'external' ? external('base') : reactive({ value: 'base' })
          let draft!: DraftController
          let form!: ReturnType<typeof createForm<{ body: string }>>
          function Editor() {
            const restored = remember.cell(adapter, 'body')
            const field = raw ? adapter : restored
            const body = derived ? computed(() => field.value) : field
            form = createForm(
              () => ({ body: body.value }),
              (saved) => {
                field.value = saved.body
              },
            )
            draft = useDraft(form)
            effect(() => {
              if (!requested.value) return
              draft.discard()
              if (edit) field.value = 'newer'
            })
            return <form ref={form.ref} />
          }
          const stop = mount(
            () => (
              <Remember id="adapter-default" storage={storage}>
                <Editor />
              </Remember>
            ),
            document.body,
          )
          return { adapter, requested, draft, form, stop }
        }
        const seed = start()
        seed.adapter.value = 'unsaved'
        flushSync()
        seed.stop()
        const editor = start()
        try {
          expect(editor.form.snapshot().body).toBe('unsaved')
          if (scheduled) editor.requested.value = true
          else editor.draft.discard()
          flushSync()
          expect(editor.form.snapshot().body).toBe(edit ? 'newer' : 'base')
          expect(editor.form.dirty).toBe(edit)
          editor.form.reset()
          expect(editor.form.snapshot().body).toBe('base')
        } finally {
          editor.stop()
        }
        const reopened = start()
        try {
          expect(reopened.form.snapshot().body).toBe('base')
        } finally {
          reopened.stop()
        }
      },
    )
  }
}

function readName(kind: string) {
  if (kind === 'object' || kind === 'deep') {
    const user = remember.cell(
      kind === 'object' ? signal({ name: 'Alex' }) : deepSignal({ name: 'Alex' }),
      'user',
    )
    return () => user.value.name
  }
  const raw = signal('Alex')
  const user = remember.cell(
    kind === 'external'
      ? external('Alex')
      : kind === 'reactive'
        ? reactive({ value: 'Alex' })
        : {
            get value() {
              return raw.value
            },
            set value(next) {
              raw.value = next
            },
          },
    'user',
  )
  return () => user.value
}

it.each(
  ['object', 'deep', 'external', 'reactive', 'wrapped'].flatMap((kind) =>
    [false, true].map((scheduled) => ({ kind, scheduled })),
  ),
)(
  'preserves an unchanged $kind computed dependency on discard (scheduled: $scheduled)',
  ({ kind, scheduled }) => {
    const locale = signal('en')
    const requested = signal(false)
    const read = vi.fn((name: string, locale: string) => ({ label: name + '-' + locale }))
    let draft!: DraftController
    let form!: ReturnType<typeof createForm<{ title: string; note: string }>>
    let title!: () => { label: string }

    function Seed() {
      const note = remember.cell(signal(''), 'note')
      note.value = 'discard-me'
      return null
    }
    function Editor() {
      const name = readName(kind)
      const note = remember.cell(signal(''), 'note')
      const user = computed(() =>
        read(
          name(),
          untrack(() => locale.value),
        ),
      )
      title = () => user.value
      const label = computed(() => user.value.label)
      form = createForm(
        () => ({ title: label.value, note: note.value }),
        (saved) => {
          note.value = saved.note
        },
      )
      draft = useDraft(form)
      effect(() => {
        if (requested.value) draft.discard()
      })
      return <form ref={form.ref} />
    }
    const start = (View: typeof Seed | typeof Editor) =>
      mount(
        () => (
          <Remember id="remembered-cache" storage="session">
            <View />
          </Remember>
        ),
        document.body,
      )
    const seed = start(Seed)
    flushSync()
    seed()
    const stop = start(Editor)
    try {
      const cached = title()
      locale.value = 'fr'
      flushSync()
      expect(form.snapshot()).toEqual({ title: 'Alex-en', note: 'discard-me' })
      if (scheduled) requested.value = true
      else draft.discard()
      flushSync()
      expect(title()).toBe(cached)
      expect(read).toHaveBeenCalledTimes(1)
      expect(form.snapshot()).toEqual({ title: 'Alex-en', note: '' })
      expect(form.edited).toEqual([])
      expect(form.dirty).toBe(false)
    } finally {
      stop()
    }
  },
)

it.each(['external', 'reactive', 'signal'])(
  'keeps a synchronous %s sibling edit dirty when a remembered setter restores its value',
  (source) => {
    const body =
      source === 'external'
        ? external('base')
        : source === 'reactive'
          ? reactive({ value: 'base' })
          : signal('base')
    const subject = external('base', (value) => {
      if (value === 'base') body.value = 'newer'
    })
    let draft!: DraftController
    let form!: ReturnType<typeof createForm<{ subject: string; body: string }>>
    function Editor() {
      remember.cell(subject, 'subject')
      form = createForm(
        () => ({ subject: subject.value, body: body.value }),
        (saved) => {
          body.value = saved.body
        },
      )
      draft = useDraft(form)
      return <form ref={form.ref} />
    }
    const stop = mount(
      () => (
        <Remember id="restore-sibling" storage="session">
          <Editor />
        </Remember>
      ),
      document.body,
    )
    try {
      subject.value = 'discard-me'
      flushSync()
      draft.discard()
      expect(form.snapshot()).toEqual({ subject: 'base', body: 'newer' })
      expect(form.edited).toEqual(['body'])
      form.reset()
      expect(form.snapshot()).toEqual({ subject: 'base', body: 'base' })
    } finally {
      stop()
    }
  },
)

for (const storage of ['memory', 'session', 'local'] as const) {
  it.each(['throw', 'replace', 'sealed', 'refused', 'sibling'])(
    'protects the ' + storage + ' raw accessor during a conflicting projection (%s)',
    (mode) => {
      const start = () => {
        const name = signal('base')
        const set = vi.fn((value: string) => (name.value = value))
        const target = external('base', set)
        const source =
          mode === 'refused' ? new Proxy(target, { defineProperty: () => false }) : target
        if (mode === 'sealed') Object.seal(source)
        const original = Object.getOwnPropertyDescriptor(source, 'value')!
        const replacement = () => original.get!.call(source)
        let checked = false
        let form!: ReturnType<typeof createForm<{ text: string; label: string; size: number }>>
        let draft!: DraftController
        function Editor() {
          const reader = remember.cell(source, 'text')
          form = createForm(
            () => {
              const text = mode === 'sibling' ? name.value : source.value
              if (
                Object.getOwnPropertyDescriptor(source, 'value')!.get !== original.get &&
                !checked
              ) {
                checked = true
                if (mode === 'throw') throw new Error('model read failed')
                if (mode === 'replace') Object.defineProperty(source, 'value', { get: replacement })
              }
              return { text, label: reader.value.trim(), size: source.value.length }
            },
            ({ text }) => {
              if (mode === 'sibling') name.value = text
              else source.value = text
            },
          )
          draft = useDraft(form)
          return <form ref={form.ref} />
        }
        const stop = mount(
          () => (
            <Remember id={'raw-guard-' + mode} storage={storage}>
              <Editor />
            </Remember>
          ),
          document.body,
        )
        return { source, draft, form, stop, set, original, replacement, checked: () => checked }
      }
      const seed = start()
      seed.source.value = 'edited'
      flushSync()
      seed.stop()
      const editor = start()
      try {
        editor.set.mockClear()
        if (mode === 'throw') expect(() => editor.draft.discard()).toThrow('model read failed')
        else editor.draft.discard()
        expect(editor.checked()).toBe(!['sealed', 'refused'].includes(mode))
        expect(editor.set).toHaveBeenCalledTimes(1)
        expect(editor.source.value).toBe('base')
        expect(Object.getOwnPropertyDescriptor(editor.source, 'value')).toEqual({
          ...editor.original,
          get: mode === 'replace' ? editor.replacement : editor.original.get,
        })
        if (mode !== 'throw') expect(editor.form.edited).toContain('text')
        if (mode === 'sibling') {
          editor.form.reset()
          expect(editor.form.snapshot().text).toBe('edited')
        }
      } finally {
        editor.stop()
      }
    },
  )

  it.each([
    ...['row', 'notification', 'length'].flatMap((kind) =>
      [false, true].map((writeLabel) => ({ kind, writeLabel })),
    ),
    { kind: 'formatted', writeLabel: true },
    { kind: 'formatted name first', writeLabel: true },
  ])(
    'keeps the ' + storage + ' contact dirty on a shared $kind read (restore label: $writeLabel)',
    ({ kind, writeLabel }) => {
      const formatted = kind.startsWith('formatted')
      const shared = formatted || kind === 'row'
      const open = () => {
        const row = signal({ name: 'Carol', display: 'Alice' })
        const raw = row.value
        const changes = createDependency()
        const contact = reactive({ value: raw.name })
        const display = {
          get value() {
            if (shared) return row.value.display
            changes.track()
            return raw.display
          },
          set value(value: string) {
            if (this.value === value) return
            if (shared) row.value = { name: value, display: value }
            else {
              raw.display = raw.name = contact.value = value
              changes.notify()
            }
          },
        }
        let restored!: object
        let form!: ReturnType<typeof createForm<{ name: string; label: string; size: number }>>
        let draft!: DraftController
        function Editor() {
          const label = remember.cell(display, 'name')
          form = createForm(
            () => {
              let name: string
              if (shared) name = row.value.name
              else if (kind === 'notification') {
                changes.track()
                name = raw.name
              } else name = contact.value
              return {
                name,
                label: formatted ? '@' + label.value : label.value,
                size: kind === 'length' ? display.value.length : 0,
              }
            },
            (values) => {
              restored = values
              const first = kind === 'formatted name first' ? values.name : undefined
              if (writeLabel) label.value = formatted ? values.label.slice(1) : values.label
              if (shared) row.value = { ...row.value, name: first ?? values.name }
              else if (kind === 'notification') {
                raw.name = values.name
                changes.notify()
              } else contact.value = values.name
            },
          )
          draft = useDraft(form)
          return <form ref={form.ref} />
        }
        const stop = mount(
          () => (
            <Remember id={'shared-' + storage + kind} storage={storage}>
              <Editor />
            </Remember>
          ),
          document.body,
        )
        return { display, form, draft, stop, restored: () => restored }
      }
      const seed = open()
      seed.display.value = 'Carol'
      flushSync()
      seed.stop()
      const current = open()
      try {
        const size = kind === 'length' ? 5 : 0
        expect(current.form.snapshot()).toEqual({
          name: 'Carol',
          label: formatted ? '@Carol' : 'Carol',
          size,
        })
        current.draft.discard()
        expect(Object.getOwnPropertyDescriptor(current.restored(), 'label')).toEqual({
          value: formatted ? '@Carol' : 'Carol',
          writable: true,
          enumerable: true,
          configurable: true,
        })
        expect(current.form.snapshot()).toEqual({
          name: 'Alice',
          label: formatted ? '@Alice' : 'Alice',
          size,
        })
        expect(current.form.edited).toEqual(['name'])
        expect(current.form.dirty).toBe(true)
        current.form.reset()
        expect(current.form.snapshot()).toEqual({
          name: 'Carol',
          label: formatted ? '@Alice' : 'Alice',
          size,
        })
        expect(current.form.dirty).toBe(false)
      } finally {
        current.stop()
      }
    },
  )

  it.each(
    ['flat', 'nested', 'array'].flatMap((shape) =>
      ['raw', 'reader'].map((target) => ({ shape, target })),
    ),
  )(
    'keeps discarded ' +
      storage +
      ' text out of reset after an unrelated leaf read ($shape, $target)',
    ({ shape, target }) => {
      type Row = { text: string; label: string; status: string }
      const open = () => {
        const source = reactive({ value: 'base' })
        // Even matching scalar values do not mean these fields share an owner.
        const status = signal('rejected')
        let form!: FormState<Row> | NestedFormState<Row> | NestedFormState<{ members: Row[] }>
        let draft!: DraftController
        let retained!: Row
        function Editor() {
          const reader = remember.cell(source, shape === 'array' ? 'members.0.text' : 'text')
          const read = () => ({
            text: source.value,
            label: reader.value.trim(),
            status: status.value,
          })
          const restore = (saved: Row) => {
            retained = saved
            if (target === 'raw') {
              const { status: flag, text } = saved
              status.value = flag
              source.value = text
            } else {
              status.value = saved.status
              reader.value = saved.text
            }
          }
          if (shape === 'array') {
            form = createNestedForm(
              () => ({ members: [read()] }),
              (saved) => restore(saved.members[0]!),
            )
            draft = useDraft(form)
          } else {
            form = shape === 'nested' ? createNestedForm(read, restore) : createForm(read, restore)
            draft = useDraft(form)
          }
          return <form ref={form.ref} />
        }
        const stop = mount(
          () => (
            <Remember id={'restore-path-' + storage + shape + target} storage={storage}>
              <Editor />
            </Remember>
          ),
          document.body,
        )
        return { source, form, draft, stop, retained: () => retained }
      }
      const seed = open()
      seed.source.value = 'rejected'
      flushSync()
      seed.stop()
      const current = open()
      try {
        expect(current.source.value).toBe('rejected')
        current.draft.discard()
        expect(current.source.value).toBe('base')
        expect(current.form.dirty).toBe(false)
        expect(current.form.edited).toEqual([])
        expect(Object.getOwnPropertyDescriptor(current.retained(), 'text')).toEqual({
          value: 'rejected',
          writable: true,
          enumerable: true,
          configurable: true,
        })
        current.form.reset()
        expect(current.source.value).toBe('base')
        expect(current.form.dirty).toBe(false)
      } finally {
        current.stop()
      }
      const next = open()
      try {
        expect(next.source.value).toBe('base')
      } finally {
        next.stop()
      }
    },
  )

  it.each(
    ['reactive', 'external'].flatMap((kind) =>
      [false, true].flatMap((derived) =>
        ['raw', 'reader'].map((restore) => ({ kind, derived, restore })),
      ),
    ),
  )(
    'keeps a discarded ' +
      storage +
      ' raw field clean when trim is an identity ($kind, computed: $derived, $restore)',
    ({ kind, derived, restore }) => {
      const start = () => {
        const source = kind === 'reactive' ? reactive({ value: 'base' }) : external('base')
        let form!: ReturnType<typeof createForm<{ text: string; label: string }>>
        let draft!: DraftController
        function Editor() {
          const reader = remember.cell(source, 'text')
          const label = computed(() => reader.value.trim())
          form = createForm(
            () => ({ text: source.value, label: derived ? label.value : reader.value.trim() }),
            (saved) => {
              if (restore === 'raw') source.value = saved.text
              else reader.value = saved.text
            },
          )
          draft = useDraft(form)
          return (
            <form ref={form.ref}>
              <input name="text" bind:value={reader.value} />
            </form>
          )
        }
        const stop = mount(
          () => (
            <Remember id={'trim-' + kind + derived + restore} storage={storage}>
              <Editor />
            </Remember>
          ),
          document.body,
        )
        return { source, form, draft, stop }
      }
      const seed = start()
      seed.source.value = 'edited'
      flushSync()
      seed.stop()
      const saved = { text: 'base', label: 'base' }
      const current = start()
      try {
        expect(current.form.snapshot()).toEqual({ text: 'edited', label: 'edited' })
        current.draft.discard()
        expect(current.form.snapshot()).toEqual(saved)
        expect(current.form.edited).toEqual([])
        expect(current.form.dirty).toBe(false)
        current.form.reset()
        expect(current.form.snapshot()).toEqual(saved)
        expect(document.querySelector('input')!.value).toBe('base')
        current.source.value = '  newer  '
        flushSync()
        expect(current.form.snapshot()).toEqual({ text: '  newer  ', label: 'newer' })
        expect(current.form.dirty).toBe(true)
        current.form.reset()
        expect(current.form.snapshot()).toEqual(saved)
        expect(current.form.dirty).toBe(false)
      } finally {
        current.stop()
      }
      const reopened = start()
      try {
        expect(reopened.form.snapshot()).toEqual(saved)
      } finally {
        reopened.stop()
      }
    },
  )

  it.each(['raw', 'reader', 'mixed', 'mixed computed'])(
    'does not restore discarded ' + storage + ' text through a form reset (%s)',
    (mode) => {
      const start = () => {
        const source = reactive({ value: 'base' })
        let form!: ReturnType<typeof createForm<{ text: string; length: number }>>
        let draft!: DraftController
        function Editor() {
          const reader = remember.cell(source, 'text')
          const text = mode === 'reader' ? reader : source
          const length = computed(() => reader.value.length)
          form = createForm(
            () => ({
              text: text.value,
              length:
                mode === 'raw' ? 0 : mode === 'mixed computed' ? length.value : reader.value.length,
            }),
            (saved) => {
              source.value = saved.text
            },
          )
          draft = useDraft(form)
          return (
            <form ref={form.ref}>
              <input name="text" bind:value={source.value} />
            </form>
          )
        }
        const stop = mount(
          () => (
            <Remember id={'mixed-' + mode} storage={storage}>
              <Editor />
            </Remember>
          ),
          document.body,
        )
        return { source, form, draft, stop }
      }
      const seed = start()
      seed.source.value = 'unsaved'
      flushSync()
      seed.stop()
      const saved = { text: 'base', length: mode === 'raw' ? 0 : 4 }
      const current = start()
      try {
        expect(current.form.snapshot()).toEqual({ text: 'unsaved', length: mode === 'raw' ? 0 : 7 })
        current.draft.discard()
        expect(current.form.snapshot()).toEqual(saved)
        expect(current.form.edited).toEqual([])
        current.form.reset()
        expect(current.form.snapshot()).toEqual(saved)
        expect(document.querySelector('input')!.value).toBe('base')
      } finally {
        current.stop()
      }
      const reopened = start()
      try {
        expect(reopened.form.snapshot()).toEqual(saved)
      } finally {
        reopened.stop()
      }
    },
  )

  it.each(
    ['direct', 'computed', 'plain'].flatMap((kind) =>
      (kind === 'plain'
        ? ['reset']
        : ['reset', 'contact first', 'alias first', 'alias first with flush']
      ).map((order) => ({ kind, order })),
    ),
  )(
    'keeps a matching sibling edit dirty when a ' +
      storage +
      ' reader aliases its key ($kind, $order)',
    ({ kind, order }) => {
      const id = 'sibling-alias-' + storage + kind + order
      const aliasFirst = order.startsWith('alias first')
      const start = () => {
        let form!: ReturnType<typeof createForm<{ name: string; displayName: string }>>
        let draft!: DraftController
        const contact = reactive({ value: 'Bob' })
        let name = contact
        const display = external('Alice', (value) => {
          if (value !== 'Alice') return
          name.value = value
          if (order === 'alias first with flush') flushSync()
        })
        function Editor() {
          if (kind !== 'plain' && !aliasFirst) name = remember.cell(contact, 'contact')
          const alias = remember.cell(display, 'name')
          if (aliasFirst) name = remember.cell(contact, 'contact')
          const label = kind === 'computed' ? computed(() => alias.value) : alias
          form = createForm(
            () => ({ name: name.value, displayName: label.value }),
            (saved) => {
              alias.value = saved.displayName
              name.value = saved.name
            },
          )
          draft = useDraft(form)
          return (
            <form ref={form.ref}>
              <input name="name" bind:value={name.value} />
            </form>
          )
        }
        const stop = mount(
          () => (
            <Remember id={id} storage={storage}>
              <Editor />
            </Remember>
          ),
          document.body,
        )
        return { display, form, draft, stop }
      }
      const seed = start()
      seed.display.value = 'Bob'
      flushSync()
      seed.stop()
      const current = start()
      try {
        expect(current.form.snapshot()).toEqual({ name: 'Bob', displayName: 'Bob' })
        current.draft.discard()
        expect(current.form.snapshot()).toEqual({ name: 'Alice', displayName: 'Alice' })
        expect(current.form.edited).toEqual(['name'])
        expect(current.form.dirty).toBe(true)
        expect(document.querySelector('input')!.value).toBe('Alice')
        if (order === 'reset') {
          current.form.reset()
          expect(current.form.snapshot()).toEqual({ name: 'Bob', displayName: 'Alice' })
        }
      } finally {
        current.stop()
      }
      const reopened = start()
      try {
        expect(reopened.form.snapshot()).toEqual({
          name: order === 'reset' ? 'Bob' : 'Alice',
          displayName: 'Alice',
        })
      } finally {
        reopened.stop()
      }
    },
  )
}
