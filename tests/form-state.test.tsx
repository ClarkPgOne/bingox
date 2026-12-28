import { afterEach, expect, it, vi } from 'vitest'
import { computed, createRoot, effect, mount, nextTick, signal } from 'bingox'
import { createForm, type FormState } from 'bingox/forms'
import { reactive } from '@bingox/store'

afterEach(() => {
  document.body.replaceChildren()
  vi.useRealTimers()
})

function edit(node: HTMLInputElement, text: string) {
  node.value = text
  node.dispatchEvent(new InputEvent('input', { bubbles: true }))
}

type Values = { cents: number; note: string }
function setup(initial?: Values) {
  const host = document.createElement('div')
  document.body.append(host)
  const save = vi.fn()
  let state!: FormState<Values>
  function Editor() {
    let cents = 100
    let note = 'ready'
    const form = createForm(
      () => ({ cents, note }),
      (saved) => {
        cents = saved.cents
        note = saved.note
      },
      initial,
    )
    state = form
    return (
      <form
        ref={form.ref}
        onSubmit={(e) => {
          e.preventDefault()
          save(cents, note)
        }}
      >
        <input name="cents" min="50" bind:money={cents} />
        <input name="note" bind:value={note} debounce={1000} />
        <output>
          {form.edited.join(',')}:{form.errors.cents ?? form.errors.note ?? 'ok'}:
          {form.pending ? 'pending' : 'idle'}:{form.dirty ? 'edit' : 'clean'}
        </output>
      </form>
    )
  }
  const stop = mount(Editor, host)
  const [price, note] = host.querySelectorAll('input')
  const status = host.querySelector('output')!
  return { state, price, note, status, save, form: price.form!, stop }
}

it('reports delayed edits, validation and named errors and flushes before submit', async () => {
  vi.useFakeTimers()
  const { state, price, note, status, form, save, stop } = setup()
  try {
    await nextTick()
    expect(status.textContent).toBe(':ok:idle:clean')
    edit(price, '0.')
    edit(note, 'drive')
    await nextTick()
    expect(state.pending).toBe(true)
    expect(state.valid).toBe(false)
    expect(state.edited).toEqual(['cents', 'note'])
    expect(state.errors.cents).toBe(price.validationMessage)
    expect(status.textContent).toBe('cents,note:Enter a valid value.:pending:edit')
    expect(state.validate()).toBe(false)
    expect(state.pending).toBe(false)
    edit(price, '1.50')
    state.setError('note', 'Already exists')
    await nextTick()
    expect(status.textContent).toBe('cents,note:Already exists:idle:edit')
    expect(state.valid).toBe(false)
    form.requestSubmit()
    expect(save).not.toHaveBeenCalled()
    edit(note, 'safe')
    expect(state.errors.note).toBeUndefined()
    form.requestSubmit()
    expect(save.mock.calls).toEqual([[150, 'safe']])
    expect(state.pending).toBe(false)
    expect(state.valid).toBe(true)
    const sent = state.snapshot()
    state.markSaved(sent)
    expect(state.dirty).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    stop()
  }
})

it('keeps a newer edit and ignores out-of-order saves and a response after reset', () => {
  const { state, price, note, stop } = setup()
  try {
    edit(price, '2.00')
    const first = state.snapshot()
    edit(price, '3.00')
    const second = state.snapshot()
    edit(note, 'late')
    state.markSaved(second)
    state.markSaved(first)
    expect(state.edited).toEqual(['note'])
    expect(state.validate()).toBe(true)
    const late = state.snapshot()
    state.reset()
    state.markSaved(late)
    expect(state.dirty).toBe(false)
    expect(state.snapshot()).toEqual({ cents: 300, note: 'ready' })
    expect(() => state.markSaved({ ...first })).toThrow(/snapshot/)
  } finally {
    stop()
  }
})

it('resets an incomplete number, a debounced edit and server errors to the last accepted model', async () => {
  vi.useFakeTimers()
  const { state, price, note, status, form, save, stop } = setup({ cents: 120, note: 'original' })
  try {
    expect(state.dirty).toBe(true)
    state.reset()
    edit(price, '1.')
    edit(note, 'pending')
    state.setError('note', 'Rejected')
    form.reset()
    vi.advanceTimersByTime(2000)
    await nextTick()
    expect(price.value).toBe('$1.20')
    expect(note.value).toBe('original')
    expect(status.textContent).toBe(':ok:idle:clean')
    expect(state.valid).toBe(true)
    form.requestSubmit()
    expect(save.mock.calls).toEqual([[120, 'original']])
  } finally {
    stop()
  }
})

it('discards active composition and suppresses its late end and input echo', () => {
  const { state, note, form, save, stop } = setup()
  try {
    note.dispatchEvent(new CompositionEvent('compositionstart'))
    edit(note, 'partial')
    expect(state.pending).toBe(true)
    expect(state.dirty).toBe(true)
    expect(state.valid).toBe(false)
    expect(state.validate()).toBe(false)
    state.reset()
    expect(note.value).toBe('ready')
    note.value = 'completed'
    note.dispatchEvent(new CompositionEvent('compositionend'))
    edit(note, 'completed')
    expect(note.value).toBe('ready')
    expect(state.dirty).toBe(false)
    form.requestSubmit()
    edit(note, 'real')
    form.requestSubmit()
    expect(save.mock.calls).toEqual([
      [100, 'ready'],
      [100, 'real'],
    ])
  } finally {
    stop()
  }
})

it('cleans up the old form and invalidates pending saves across remounts', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const value = signal('first')
  const state = createForm(
    () => ({ note: value.value }),
    (s) => {
      value.value = s.note
    },
  )
  const render = () => (
    <form ref={state.ref}>
      <input name="note" bind:value={value.value} debounce={400} />
    </form>
  )
  const stop = mount(render, host)
  const old = host.querySelector('input')!
  edit(old, 'second')
  state.validate()
  const sent = state.snapshot()
  edit(old, 'late')
  stop()
  const done = mount(render, host)
  try {
    state.markSaved(sent)
    state.reset()
    expect(value.value).toBe('first')
    expect(state.dirty).toBe(false)
    expect(state.pending).toBe(false)
    expect(old.value).toBe('late')
  } finally {
    done()
  }
})

it('invalidates a parent status reader when the composing editor unmounts', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const { state, note } = basic()
  const read = () => [state.dirty, state.edited, state.pending, state.valid, state.errors.note]
  const status = computed(read)
  const stop = mount(
    () => (
      <form ref={state.ref}>
        <input name="note" bind:committed={note.value} />
      </form>
    ),
    host,
  )
  try {
    const input = host.querySelector('input')!
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    edit(input, 'draft')
    state.setError('note', 'Duplicate')
    expect(status.value).toEqual([true, ['note'], true, false, 'Duplicate'])
  } finally {
    stop()
  }
  expect(read()).toEqual([false, [], false, true, undefined])
  expect(status.value).toEqual(read())
})

it('treats committed text as an active draft until completion or reset', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const note = signal('old')
  const save = vi.fn()
  const state = createForm(
    () => ({ note: note.value }),
    (value) => {
      note.value = value.note
    },
  )
  const stop = mount(
    () => (
      <form
        ref={state.ref}
        onSubmit={(event) => {
          event.preventDefault()
          save(note.value)
        }}
      >
        <input name="note" bind:committed={note.value} />
        <output>{state.pending ? 'composing' : 'ready'}</output>
      </form>
    ),
    host,
  )
  try {
    const field = host.querySelector('input')!
    field.dispatchEvent(new CompositionEvent('compositionstart'))
    edit(field, 'discard')
    await nextTick()
    expect(host.querySelector('output')!.textContent).toBe('composing')
    field.form!.requestSubmit()
    expect(save).not.toHaveBeenCalled()
    state.reset()
    field.value = 'discarded'
    field.dispatchEvent(new CompositionEvent('compositionend'))
    edit(field, 'discarded')
    expect(field.value).toBe('old')
    expect(state.dirty).toBe(false)
    field.form!.requestSubmit()
    expect(save.mock.calls).toEqual([['old']])
    field.dispatchEvent(new CompositionEvent('compositionstart'))
    edit(field, 'replacement')
    field.dispatchEvent(new CompositionEvent('compositionend'))
    field.form!.requestSubmit()
    expect(save.mock.calls).toEqual([['old'], ['replacement']])
  } finally {
    stop()
  }
})

function basic() {
  const note = signal('')
  const state = createForm(
    () => ({ note: note.value }),
    (saved) => {
      note.value = saved.note
    },
  )
  return { state, note }
}

it('updates rendered validity and errors after model and constraint changes without input', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const { note, state } = basic()
  const must = signal(true)
  const stop = mount(
    () => (
      <form ref={state.ref}>
        <button disabled={!state.valid}>Continue</button>
        <input required={must.value} name="note" bind:value={note.value} />
        <output>{state.errors.note ?? 'OK'}</output>
      </form>
    ),
    host,
  )
  try {
    const field = host.querySelector('input')!
    async function check(valid: boolean) {
      await nextTick()
      expect(field.checkValidity()).toBe(valid)
      expect(state.valid).toBe(valid)
      expect(host.querySelector('button')!.disabled).toBe(!valid)
      expect(host.querySelector('output')!.textContent).toBe(valid ? 'OK' : field.validationMessage)
    }
    await check(false)
    note.value = 'Ada'
    await check(true)
    note.value = ''
    await check(false)
    must.value = false
    await check(true)
    must.value = true
    await check(false)
  } finally {
    stop()
  }
})

it('updates rendered errors and validity when nested controls appear and disappear', async () => {
  const host = document.createElement('div')
  const { state } = basic()
  const show = signal(false)
  const stop = mount(
    () => (
      <form ref={state.ref}>
        {show.value && (
          <label>
            Note
            <input name="note" required />
          </label>
        )}
        <button disabled={!state.valid}>Save</button>
        <output>{state.errors.note ?? 'OK'}</output>
      </form>
    ),
    host,
  )
  try {
    const button = host.querySelector('button')!
    const output = host.querySelector('output')!
    await nextTick()
    expect(button.disabled).toBe(false)
    show.value = true
    await nextTick()
    expect(state.valid).toBe(false)
    expect(button.disabled).toBe(true)
    expect(output.textContent).toBe(host.querySelector('input')!.validationMessage)
    show.value = false
    await nextTick()
    expect(state.valid).toBe(true)
    expect(button.disabled).toBe(false)
    expect(output.textContent).toBe('OK')
  } finally {
    stop()
  }
})

it('does not feed a derived control back into its own validity reader', async () => {
  const host = document.createElement('div')
  const { state } = basic()
  let runs = 0
  function renderField(valid: boolean) {
    // Bound a broken observer so a regression cannot hang the suite.
    if (++runs > 8) return null
    return valid ? <input name="note" /> : null
  }
  const stop = mount(() => <form ref={state.ref}>{renderField(state.valid)}</form>, host)
  try {
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(runs).toBeLessThan(5)
    expect(host.querySelector('input')).not.toBeNull()
  } finally {
    stop()
  }
})

it('updates external ownership across id changes even when controls mask form properties', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const { state } = basic()
  function attach(form: HTMLFormElement) {
    for (const name of [
      'id',
      'getAttribute',
      'querySelectorAll',
      'matches',
      'compareDocumentPosition',
    ]) {
      Object.defineProperty(form, name, {
        value: document.createElement('input'),
        configurable: true,
      })
    }
    state.ref(form)
  }
  const stop = mount(
    () => (
      <div>
        <form ref={attach}>
          <button disabled={!state.valid}>Save</button>
        </form>
        <input name="note" form="external" required />
      </div>
    ),
    host,
  )
  const form = host.querySelector('form')!
  const button = host.querySelector('button')!
  const outside = host.querySelector('input')!
  try {
    await nextTick()
    expect(button.disabled).toBe(false)
    form.setAttribute('id', 'external')
    await nextTick()
    expect(button.disabled).toBe(true)
    outside.required = false
    await nextTick()
    expect(button.disabled).toBe(false)
    outside.required = true
    await nextTick()
    expect(button.disabled).toBe(true)
    form.removeAttribute('id')
    await nextTick()
    expect(button.disabled).toBe(false)
  } finally {
    stop()
  }
})

it('keeps repeated errors in tree order across direct reassignment without an event', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const { state } = basic()
  const id = 'order:7[edit]'
  const stop = mount(
    () => (
      <div>
        <input name="note" form={id} />
        <form id={id} ref={state.ref}>
          <input name="note" form={id} />
          <input name="note" />
        </form>
        <input name="note" form={id} />
      </div>
    ),
    host,
  )
  const [before, explicit, inside, after] = host.querySelectorAll('input')
  try {
    for (const [i, control] of [before, explicit, inside, after].entries())
      control.setCustomValidity('Field ' + i)
    expect(state.errors.note).toBe('Field 3')
    after.setAttribute('form', 'elsewhere')
    expect(state.errors.note).toBe('Field 2')
    inside.disabled = true
    expect(state.errors.note).toBe('Field 1')
    explicit.setAttribute('form', 'elsewhere')
    expect(state.errors.note).toBe('Field 0')
    before.removeAttribute('form')
    expect(state.errors).toEqual({})
    expect(state.valid).toBe(true)
  } finally {
    stop()
  }
})

it('tracks disabled ancestors and first-legend exceptions for a form without an ID', async () => {
  const group = document.createElement('fieldset')
  const host = document.createElement('legend')
  group.append(host)
  document.body.append(group)
  const { state } = basic()
  const stop = mount(
    () => (
      <form ref={state.ref}>
        <input name="note" required />
        <button disabled={!state.valid}>Save</button>
        <output>{state.errors.note || 'OK'}</output>
      </form>
    ),
    host,
  )
  async function check(valid: boolean) {
    await nextTick()
    expect(host.querySelector('button')!.disabled).toBe(!valid)
    expect(host.querySelector('output')!.textContent === 'OK').toBe(valid)
    expect(state.valid).toBe(valid)
  }
  try {
    await check(false)
    group.disabled = true
    await check(false)
    const earlier = document.createElement('legend')
    group.prepend(earlier)
    await check(true)
    group.disabled = false
    await check(false)
    group.disabled = true
    await check(true)
    earlier.remove()
    await check(false)
  } finally {
    stop()
  }
})

it('follows external controls only within the mounted shadow root and releases listeners', async () => {
  const shadow = document.createElement('div').attachShadow({ mode: 'open' })
  const host = document.createElement('section')
  const input = document.createElement('input')
  input.name = 'note'
  input.setAttribute('form', 'first')
  shadow.append(host, input)
  const outer = document.createElement('form')
  outer.id = 'first'
  document.body.append(outer, shadow.host)
  const first = basic().state
  const second = basic().state
  const remove = vi.spyOn(shadow, 'removeEventListener')
  const stop = mount(
    () => (
      <div>
        <form id="first" ref={first.ref}>
          <button disabled={!first.valid}>First</button>
        </form>
        <form id="second" ref={second.ref}>
          <button disabled={!second.valid}>Second</button>
        </form>
      </div>
    ),
    host,
  )
  async function check(a: boolean, b: boolean) {
    await nextTick()
    expect([...host.querySelectorAll('button')].map((node) => !node.disabled)).toEqual([a, b])
  }
  try {
    await check(true, true)
    input.required = true
    await check(false, true)
    input.setAttribute('form', 'second')
    await check(true, false)
    second.setError('note', 'Server error')
    edit(input, 'saved')
    await check(true, true)
    input.value = ''
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await check(true, false)
    input.required = false
    await check(true, true)
  } finally {
    stop()
  }
  expect(remove).toHaveBeenCalledWith('input', expect.any(Function), true)
  expect(remove).toHaveBeenCalledWith('change', expect.any(Function), true)
  remove.mockRestore()
})

it('refreshes only the affected forms when external controls enter, move, or leave', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const a = basic(),
    b = basic(),
    c = basic()
  const observed = vi.fn()
  const stop = mount(() => {
    effect(() => observed(c.state.valid))
    return (
      <div>
        <form id="first" ref={a.state.ref}>
          <button disabled={!a.state.valid}>A</button>
        </form>
        <form id="second" ref={b.state.ref}>
          <button disabled={!b.state.valid}>B</button>
        </form>
        <form id="other" ref={c.state.ref} />
      </div>
    )
  }, host)
  const wrapper = document.createElement('section')
  wrapper.innerHTML = '<input form="first" name="note" required>'
  const input = wrapper.querySelector('input')!
  const [one, two] = host.querySelectorAll('button')
  const second = host.querySelector('#second')!
  async function check(invalid: string) {
    await nextTick()
    expect([one.disabled, two.disabled]).toEqual([invalid === 'first', invalid === 'second'])
    expect(observed).not.toHaveBeenCalled()
  }
  try {
    await nextTick()
    observed.mockClear()
    document.body.append(wrapper)
    await check('first')
    input.setAttribute('form', 'second')
    await check('second')
    input.required = false
    await check('')
    input.required = true
    await check('second')
    second.id = 'renamed'
    await check('')
    second.id = 'second'
    await check('second')
    wrapper.remove()
    await check('')
    document.body.append(wrapper)
    await check('second')
    input.removeAttribute('form')
    await check('')
    host.querySelector('#first')!.append(input)
    await check('first')
    input.setAttribute('form', 'second')
    await check('second')
    input.removeAttribute('form')
    await check('first')
  } finally {
    stop()
    wrapper.remove()
  }
})

it('clears server errors only for the current owner of an external input', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const a = basic(),
    b = basic()
  const owner = signal('first')
  const save = vi.fn()
  const stop = mount(
    () => (
      <section>
        <form
          id="first"
          ref={a.state.ref}
          onSubmit={(e) => {
            e.preventDefault()
            save(a.note.value)
          }}
        />
        <form id="second" ref={b.state.ref} />
        <input name="note" form={owner.value} bind:value={a.note.value} debounce={1000} />
      </section>
    ),
    host,
  )
  try {
    const field = host.querySelector('input')!
    a.state.setError('note', 'Taken')
    b.state.setError('note', 'Other')
    edit(field, 'available')
    field.form!.requestSubmit()
    expect(save.mock.calls).toEqual([['available']])
    expect(a.state.errors.note).toBeUndefined()
    expect(b.state.errors.note).toBe('Other')
    owner.value = 'second'
    await nextTick()
    a.state.setError('note', 'Leave this')
    field.dispatchEvent(new Event('change', { bubbles: true }))
    expect(a.state.errors.note).toBe('Leave this')
    expect(b.state.errors.note).toBeUndefined()
  } finally {
    stop()
  }
})

it('distinguishes unvalidated drafts from explicit validation and unfinished edits', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const { note, state } = basic()
  const save = vi.fn()
  const stop = mount(
    () => (
      <form
        ref={state.ref}
        onSubmit={(e) => {
          e.preventDefault()
          save(note.value)
        }}
      >
        <input name="note" bind:value={note.value} debounce={5000} />
        <input required />
        <button type="submit" formnovalidate>
          Draft
        </button>
      </form>
    ),
    host,
  )
  try {
    const field = host.querySelector('input')!,
      form = field.form!
    const draft = host.querySelector('button')!
    edit(field, 'draft')
    form.noValidate = true
    form.requestSubmit()
    expect(save.mock.calls).toEqual([['draft']])
    expect(state.validate()).toBe(false)
    form.noValidate = false
    edit(field, 'more')
    form.dispatchEvent(
      new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: draft }),
    )
    expect(save.mock.calls).toEqual([['draft'], ['more']])
    field.dispatchEvent(new CompositionEvent('compositionstart'))
    edit(field, 'partial')
    form.dispatchEvent(
      new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: draft }),
    )
    expect(save).toHaveBeenCalledTimes(2)
  } finally {
    stop()
  }
})

it('keeps malformed smart edits and controller errors out of unvalidated submissions', () => {
  const { form, price, note, state, save, stop } = setup()
  try {
    form.noValidate = true
    edit(price, '1.')
    edit(note, 'draft')
    form.requestSubmit()
    expect(save).not.toHaveBeenCalled()
    edit(price, '1.00')
    state.setError('note', 'Duplicate')
    form.requestSubmit()
    expect(save).not.toHaveBeenCalled()
    edit(note, 'unique')
    form.requestSubmit()
    expect(save.mock.calls).toEqual([[100, 'unique']])
  } finally {
    stop()
  }
})

it.each(['ordinary', 'smart'])(
  'reads the model once per %s input when only dirty is observed',
  async (mode) => {
    const host = document.createElement('div')
    document.body.append(host)
    const note = signal('')
    const read = vi.fn(() => ({ note: note.value }))
    const state = createForm(read, () => {})
    const render = vi.fn()
    const stop = mount(() => {
      const view = (
        <form ref={state.ref}>
          {mode === 'ordinary' ? (
            <input name="note" required bind:value={note.value} />
          ) : (
            <input name="note" required bind:value={note.value} debounce={0} />
          )}
        </form>
      )
      effect(() => render(state.dirty))
      return view
    }, host)
    try {
      const input = host.querySelector('input')!
      // Imperative validation reads must not turn on a model subscription.
      expect(state.valid).toBe(false)
      expect(state.errors.note).toBe(input.validationMessage)
      await nextTick()
      for (const value of ['Ada', '']) {
        render.mockClear()
        read.mockClear()
        edit(input, value)
        await nextTick()
        expect(render).toHaveBeenLastCalledWith(!!value)
        expect(read).toHaveBeenCalledOnce()
        expect(render).toHaveBeenCalledOnce()
        expect(state.valid).toBe(!!value)
      }
    } finally {
      stop()
    }
  },
)

it('refreshes rendered validity when the form reader returns a reactive record by reference', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const row = reactive({ note: '' })
  const state = createForm(
    () => row,
    (saved) => Object.assign(row, saved),
  )
  const stop = mount(
    () => (
      <form ref={state.ref}>
        <button disabled={!state.valid}>Save</button>
        <output>{state.errors.note ?? 'OK'}</output>
        <span>{state.dirty ? 'edited' : 'clean'}</span>
        <input name="note" required bind:value={row.note} />
      </form>
    ),
    host,
  )
  try {
    const input = host.querySelector('input')!
    for (const value of ['', 'Ada', '']) {
      row.note = value
      await nextTick()
      expect(input.value).toBe(value)
      expect(host.querySelector('span')!.textContent).toBe(value ? 'edited' : 'clean')
      expect(state.valid).toBe(!!value)
      expect(host.querySelector('button')!.disabled).toBe(!value)
      expect(host.querySelector('output')!.textContent).toBe(input.validationMessage || 'OK')
    }
  } finally {
    stop()
  }
})

it('tracks validity and errors when their first readers appear after mount', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const { state, note } = basic()
  const show = signal(false)
  const stop = mount(
    () => (
      <form ref={state.ref}>
        <button disabled={show.value && !state.valid}>Save</button>
        <output>{show.value && (state.errors.note ?? 'OK')}</output>
        <input name="note" required bind:value={note.value} />
      </form>
    ),
    host,
  )
  try {
    const input = host.querySelector('input')!
    async function check(valid: boolean) {
      await nextTick()
      expect(host.querySelector('button')!.disabled).toBe(!valid)
      expect(host.querySelector('output')!.textContent).toBe(valid ? 'OK' : input.validationMessage)
    }
    await nextTick()
    show.value = true
    note.value = 'Ada'
    await check(true)
    note.value = ''
    await check(false)
    note.value = 'Bea'
    await check(true)
    input.setCustomValidity('Taken')
    note.value = 'Cal'
    await check(false)
    input.setCustomValidity('')
    note.value = 'Dan'
    await check(true)
  } finally {
    stop()
  }
})

it('rechecks the model and native validity when another signal reruns the reader', async () => {
  const host = document.createElement('div')
  const model = { note: '' }
  const state = createForm(
    () => ({ ...model }),
    () => {},
  )
  const tick = signal(0)
  const render = vi.fn()
  const stop = mount(() => {
    const view = (
      <form ref={state.ref}>
        <input name="note" required />
      </form>
    )
    effect(() => render(tick.value, state.dirty, state.valid, state.errors.note))
    return view
  }, host)
  try {
    const input = host.querySelector('input')!
    await nextTick()
    expect(render).toHaveBeenLastCalledWith(0, false, false, input.validationMessage)
    // Neither the plain object nor these DOM writes send input events.
    model.note = 'Ada'
    input.value = model.note
    tick.value++
    await nextTick()
    expect(render).toHaveBeenLastCalledWith(1, true, true, undefined)
    input.setCustomValidity('Taken')
    tick.value++
    await nextTick()
    expect(render).toHaveBeenLastCalledWith(2, true, false, 'Taken')
  } finally {
    stop()
  }
})

it.each(['internal', 'external'])(
  'refreshes rendered validity when the checked attribute of an %s checkbox changes',
  async (location) => {
    const host = document.createElement('div')
    document.body.append(host)
    const { state } = basic()
    const stop = mount(
      () => (
        <form id="choice" ref={state.ref}>
          <button disabled={!state.valid}>Save</button>
          <output>{state.errors.note ?? 'OK'}</output>
        </form>
      ),
      host,
    )
    try {
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.name = 'note'
      input.required = true
      if (location === 'external') {
        input.setAttribute('form', 'choice')
        host.append(input)
      } else host.querySelector('form')!.append(input)
      for (const checked of [false, true, false]) {
        input.toggleAttribute('checked', checked)
        await nextTick()
        expect(input.checked).toBe(checked)
        expect(host.querySelector('button')!.disabled).toBe(!checked)
        expect(host.querySelector('output')!.textContent).toBe(
          checked ? 'OK' : input.validationMessage,
        )
      }
    } finally {
      stop()
    }
  },
)

it.each(['ordinary', 'mixed'])(
  'avoids control scans for pending and edited state while reading native validity live for %s controls',
  async (mode) => {
    const host = document.createElement('div')
    document.body.append(host)
    const note = signal('')
    const read = vi.fn(() => ({ note: note.value }))
    const state = createForm(read, () => {})
    const render = vi.fn()
    const stop = mount(() => {
      const view = (
        <form ref={state.ref}>
          {mode === 'ordinary' ? (
            <input name="note" bind:value={note.value} />
          ) : (
            <input name="note" bind:value={note.value} debounce={0} />
          )}
          {mode === 'mixed' && <input name="other" bind:committed={note.value} />}
        </form>
      )
      effect(() => render(state.dirty, state.valid, state.pending, state.errors.note, state.edited))
      return view
    }, host)
    try {
      const form = host.querySelector('form')!
      const input = form.querySelector('input')!
      await nextTick()
      const scans = vi.spyOn(HTMLFormElement.prototype, 'elements', 'get')
      render.mockClear()
      read.mockClear()
      edit(input, 'Ada')
      await nextTick()
      expect(render.mock.calls.length).toBeLessThanOrEqual(2)
      expect(render).toHaveBeenLastCalledWith(true, true, false, undefined, ['note'])
      expect(scans.mock.calls.length).toBeLessThanOrEqual(4)
      expect(read.mock.calls.length).toBeLessThanOrEqual(5)
      scans.mockClear()
      expect([state.dirty, state.edited, state.pending]).toEqual([true, ['note'], false])
      expect(scans).not.toHaveBeenCalled()
      scans.mockRestore()
      input.required = true
      input.value = ''
      expect(state.valid).toBe(false)
      expect(state.errors.note).toBe(input.validationMessage)
      input.value = 'ok'
      expect(state.valid).toBe(true)
      input.setCustomValidity('Taken')
      expect(state.valid).toBe(false)
      expect(state.errors.note).toBe('Taken')
      input.setCustomValidity('')
      expect(state.valid).toBe(true)
      input.value = ''
      input.setAttribute('form', 'none')
      expect(state.valid).toBe(true)
      input.removeAttribute('form')
      expect(state.valid).toBe(false)
    } finally {
      stop()
    }
  },
)

it('keeps draft edits with the live owner across reassignment, composition and disposal', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const a = basic(),
    b = basic()
  const value = signal('')
  const show = signal(true)
  const stop = mount(
    () => (
      <div>
        <form id="a" ref={a.state.ref}>
          <output>{a.state.pending ? 'pending' : 'clear'}</output>
        </form>
        <form id="b" ref={b.state.ref}>
          <output>{b.state.pending ? 'pending' : 'clear'}</output>
        </form>
        {show.value && <input name="note" form="a" bind:value={value.value} debounce={60000} />}
      </div>
    ),
    host,
  )
  try {
    const field = host.querySelector('input')!
    const [one, two] = host.querySelectorAll('output')
    edit(field, 'draft')
    expect(a.state.pending).toBe(true)
    expect(a.state.dirty).toBe(true)
    expect(b.state.edited).toEqual([])
    await nextTick()
    expect(one.textContent).toBe('pending')
    field.setAttribute('form', 'b')
    expect(a.state.pending).toBe(false)
    expect(a.state.edited).toEqual([])
    expect(b.state.pending).toBe(true)
    expect(b.state.edited).toEqual(['note'])
    await nextTick()
    expect([one.textContent, two.textContent]).toEqual(['clear', 'pending'])
    b.state.reset()
    expect(b.state.pending).toBe(false)
    field.dispatchEvent(new CompositionEvent('compositionstart'))
    field.setAttribute('form', 'a')
    expect(a.state.valid).toBe(false)
    expect(b.state.valid).toBe(true)
    expect(a.state.pending).toBe(true)
    show.value = false
    await nextTick()
    expect(a.state.pending).toBe(false)
    expect(a.state.edited).toEqual([])
    expect(one.textContent).toBe('clear')
  } finally {
    stop()
  }
})

it('rechecks the name and owner of a rejected edit before observer delivery', () => {
  const { state, price, form, stop } = setup()
  try {
    edit(price, '1.')
    expect([state.pending, state.dirty, state.edited]).toEqual([false, true, ['cents']])
    price.name = 'note'
    expect(state.edited).toEqual(['note'])
    price.setAttribute('form', 'replacement')
    expect(state.dirty).toBe(false)
    form.id = 'replacement'
    expect(state.dirty).toBe(true)
    price.name = 'cents'
    edit(price, '1.00')
    expect(state.edited).toEqual([])
    expect(state.dirty).toBe(false)
    expect(state.valid).toBe(true)
  } finally {
    stop()
  }
})

it('updates external disabled groups and a required select when options change', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const { state } = basic()
  const stop = mount(
    () => (
      <form id="profile" ref={state.ref}>
        <button disabled={!state.valid}>Save</button>
      </form>
    ),
    host,
  )
  const group = document.createElement('fieldset')
  group.innerHTML = '<input name="note" form="profile" required>'
  const select = document.createElement('select')
  select.setAttribute('form', 'profile')
  select.name = 'note'
  select.required = true
  const choices = document.createElement('optgroup')
  select.append(choices)
  async function check(valid: boolean) {
    await nextTick()
    expect(state.valid).toBe(valid)
    expect(host.querySelector('button')!.disabled).toBe(!valid)
  }
  try {
    document.body.append(group)
    await check(false)
    group.disabled = true
    await check(true)
    group.disabled = false
    await check(false)
    group.remove()
    document.body.append(select)
    await check(false)
    choices.append(new Option('Ready', 'yes', true, true))
    await check(true)
    choices.replaceChildren()
    await check(false)
  } finally {
    stop()
    group.remove()
    select.remove()
  }
})

it('invalidates computed validity, messages and pending input during the same event', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const note = signal('')
  const state = createForm(
    () => ({ note: note.value }),
    () => {},
  )
  const valid = computed(() => state.valid)
  const messages = computed(() => state.errors.note)
  const pending = computed(() => state.pending)
  const seen: unknown[] = []
  const stop = mount(
    () => (
      <form ref={state.ref}>
        <input
          required
          name="note"
          bind:value={note.value}
          debounce={500}
          onInput={() => seen.push([valid.value, messages.value, pending.value])}
        />
      </form>
    ),
    host,
  )
  try {
    await nextTick()
    state.setError('note', 'Duplicate')
    expect([valid.value, messages.value, pending.value]).toEqual([false, 'Duplicate', false])
    edit(host.querySelector('input')!, 'Ada')
    expect(seen).toEqual([[true, undefined, true]])
    expect([valid.value, messages.value, pending.value]).toEqual([true, undefined, true])
  } finally {
    stop()
  }
})

it('reads native controls and validates even when named properties shadow the form', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const value = signal('')
  const state = createForm(
    () => ({ elements: value.value }),
    (saved) => {
      value.value = saved.elements
    },
  )
  const submit = vi.fn((event: Event) => event.preventDefault())
  const stop = mount(
    () => (
      <form ref={state.ref} onSubmit={submit}>
        <input name="elements" required bind:value={value.value} debounce={60000} />
        <input name="checkValidity" />
        <input name="noValidate" />
        <input name="reset" />
      </form>
    ),
    host,
  )
  try {
    const form = host.querySelector('form')!
    for (const field of form.querySelectorAll('input')) {
      // jsdom lacks the named lookup exposed by form elements in browsers.
      Object.defineProperty(form, field.name, { value: field, configurable: true })
    }
    const field = host.querySelector('input')!
    expect(state.valid).toBe(false)
    expect(state.errors.elements).toBe(field.validationMessage)
    expect(state.validate()).toBe(false)
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    expect(submit).not.toHaveBeenCalled()
    edit(field, 'now')
    expect(state.pending).toBe(true)
    expect(state.validate()).toBe(true)
    expect(state.snapshot()).toEqual({ elements: 'now' })
    edit(field, 'later')
    HTMLFormElement.prototype.reset.call(form)
    expect(state.pending).toBe(false)
    expect(field.value).toBe('')
    await nextTick()
    expect(state.valid).toBe(false)
  } finally {
    stop()
  }
})

it('rechecks the last changed field without walking the whole model on repeated edits', () => {
  const values: Record<string, string> = {}
  for (let i = 0; i < 1000; i++) values['field' + i] = ''
  const ownKeys = vi.fn(Reflect.ownKeys)
  const row = new Proxy(values, { ownKeys })
  const state = createForm(
    () => row,
    (saved) => Object.assign(values, saved),
  )
  values.field999 = 'one'
  expect(state.dirty).toBe(true)
  ownKeys.mockClear()
  values.field999 = 'two'
  expect(state.dirty).toBe(true)
  expect(ownKeys).not.toHaveBeenCalled()
  values.field0 = 'other'
  expect(state.edited).toEqual(['field0', 'field999'])
  values.field999 = ''
  expect(state.dirty).toBe(true)
  values.field0 = ''
  expect(state.dirty).toBe(false)
})

it('rechecks live fields when earlier edits, saves and resets change the baseline', () => {
  const model = reactive({ a: '', z: '' })
  const state = createForm(
    () => model,
    (saved) => Object.assign(model, saved),
  )
  const dirty = computed(() => state.dirty)
  model.z = 'first'
  expect(dirty.value).toBe(true)
  const sent = state.snapshot()
  model.z = 'second'
  expect(dirty.value).toBe(true)
  model.a = 'also changed'
  model.z = ''
  expect(dirty.value).toBe(true)
  model.a = ''
  expect(dirty.value).toBe(false)
  state.markSaved(sent)
  expect(dirty.value).toBe(true)
  const obsolete = state.snapshot()
  state.reset()
  state.markSaved(obsolete)
  expect(model.z).toBe('first')
  expect(dirty.value).toBe(false)
})

it('reads a reverted getter only once and honors enumerable, own model keys', () => {
  const first = signal(0)
  const last = signal(NaN)
  const getLast = vi.fn(() => last.value)
  let row = {
    get first() {
      return first.value
    },
    get last() {
      return getLast()
    },
  }
  const state = createForm(
    () => row,
    () => {},
  )
  last.value = -0
  expect(state.dirty).toBe(true)
  getLast.mockClear()
  last.value = NaN
  expect(state.dirty).toBe(false)
  expect(getLast).toHaveBeenCalledOnce()
  first.value = -0
  expect(state.dirty).toBe(true)
  first.value = 0
  expect(state.dirty).toBe(false)
  state.markSaved(state.snapshot())
  last.value = 4
  expect(state.dirty).toBe(true)
  const inherited = vi.fn(() => 4)
  const proto = Object.defineProperty({}, 'last', { get: inherited })
  row = Object.create(proto, { first: { enumerable: true, value: 0 } })
  expect(state.dirty).toBe(true)
  expect(state.edited).toEqual(['last'])
  Object.defineProperty(row, 'last', { enumerable: false, get: inherited })
  expect(state.dirty).toBe(true)
  expect(state.edited).toEqual(['last'])
  state.markSaved(state.snapshot())
  expect(state.dirty).toBe(false)
  expect(inherited).not.toHaveBeenCalled()
})

it('keeps input events and pending drafts observable after a repeated field edit', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const model = { note: '' }
  const value = signal('')
  const state = createForm(
    () => model,
    (saved) => Object.assign(model, saved),
  )
  const stop = mount(
    () => (
      <form ref={state.ref}>
        <input name="note" bind:committed={value.value} />
        <output>{state.dirty ? 'edited' : 'clean'}</output>
      </form>
    ),
    host,
  )
  try {
    const input = host.querySelector('input')!
    const output = host.querySelector('output')!
    for (const text of ['a', 'b', '']) {
      model.note = text
      edit(input, text)
      await nextTick()
      expect(output.textContent).toBe(text ? 'edited' : 'clean')
    }
    model.note = 'draft'
    expect(state.dirty).toBe(true)
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    model.note = ''
    edit(input, 'pending')
    expect(state.dirty).toBe(true)
    expect(state.edited).toEqual(['note'])
    input.dispatchEvent(new CompositionEvent('compositionend'))
    await nextTick()
    expect(output.textContent).toBe('clean')
  } finally {
    stop()
  }
})

it('tracks removed keys and own undefined values across reset and save', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const values = signal<Record<string, string | undefined>>({ a: 'first', b: 'second' })
  const state = createForm(
    () => values.value,
    (s) => {
      values.value = s
    },
  )
  const stop = mount(
    () => (
      <form ref={state.ref}>
        <input name="a" />
        {'b' in values.value && <input name="b" />}
        <output>{state.dirty ? 'edited' : 'saved'}</output>
      </form>
    ),
    host,
  )
  try {
    values.value = { a: 'first' }
    await nextTick()
    expect(host.querySelectorAll('input')).toHaveLength(1)
    expect(state.dirty).toBe(true)
    expect(state.edited).toEqual(['b'])
    expect(host.querySelector('output')!.textContent).toBe('edited')
    const submitted = state.snapshot()
    values.value = { a: 'first', c: undefined }
    expect(state.edited).toEqual(['c', 'b'])
    state.markSaved(submitted)
    expect(state.edited).toEqual(['c'])
    state.reset()
    expect(values.value).toEqual({ a: 'first' })
    values.value = { a: 'first', c: undefined }
    state.markSaved(state.snapshot())
    expect(state.dirty).toBe(false)
    values.value = { a: 'first', d: undefined }
    expect(state.edited).toEqual(['d', 'c'])
    values.value = { a: 'first' }
    expect(state.edited).toEqual(['c'])
    state.reset()
    expect(Object.hasOwn(values.value, 'c')).toBe(true)
    expect(state.edited).toEqual([])
  } finally {
    stop()
  }
})

it.each(['nested', 'external'])(
  'updates %s option validity and first-legend exemptions',
  async (location) => {
    const host = document.createElement('div')
    document.body.append(host)
    const { state } = basic()
    const stop = mount(
      () => (
        <form id="owner" ref={state.ref}>
          <button disabled={!state.valid}>Save</button>
        </form>
      ),
      host,
    )
    const owner = host.querySelector('form')!
    const external = location === 'external'
    const source = external ? host : owner
    const selection = document.createElement('select')
    selection.required = true
    selection.name = 'note'
    if (external) selection.setAttribute('form', 'owner')
    const option = new Option('None', '')
    selection.append(option)
    const check = async (expected: boolean) => {
      await nextTick()
      expect(state.valid).toBe(expected)
      expect(host.querySelector('button')!.disabled).toBe(!expected)
    }
    try {
      source.append(selection)
      await check(false)
      option.value = 'ok'
      await check(true)
      option.value = ''
      await check(false)
      option.removeAttribute('value')
      await check(true)
      option.firstChild!.textContent = ''
      await check(false)
      option.textContent = 'United'
      await check(true)
      selection.remove()
      const group = document.createElement('fieldset')
      group.disabled = true
      group.innerHTML = '<legend><input name="note" required></legend>'
      if (external) group.querySelector('input')!.setAttribute('form', 'owner')
      source.append(group)
      await check(false)
      const blank = document.createElement('legend')
      group.prepend(blank)
      await check(true)
      blank.remove()
      await check(false)
    } finally {
      stop()
    }
  },
)

it.each(['local', 'linked'])(
  'keeps %s select errors live alongside native and server errors',
  (location) => {
    const host = document.createElement('div')
    document.body.append(host)
    const { state } = basic()
    const stop = mount(
      () => (
        <form id="choices" ref={state.ref}>
          <input name="note" />
        </form>
      ),
      host,
    )
    const form = host.querySelector('form')!
    const input = host.querySelector('input')!
    const select = document.createElement('select')
    const option = new Option('Ready', 'ready')
    select.required = true
    select.append(option)
    const invalid = vi.fn()
    select.addEventListener('invalid', invalid)
    try {
      expect(state.valid).toBe(true)
      if (location === 'linked') {
        select.setAttribute('form', 'choices')
        host.prepend(select)
      } else form.append(select)
      option.value = ''
      expect(state.valid).toBe(false)
      expect(state.errors).toEqual({})
      select.name = 'note'
      input.setCustomValidity('In use')
      const current = location === 'linked' ? 'In use' : select.validationMessage
      expect(state.errors.note).toBe(current)
      state.setError('note', 'Server')
      expect(state.errors.note).toBe('Server')
      state.setError('note', '')
      expect(state.errors.note).toBe(current)
      option.value = 'ok'
      expect(state.errors.note).toBe('In use')
      input.setCustomValidity('')
      expect(state.valid).toBe(true)
      expect(state.errors).toEqual({})
      expect(invalid).not.toHaveBeenCalled()
    } finally {
      stop()
    }
  },
)

it('reads live form validity silently and includes external owners and custom errors', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const state = createForm(
    () => ({ note: '' }),
    () => {},
  )
  const stop = mount(
    () => (
      <div>
        <form id="silent" ref={state.ref}>
          <input name="note" />
        </form>
        <input name="note" form="silent" required />
      </div>
    ),
    host,
  )
  try {
    const field = host.querySelectorAll('input')[1]
    const invalid = vi.fn()
    field.addEventListener('invalid', invalid)
    expect(state.valid).toBe(false)
    expect(state.errors.note).toBe(field.validationMessage)
    field.value = 'ok'
    expect(state.valid).toBe(true)
    expect(state.errors.note).toBeUndefined()
    field.setCustomValidity('Taken')
    expect(state.valid).toBe(false)
    expect(state.errors.note).toBe('Taken')
    field.disabled = true
    expect(state.valid).toBe(true)
    expect(state.errors.note).toBeUndefined()
    state.setError('note', 'Server')
    expect(state.valid).toBe(false)
    expect(state.errors.note).toBe('Server')
    expect(invalid).not.toHaveBeenCalled()
    field.disabled = false
    expect(state.validate()).toBe(false)
    expect(invalid).toHaveBeenCalledOnce()
  } finally {
    stop()
  }
})

it('supports form controls masking the document, containment and selector APIs', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const state = createForm(
    () => ({ note: '' }),
    () => {},
  )
  function attach(form: HTMLFormElement) {
    for (const name of ['ownerDocument', 'contains', 'matches']) {
      Object.defineProperty(form, name, {
        value: document.createElement('input'),
        configurable: true,
      })
    }
    state.ref(form)
  }
  const stop = mount(
    () => (
      <div>
        <form id="masked" ref={attach} />
        <input name="note" form="masked" required />
      </div>
    ),
    host,
  )
  try {
    const field = host.querySelector('input')!
    state.setError('note', 'Not available')
    expect(state.errors.note).toBe('Not available')
    edit(field, 'updated')
    expect(state.valid).toBe(true)
    expect(state.errors.note).toBeUndefined()
  } finally {
    stop()
  }
})

it('ignores unrelated custom controls whose form property is an ID', () => {
  const host = document.createElement('div')
  const control = document.createElement('custom-input')
  Object.defineProperty(control, 'form', { value: 'another-form' })
  document.body.append(host, control)
  const state = createForm(
    () => ({ note: '' }),
    () => {},
  )
  const stop = mount(() => <form ref={state.ref} />, host)
  const errors: unknown[] = []
  function report(event: ErrorEvent) {
    errors.push(event.error)
    event.preventDefault()
  }
  window.addEventListener('error', report)
  try {
    for (const type of ['input', 'change'])
      control.dispatchEvent(new Event(type, { bubbles: true }))
    expect(errors).toEqual([])
  } finally {
    window.removeEventListener('error', report)
    stop()
  }
})

it('moves validity observation from a detached mount into its late shadow root', async () => {
  const host = document.createElement('div')
  const shadow = document.createElement('div').attachShadow({ mode: 'open' })
  document.body.append(shadow.host)
  const local = basic().state
  const linked = basic().state
  const stop = mount(
    () => (
      <section>
        <fieldset>
          <form ref={local.ref}>
            <input required name="note" />
            <button disabled={!local.valid}>Save</button>
          </form>
        </fieldset>
        <form id="remote" ref={linked.ref}>
          <button disabled={!linked.valid}>Save linked</button>
        </form>
        <input form="remote" name="note" />
      </section>
    ),
    host,
  )
  const shown = () => Array.from(host.querySelectorAll('button'), (button) => !button.disabled)
  const remove = vi.spyOn(shadow, 'removeEventListener')
  try {
    await nextTick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    shadow.append(host)
    await nextTick()
    expect(shown()).toEqual([false, true])
    const fieldset = host.querySelector('fieldset')!
    const remote = host.querySelector<HTMLInputElement>('input[form]')!
    fieldset.disabled = true
    remote.required = true
    await nextTick()
    expect(shown()).toEqual([true, false])
    shadow.append(remote)
    edit(remote, 'ok')
    fieldset.disabled = false
    await nextTick()
    expect(shown()).toEqual([false, true])
  } finally {
    stop()
  }
  expect(remove).toHaveBeenCalledWith('input', expect.any(Function), true)
  expect(remove).toHaveBeenCalledWith('change', expect.any(Function), true)
  remove.mockRestore()
})

it('tracks layout targets that change before shadow attachment and releases them on disposal', async () => {
  const observed = new Set<Element>()
  let notify!: () => void
  class Layout {
    constructor(callback: () => void) {
      notify = callback
    }
    observe(node: Element) {
      observed.add(node)
    }
    disconnect() {
      observed.clear()
    }
  }
  vi.stubGlobal('ResizeObserver', Layout)
  const host = document.createElement('section')
  const state = basic().state
  let stop: (() => void) | undefined
  try {
    stop = mount(
      () => (
        <form ref={state.ref} id="details">
          <button hidden>Save</button>
        </form>
      ),
      host,
    )
    const form = host.querySelector('form')!
    const first = form.querySelector('button')!
    await nextTick()
    expect(observed.has(first)).toBe(true)
    const label = document.createElement('label')
    const child = document.createElement('input')
    label.append(child)
    first.replaceWith(label)
    await nextTick()
    expect(observed.has(first)).toBe(false)
    expect(observed.has(child)).toBe(true)
    const wrapper = document.createElement('div')
    const sibling = document.createElement('button')
    sibling.setAttribute('form', 'details')
    host.append(wrapper, sibling)
    wrapper.append(form)
    await nextTick()
    expect(observed.has(wrapper)).toBe(true)
    expect(observed.has(sibling)).toBe(true)
    sibling.remove()
    await nextTick()
    expect(observed.has(sibling)).toBe(false)
    const shadow = document.createElement('div').attachShadow({ mode: 'open' })
    shadow.append(host)
    notify()
    expect(observed.size).toBe(0)
    host.remove()
    await nextTick()
    expect(observed.has(child)).toBe(true)
    stop()
    stop = undefined
    notify()
    expect(observed.size).toBe(0)
  } finally {
    stop?.()
    vi.unstubAllGlobals()
  }
})

it.each([false, true])(
  'releases the temporary box of an isolated linked form (attached: %s)',
  async (attached) => {
    const observed = new Set<Element>()
    let signalLayout!: () => void
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          signalLayout = callback
        }
        observe(target: Element) {
          observed.add(target)
        }
        disconnect() {
          observed.clear()
        }
      },
    )
    const form = document.createElement('form')
    form.id = 'account'
    form.style.display = 'contents'
    const { state } = basic()
    let valid = false
    const stop = createRoot((dispose) => {
      state.ref(form)
      effect(() => {
        valid = state.valid
      })
      return dispose
    })
    try {
      await nextTick()
      const target = form.querySelector('[aria-hidden=true]')!
      expect(observed.has(target)).toBe(true)
      expect(form.elements.length).toBe(0)
      if (attached) {
        const tree = document.createElement('div').attachShadow({ mode: 'closed' })
        const other = document.createElement('input')
        other.setAttribute('form', form.id)
        tree.append(other, form)
        signalLayout()
        expect(valid).toBe(true)
        expect(target.parentNode).toBe(null)
        other.required = true
        await nextTick()
        expect(valid).toBe(false)
      }
      stop()
      signalLayout()
      expect(form.childNodes.length).toBe(0)
      expect(observed.size).toBe(0)
    } finally {
      stop()
      vi.unstubAllGlobals()
    }
  },
)

it.each(['hidden', 'wrapper', 'template', 'replacement'])(
  'connects a boxless linked form without a resize notification (%s)',
  async (kind) => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    const form = document.createElement('form')
    form.id = 'linked'
    form.style.display = 'contents'
    form.hidden = kind === 'hidden'
    if (kind === 'template') form.append(document.createElement('template'))
    const wrapper = document.createElement('div')
    wrapper.style.display = 'contents'
    if (kind === 'wrapper') wrapper.append(form)
    const { state } = basic()
    const host = document.body.appendChild(document.createElement('div'))
    const tree = host.attachShadow({ mode: 'closed' })
    const other = document.createElement('input')
    other.setAttribute('form', form.id)
    tree.append(other)
    let shown = false
    const stop = createRoot((dispose) => {
      state.ref(form)
      effect(() => {
        shown = state.valid
      })
      return dispose
    })
    try {
      await nextTick()
      if (kind === 'replacement') {
        form.replaceChildren(document.createElement('template'))
        await nextTick()
      }
      expect(form.querySelectorAll('[aria-hidden=true]')).toHaveLength(1)
      expect(form.elements.length).toBe(0)
      tree.append(kind === 'wrapper' ? wrapper : form)
      await nextTick()
      expect(form.querySelector('[aria-hidden=true]')).toBeNull()
      expect(shown).toBe(true)
      other.required = true
      await nextTick()
      expect(shown).toBe(false)
    } finally {
      stop()
      host.remove()
      vi.unstubAllGlobals()
    }
  },
)

it.each(['hidden', 'contents', 'replacement'])(
  'tracks an outer fieldset after an anonymous form joins a closed shadow root (%s)',
  async (kind) => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    const host = document.body.appendChild(document.createElement('div'))
    const tree = host.attachShadow({ mode: 'closed' })
    const group = document.createElement('fieldset')
    const button = document.createElement('button')
    tree.append(group, button)
    const form = document.createElement('form')
    form.hidden = kind !== 'contents'
    const field = document.createElement('input')
    field.name = 'required'
    field.required = true
    if (kind === 'contents') {
      form.style.display = 'contents'
      field.hidden = true
    }
    form.append(field)
    const { state } = basic()
    const stop = createRoot((dispose) => {
      state.ref(form)
      effect(() => {
        button.disabled = !state.valid
      })
      return dispose
    })
    try {
      await nextTick()
      if (kind === 'replacement') {
        form.replaceChildren(field)
        await nextTick()
      }
      expect(button.disabled).toBe(true)
      group.append(form)
      await nextTick()
      expect(form.childNodes).toHaveLength(1)
      expect(form.elements).toHaveLength(1)
      group.disabled = true
      await nextTick()
      expect(field.willValidate).toBe(false)
      expect(button.disabled).toBe(false)
      group.disabled = false
      await nextTick()
      expect(button.disabled).toBe(true)
      form.remove()
      await nextTick()
      expect(form.querySelectorAll('[aria-hidden=true]')).toHaveLength(1)
    } finally {
      stop()
      host.remove()
      vi.unstubAllGlobals()
    }
    expect(form.childNodes).toHaveLength(1)
  },
)
