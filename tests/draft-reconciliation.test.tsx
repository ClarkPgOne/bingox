import { afterEach, expect, it, vi } from 'vitest'
import { deepSignal, reactive } from '@bingox/store'
import { computed, createDependency, effect, flushSync, mount, signal, untrack } from 'bingox'
import { createForm } from 'bingox/forms'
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
  it.each(['direct', 'computed', 'plain'])(
    'keeps a matching sibling transition dirty when a ' + storage + ' reader aliases its key (%s)',
    (kind) => {
      const id = 'sibling-alias-' + storage + kind
      const start = () => {
        let form!: ReturnType<typeof createForm<{ name: string; displayName: string }>>
        let draft!: DraftController
        const contact = reactive({ value: 'Bob' })
        const display = external('Alice', (value) => {
          if (value === 'Alice') contact.value = value
        })
        function Editor() {
          const name = kind === 'plain' ? contact : remember.cell(contact, 'contact')
          const alias = remember.cell(display, 'name')
          const label = kind === 'computed' ? computed(() => alias.value) : alias
          form = createForm(
            () => ({ name: name.value, displayName: label.value }),
            (saved) => {
              alias.value = saved.displayName
              name.value = saved.name
            },
          )
          draft = useDraft(form)
          return <form ref={form.ref} />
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
        current.form.reset()
        expect(current.form.snapshot()).toEqual({ name: 'Bob', displayName: 'Alice' })
      } finally {
        current.stop()
      }
      const reopened = start()
      try {
        expect(reopened.form.snapshot()).toEqual({ name: 'Bob', displayName: 'Alice' })
      } finally {
        reopened.stop()
      }
    },
  )
}
