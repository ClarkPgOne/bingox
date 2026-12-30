import { afterEach, expect, it, vi } from 'vitest'
import { effect, flushSync, mount, nextTick, signal } from 'bingox'
import type { ModelProps } from 'bingox/components'
import { useModel, type ComponentModel } from 'bingox/forms'

function edit(input: HTMLInputElement, value: string, inputType = 'insertText') {
  input.value = value
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType }))
}
const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.useRealTimers()
})

it('uses a fallback only when needed and resets local values without another proposal', () => {
  const changes = vi.fn()
  const initial = signal('first')
  const row = signal(1)
  const props = {
    get defaultValue() {
      return initial.value
    },
    onUpdateValue: changes,
  }
  const model = useModel(props, 'value', { key: () => row.value, defaultValue: 'empty' })
  expect(model.controlled).toBe(false)
  initial.value = 'second'
  expect(model.value).toBe('first')
  model.value = 'draft'
  model.value = 'draft'
  expect(model.value).toBe('draft')
  model.reset()
  expect(model.value).toBe('first')
  row.value++
  expect(model.value).toBe('second')
  model.value = 'other'
  model.reset()
  expect(model.value).toBe('second')
  expect(changes.mock.calls).toEqual([['draft'], ['other']])
  const options: { checked?: boolean } = {}
  const checked = useModel(options, 'checked', { defaultValue: false })
  expect(checked.value).toBe(false)
  checked.value = true
  expect(checked.value).toBe(true)
  expect(options).toEqual({})
})

it('reads the latest callback without a receiver or reactive subscriptions and respects explicit values', () => {
  const value = signal('')
  const first = vi.fn()
  const notify = signal<(text: string) => void>(first)
  const model = useModel(
    Object.freeze({
      get value() {
        return value.value
      },
      get onUpdateValue() {
        return notify.value
      },
    }),
    'value',
    { defaultValue: 'ignored' },
  )
  expect(model.controlled).toBe(true)
  expect(model.value).toBe('')
  model.value = 'refused'
  expect(model.value).toBe('')
  expect(first).toHaveBeenCalledOnce()
  expect(first.mock.contexts[0]).toBeUndefined()
  notify.value = (next) => {
    value.value = next.trim()
  }
  model.value = ' trimmed '
  model.reset()
  expect(model.value).toBe('trimmed')
  const frozen = useModel(Object.freeze<{ checked: boolean }>({ checked: false }), 'checked')
  frozen.value = true
  expect(frozen.value).toBe(false)
})

it('does not subscribe the writer to parent reads, even if the listener throws', async () => {
  const flag = signal(0)
  const handler = vi.fn(() => {
    void flag.value
    throw new Error('failed')
  })
  const model = useModel({ value: 'original', onUpdateValue: handler }, 'value')
  const reads: string[] = []
  cleanups.push(
    effect(() => {
      reads.push(model.value)
    }),
  )
  cleanups.push(
    effect(() => {
      expect(() => {
        model.value = 'draft'
      }).toThrow('failed')
    }),
  )
  flag.value++
  await nextTick()
  expect(handler).toHaveBeenCalledOnce()
  expect(reads).toEqual(['original', 'original'])
})

it('keeps parent component binding reactive through automatic calculations and consecutive edits', async () => {
  const target = signal('a')
  function Input(props: ModelProps<'value', string>) {
    'use bingox'
    const model = useModel(props, 'value')
    const label = 'Value: ' + model.value
    return (
      <label>
        {label}
        <input bind:committed={model.value} />
      </label>
    )
  }
  const root = document.createElement('main')
  cleanups.push(mount(() => <Input bind:value={target.value} />, root))
  const input = root.querySelector('input')!
  edit(input, 'ab')
  edit(input, 'abc')
  expect(target.value).toBe('abc')
  await nextTick()
  expect(root.textContent).toBe('Value: abc')
  target.value = 'parent'
  await nextTick()
  expect(input.value).toBe('parent')
  expect(root.querySelector('input')).toBe(input)
})

it.each(['reset', 'switch', 'listener'] as const)(
  'ignores converted text after a %s during composition',
  async (mode) => {
    const row = signal(0)
    const changes: number[] = []
    const model = useModel(
      {
        value: 'same',
        onUpdateValue: () => {
          changes.push(row.value)
          if (mode === 'listener') row.value++
        },
      },
      'value',
      { key: () => row.value },
    )
    const root = document.createElement('main')
    cleanups.push(mount(() => <input bind:committed={model.value} />, root))
    const input = root.querySelector('input')!
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    input.value = 'preedit'
    if (mode === 'reset') model.reset()
    if (mode === 'switch') row.value++
    await nextTick()
    expect(input.value).toBe('preedit')
    input.value = 'converted'
    input.dispatchEvent(new CompositionEvent('compositionend', { data: 'converted' }))
    edit(input, 'late', 'insertFromComposition')
    await nextTick()
    expect(input.value).toBe('same')
    expect(changes).toEqual(mode === 'listener' ? [0] : [])
  },
)

it.each(['reset', 'switch', 'dispose', 'refuse'] as const)(
  'checks ownership before delayed writes on %s',
  async (mode) => {
    vi.useFakeTimers()
    const owner = signal(1)
    const changes = vi.fn()
    const model = useModel({ value: 'same', onUpdateValue: changes }, 'value', {
      key: () => owner.value,
    })
    const root = document.createElement('main')
    const stop = mount(() => <input bind:value={model.value} debounce={70} />, root)
    cleanups.push(stop)
    const input = root.querySelector('input')!
    edit(input, 'pending')
    if (mode === 'switch') owner.value = 2
    if (mode === 'reset') model.reset()
    if (mode === 'dispose') stop()
    vi.advanceTimersByTime(70)
    await nextTick()
    expect(changes.mock.calls).toEqual(mode === 'refuse' ? [['pending']] : [])
    if (mode !== 'dispose') expect(input.value).toBe('same')
  },
)

it('restores both controls when a parent declines a model proposal', async () => {
  const proposal = vi.fn()
  const model = useModel({ value: 'kept', onUpdateValue: proposal }, 'value')
  const root = document.createElement('main')
  cleanups.push(
    mount(
      () => (
        <form>
          <input name="a" bind:value={model.value} />
          <input name="b" bind:committed={model.value} />
        </form>
      ),
      root,
    ),
  )
  const form = root.querySelector('form')!
  const [a, b] = Array.from(form.querySelectorAll('input'))
  edit(a, 'a')
  edit(b, 'b')
  await nextTick()
  const data = new FormData(form)
  expect([a.value, b.value, data.get('a'), data.get('b')]).toEqual(Array(4).fill('kept'))
  expect(proposal.mock.calls).toEqual([['a'], ['b']])
})

it.each(['children', 'key', 'ref', 'onUpdateValue', 'constructor', 'invalid-key'] as const)(
  'refuses reserved model name %s',
  (name) => {
    expect(() => useModel({ [name]: 'text' } as Record<typeof name, string>, name)).toThrow(
      /model name/,
    )
  },
)

it('stops retained edit callbacks when their component is disposed', () => {
  let late!: ComponentModel<string>
  const save = vi.fn()
  function Field() {
    const model = useModel({ value: 'original', onUpdateValue: save }, 'value')
    const expose = () => {
      late = model
    }
    expose()
    return <input bind:committed={model.value} />
  }
  const stop = mount(Field, document.createElement('div'))
  stop()
  late.value = 'late'
  expect(save).not.toHaveBeenCalled()
})

it('preserves the active composition when the parent refreshes the same record', async () => {
  const label = signal('a')
  const propose = vi.fn()
  const model = useModel(
    {
      get value() {
        return label.value
      },
      onUpdateValue: propose,
    },
    'value',
  )
  const root = document.createElement('main')
  cleanups.push(mount(() => <input bind:committed={model.value} />, root))
  const input = root.querySelector('input')!
  input.dispatchEvent(new CompositionEvent('compositionstart'))
  input.value = 'interim'
  label.value = 'server'
  await nextTick()
  expect(input.value).toBe('interim')
  input.value = 'converted'
  input.dispatchEvent(new CompositionEvent('compositionend', { data: 'converted' }))
  edit(input, 'converted', 'insertFromComposition')
  await nextTick()
  expect(propose.mock.calls).toEqual([['converted']])
  expect(input.value).toBe('server')
})

it('ignores a forwarded checkbox click when capture switches to a record with the same value', async () => {
  const row = signal(0)
  const records = [signal(false), signal(false)]
  function Checkbox(props: {
    id: number
    checked: boolean
    onUpdateChecked(value: boolean): void
  }) {
    const model = useModel(props, 'checked', { key: () => props.id })
    return <input type="checkbox" bind:checked={model.value} />
  }
  const host = document.createElement('main')
  document.body.appendChild(host)
  cleanups.push(
    mount(
      () => (
        <Checkbox
          id={row.value}
          checked={records[row.value].value}
          onUpdateChecked={(value) => (records[row.value].value = value)}
        />
      ),
      host,
    ),
    () => host.remove(),
  )
  const box = host.querySelector('input')!
  host.addEventListener(
    'change',
    () => {
      row.value++
    },
    { capture: true, once: true },
  )
  box.click()
  await nextTick()
  expect(row.value).toBe(1)
  expect([records[0].value, records[1].value, box.checked]).toEqual([false, false, false])
  box.click()
  await nextTick()
  expect([records[0].value, records[1].value, box.checked]).toEqual([false, true, true])
})

it.each(['text', 'select', 'multiple'] as const)(
  'rejects stale %s edits even when the replacement model was read during capture',
  async (kind) => {
    const row = signal(0)
    const changes = vi.fn()
    const key = () => row.value
    const scalar = useModel({ defaultValue: 'a', onUpdateValue: changes }, 'value', { key })
    const list = useModel({ defaultValue: ['a'], onUpdateValue: changes }, 'value', { key })
    const host = document.createElement('main')
    function Field() {
      if (kind === 'text') return <input bind:value={scalar.value} />
      if (kind === 'select')
        return (
          <select bind:value={scalar.value}>
            <option value="a">A</option>
            <option value="b">B</option>
          </select>
        )
      return (
        <select multiple bind:values={list.value}>
          <option value="a">A</option>
          <option value="b">B</option>
        </select>
      )
    }
    cleanups.push(mount(Field, host))
    const field = host.firstElementChild as HTMLInputElement | HTMLSelectElement
    const type = kind === 'text' ? 'input' : 'change'
    const model = kind === 'multiple' ? list : scalar
    const change = () => {
      field.value = 'b'
      field.dispatchEvent(new Event(type, { bubbles: true }))
    }
    host.addEventListener(
      type,
      () => {
        row.value++
        void model.value
      },
      { capture: true, once: true },
    )
    change()
    await nextTick()
    expect(row.value).toBe(1)
    expect(field.value).toBe('a')
    expect(changes).not.toHaveBeenCalled()
    change()
    await nextTick()
    expect(field.value).toBe('b')
    expect(changes.mock.calls).toEqual([[kind === 'multiple' ? ['b'] : 'b']])
  },
)

it.each([
  ['c', false, 'flush'],
  ['a', false, 'flush'],
  ['c', true, 'flush'],
  ['a', true, 'flush'],
  ['c', false, 'refresh'],
  ['c', true, 'refresh'],
  ['c', false, 'edit'],
  ['c', true, 'edit'],
] as const)(
  'keeps a flushed replacement selection (%s) until its own edit (shadow %s, nested %s)',
  async (replacement, shadow, nested) => {
    const row = signal(0)
    const records = [signal(['a']), signal([replacement])]
    const writes = vi.fn((values: string[]) => (records[row.value].value = values))
    function Tags(props: { id: number; value: string[]; onUpdateValue(value: string[]): void }) {
      const model = useModel(props, 'value', { key: () => props.id })
      return (
        <select multiple bind:values={model.value}>
          <option value="a">A</option>
          <option value="b">B</option>
        </select>
      )
    }
    const host = document.createElement('main')
    if (shadow) document.createElement('div').attachShadow({ mode: 'closed' }).append(host)
    cleanups.push(
      mount(
        () => <Tags id={row.value} value={records[row.value].value} onUpdateValue={writes} />,
        host,
      ),
    )
    const tags = host.querySelector('select')!
    const edit = (value: string) => {
      tags.value = value
      tags.dispatchEvent(new Event('change', { bubbles: true }))
    }
    host.addEventListener(
      'change',
      () => {
        row.value++
        if (nested === 'refresh') {
          host.addEventListener('refresh', () => flushSync(), { once: true })
          host.dispatchEvent(new Event('refresh'))
        } else flushSync()
        if (nested === 'edit') {
          edit('b')
          // Re-render before the stale outer event reaches the control.
          flushSync()
        }
        // Even if an earlier listener reapplies A's proposed selection,
        // the in-flight event must not edit the newly displayed record.
        if (replacement === 'a') tags.value = 'b'
      },
      { capture: true, once: true },
    )
    edit('b')
    const first = nested === 'edit' ? 'b' : replacement
    const calls = nested === 'edit' ? [[['b']]] : []
    expect(writes.mock.calls).toEqual(calls)
    expect(records[1].value).toEqual([first])
    tags.add(new Option('C', 'c'))
    await nextTick()
    expect(tags.value).toBe(first)
    const next = first === 'b' ? 'a' : 'b'
    edit(next)
    await nextTick()
    expect(writes.mock.calls).toEqual([...calls, [[next]]])
    expect(records.map((record) => record.value)).toEqual([['a'], [next]])
    expect(tags.value).toBe(next)
  },
)

it('releases temporary multi-select capture after a switch or disposal', () => {
  vi.useFakeTimers()
  const row = signal(0)
  const list = useModel({ defaultValue: ['a'] }, 'value', { key: () => row.value })
  const host = document.createElement('main')
  const stop = mount(
    () => (
      <select multiple bind:values={list.value}>
        <option value="a">A</option>
      </select>
    ),
    host,
  )
  cleanups.push(stop)
  const add = vi.spyOn(host, 'addEventListener')
  const remove = vi.spyOn(host, 'removeEventListener')
  for (let i = 1; i <= 3; i++) {
    row.value = i
    flushSync()
    expect(vi.getTimerCount()).toBe(1)
  }
  vi.runAllTimers()
  expect(remove.mock.calls).toEqual(add.mock.calls)
  row.value++
  flushSync()
  stop()
  expect(vi.getTimerCount()).toBe(0)
  expect(remove.mock.calls).toEqual(add.mock.calls)
})
