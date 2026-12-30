import { expect, it, vi } from 'vitest'
import { createRoot, flushSync, mount, signal } from 'bingox'
import { action } from 'bingox/async'
import { createNestedForm, type NestedFormState } from 'bingox/forms'
import { Remember, remember, useDraft, type DraftController } from 'bingox/memory'
import { reactive } from '@bingox/store'

function profile() {
  return {
    name: 'Sam',
    address: { city: 'Paris' },
    roles: ['admin', 'editor'],
    members: [{ name: 'Jo' }, { name: 'Pat' }],
    settings: {} as Record<string, boolean | null>,
  }
}

it('tracks dynamic fields, removed rows and empty containers with exact mutable resets', () => {
  const initial = profile()
  let current = profile()
  const form = createNestedForm(
    () => current,
    (saved) => {
      current = saved
    },
    { initial },
  )
  initial.roles.pop()
  expect(form.dirty).toBe(false)
  form.setError('members.0.name', 'Taken')
  form.setError('members.1.name', 'Duplicate')
  expect(form.valid).toBe(false)
  current.members.shift()
  current.roles.length = 0
  current.address.city = 'Rome'
  current.settings.visible = false
  current.settings.group = null
  expect(form.valid).toBe(true)
  expect(form.errors).toEqual({})
  expect([...form.edited].sort()).toEqual([
    'address.city',
    'members.0.name',
    'members.1.name',
    'roles.0',
    'roles.1',
    'settings.group',
    'settings.visible',
  ])
  form.reset()
  expect(current).toEqual(profile())
  expect(form.edited).toEqual([])
  current.members[0].name = 'Updated'
  current.roles = []
  form.markSaved(form.snapshot())
  current.roles.push('new')
  current.members.pop()
  form.reset()
  expect(current.roles).toEqual([])
  expect(current.members).toEqual([{ name: 'Updated' }, { name: 'Pat' }])
  expect(form.dirty).toBe(false)
})

it('freezes deep copies and refuses foreign, superseded or reset save tickets', () => {
  let current = profile()
  const form = createNestedForm(
    () => current,
    (values) => {
      current = values
    },
  )
  const other = createNestedForm(
    () => current,
    () => {},
  )
  const first = form.snapshot()
  current.members[1].name = 'Kit'
  const newer = form.snapshot()
  current.members[1].name = 'Lee'
  expect(first.members[1].name).toBe('Pat')
  expect(Object.isFrozen(first)).toBe(true)
  expect(Object.isFrozen(first.members)).toBe(true)
  expect(Object.isFrozen(first.members[1])).toBe(true)
  expect(() => form.markSaved(other.snapshot())).toThrow(/snapshot/)
  expect(() => form.markSaved({ ...first })).toThrow(/snapshot/)
  form.markSaved(newer)
  form.markSaved(first)
  expect(form.edited).toEqual(['members.1.name'])
  const obsolete = form.snapshot()
  form.reset()
  form.markSaved(obsolete)
  expect(current.members[1].name).toBe('Kit')
  expect(form.dirty).toBe(false)
})

it('settles debounced native controls before cross-field rules and blocks invalid submits', () => {
  const current = signal(reactive(profile()))
  const form = createNestedForm(
    () => current.value,
    (values) => {
      current.value = reactive(values)
    },
    {
      validate: (values) =>
        values.members[0].name === values.name ? { 'members.0.name': 'Duplicate' } : {},
    },
  )
  const save = vi.fn()
  const host = document.createElement('div')
  document.body.append(host)
  const stop = mount(
    () => (
      <form
        ref={form.ref}
        onSubmit={(e) => {
          e.preventDefault()
          save(form.snapshot())
        }}
      >
        <input
          name="members.0.name"
          required
          bind:value={current.value.members[0].name}
          debounce={1000}
        />
        <input name="address.city" required bind:value={current.value.address.city} />
      </form>
    ),
    host,
  )
  const [member, city] = host.querySelectorAll('input')
  function edit(node: HTMLInputElement, value: string) {
    node.value = value
    node.dispatchEvent(new InputEvent('input', { bubbles: true }))
  }
  try {
    edit(member, 'Sam')
    expect(form.pending).toBe(true)
    member.form!.requestSubmit()
    expect(form.pending).toBe(false)
    expect(form.errors['members.0.name']).toBe('Duplicate')
    expect(form.validate()).toBe(false)
    expect(save).not.toHaveBeenCalled()
    current.value.name = 'Rio'
    expect(form.valid).toBe(true)
    form.setError('members.0.name', 'In use')
    member.form!.requestSubmit()
    expect(save).not.toHaveBeenCalled()
    edit(member, 'Ann')
    member.form!.requestSubmit()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][0].members[0].name).toBe('Ann')
    edit(city, '')
    expect(form.errors['address.city']).toBe(city.validationMessage)
    expect(form.validate()).toBe(false)
    edit(member, 'Unsaved')
    member.form!.reset()
    expect(member.value).toBe('Jo')
    expect(city.value).toBe('Paris')
    expect(form.dirty).toBe(false)
    expect(form.errors).toEqual({})
  } finally {
    stop()
    host.remove()
  }
})

it('keeps cancellation with the latest action and ignores superseded validation replies', async () => {
  const current = profile()
  const form = createNestedForm(
    () => current,
    () => {},
  )
  const signals: AbortSignal[] = []
  const { check, stop } = createRoot((stop) => ({
    stop,
    check: action(
      async function (message: string) {
        signals.push(this.signal)
        await Promise.resolve()
        if (this.isCurrent()) form.setError('address.city', message)
      },
      { mode: 'latest' },
    ),
  }))
  try {
    await Promise.all([check('old'), check('current')])
    expect(signals[0].aborted).toBe(true)
    expect(form.errors['address.city']).toBe('current')
    const pending = check('too late')
    check.cancel()
    form.reset()
    await pending
    expect(form.errors).toEqual({})
  } finally {
    stop()
  }
})

it('rejects ambiguous paths, cycles and unsupported values instead of lossy snapshots', () => {
  const cycle: Record<string, unknown> = {}
  cycle.child = cycle
  for (const invalid of [
    cycle,
    { 'a.b': 'bad' },
    { '': 1 },
    JSON.parse('{"__proto__":{"admin":true}}'),
    { constructor: {} },
    { date: new Date() },
    { count: NaN },
    { list: Array(2) },
    { nested: undefined },
    { callback: () => {} },
    [],
    { [Symbol('key')]: true },
  ])
    expect(() =>
      createNestedForm(
        () => invalid,
        () => {},
      ),
    ).toThrow(TypeError)
  const value = { nested: { '0': 'record' }, sections: [[{}, []]], balance: -0 }
  const copy = createNestedForm(
    () => value,
    () => {},
  ).snapshot()
  expect(copy).toEqual(value)
  expect(Array.isArray(copy.nested)).toBe(false)
})

it('releases failed attachments and keeps positional messages until a field is edited or cleared', () => {
  const current = profile()
  const form = createNestedForm(
    () => current,
    () => {},
  )
  const node = document.createElement('form')
  const other = document.createElement('form')
  const stop = createRoot((stop) => {
    form.ref(node)
    expect(() => form.ref(other)).toThrow(/already attached/)
    expect(() => form.ref(node)).toThrow(/already attached/)
    return stop
  })
  try {
    const field = 'members.0.name'
    form.setError(field, 'Taken')
    current.members[0] = { name: 'Jo' }
    expect(form.errors[field]).toBe('Taken')
    current.members[0].name = 'Mel'
    other.dispatchEvent(new Event('submit', { cancelable: true }))
    current.members[0].name = 'Jo'
    expect(form.errors[field]).toBe('Taken')
    current.members[0].name = 'Mel'
    expect(node.dispatchEvent(new Event('submit', { cancelable: true }))).toBe(true)
    expect(form.errors).toEqual({})
  } finally {
    stop()
  }
})

it('invalidates draft receipts on reset, newer saves, and disposal', () => {
  let form!: NestedFormState<ReturnType<typeof profile>>
  let draft!: DraftController
  function Editor() {
    const cell = remember.cell(signal(profile()), 'profile')
    form = createNestedForm(
      () => cell.value,
      (values) => {
        cell.value = values
      },
      { initial: profile() },
    )
    draft = useDraft(form)
    return <form ref={form.ref} />
  }
  const stop = mount(
    () => (
      <Remember id="nested-tickets">
        <Editor />
      </Remember>
    ),
    document.createElement('div'),
  )
  let late!: () => boolean
  try {
    const first = draft.beginSave()
    form.reset()
    expect(first()).toBe(false)
    const next = draft.beginSave()
    form.markSaved(form.snapshot())
    expect(next()).toBe(false)
    expect(draft.beginSave()()).toBe(true)
    late = draft.beginSave()
  } finally {
    stop()
  }
  expect(late()).toBe(false)
})

it.each(['implicit', 'explicit', 'accepted'] as const)(
  'does not revive a rejected nested draft after discard and reset (%s baseline)',
  (baseline) => {
    const id = 'nested-discard-' + baseline
    const model = (name: string) => ({ members: [{ name }] })
    function open(original = 'base') {
      const name = signal(original)
      let form!: NestedFormState<ReturnType<typeof model>>
      let draft!: DraftController
      function Editor() {
        const reader = remember.cell(name, 'member')
        form = createNestedForm(
          () => model(reader.value),
          (saved) => {
            reader.value = saved.members[0].name
          },
          baseline === 'explicit' ? { initial: model('base') } : {},
        )
        draft = useDraft(form)
        return <form ref={form.ref} />
      }
      const stop = mount(
        () => (
          <Remember id={id}>
            <Editor />
          </Remember>
        ),
        document.createElement('div'),
      )
      return { name, form, draft, stop }
    }
    const seed = open()
    seed.name.value = 'rejected'
    flushSync()
    seed.stop()
    const editor = open()
    const expected = baseline === 'accepted' ? 'accepted' : 'base'
    try {
      expect(editor.name.value).toBe('rejected')
      if (baseline === 'accepted') {
        editor.name.value = expected
        expect(editor.draft.beginSave()()).toBe(true)
        editor.name.value = 'new edit'
        flushSync()
      }
      editor.draft.discard()
      flushSync()
      expect(editor.form.snapshot()).toEqual(model(expected))
      expect(editor.form.edited).toEqual([])
      expect(editor.form.dirty).toBe(false)
      editor.name.value = 'later'
      editor.form.reset()
      flushSync()
      expect(editor.name.value).toBe(expected)
    } finally {
      editor.stop()
    }
    // Reopening starts from the server record, not a rejected draft.
    const reopened = open(expected)
    try {
      expect(reopened.name.value).toBe(expected)
    } finally {
      reopened.stop()
    }
  },
)
