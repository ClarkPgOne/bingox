import { afterEach, expect, it, vi } from 'vitest'
import { effect, mount, nextTick, signal } from 'bingox'
import { createForm, type FormState } from 'bingox/forms'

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
