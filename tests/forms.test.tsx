import { expect, it, vi } from 'vitest'
import { compile } from '@bingox/compiler'
import { reactive } from '@bingox/store'
import { computed, createDependency, effect, flushSync, mount, nextTick, signal } from 'bingox'
import { formElement } from 'bingox/forms'
import { element as claim, hydrate } from 'bingox/hydrate'
import { element, renderToString } from 'bingox/server'

it('selects in both directions, including replacement options, then stops on disposal', async () => {
  const host = document.createElement('div')
  const check = vi.fn()
  const extra = signal(false)
  function Filters() {
    let tags = ['green', 'blue']
    return (
      <>
        <select
          multiple
          bind:values={tags}
          onChange={() => check(tags)}
          ref={(node) => check(node.value)}
        >
          <option value="red">Red</option>
          <optgroup label="Other">
            <option value="green">Green</option>
            {extra.value && <option value="blue">Blue</option>}
          </optgroup>
        </select>
        <output>{tags.join(',')}</output>
        <button
          onClick={() => {
            tags = []
          }}
        >
          Clear
        </button>
      </>
    )
  }
  const stop = mount(Filters, host)
  const select = host.querySelector('select')!
  const selection = () => Array.from(select.selectedOptions, (o) => o.value)
  expect(check).toHaveBeenCalledWith('green')
  expect(selection()).toEqual(['green'])
  extra.value = true
  await nextTick()
  expect(selection()).toEqual(['green', 'blue'])
  select.options[0].selected = true
  select.options[1].selected = false
  select.dispatchEvent(new Event('change'))
  expect(check).toHaveBeenCalledWith(['red', 'blue'])
  await nextTick()
  expect(host.querySelector('output')!.textContent).toBe('red,blue')
  host.querySelector('button')!.click()
  await nextTick()
  expect(selection()).toEqual([])
  stop()
  select.options[0].selected = true
  select.dispatchEvent(new Event('change'))
  expect(check).toHaveBeenCalledTimes(2)
})

it('waits for compositionend without replacing the live draft or committing twice', async () => {
  const host = document.createElement('div')
  const changed = vi.fn()
  const state = signal('start')
  const field = {
    get text() {
      return state.value
    },
    set text(v: string) {
      changed(v)
      state.value = v
    },
  }
  const stop = mount(() => <input type="text" bind:committed={field.text} />, host)
  const node = host.querySelector('input')!
  expect(node.value).toBe('start')
  node.dispatchEvent(new CompositionEvent('compositionstart'))
  node.value = 'caf'
  node.dispatchEvent(new InputEvent('input', { isComposing: true }))
  expect(state.value).toBe('start')
  state.value = 'external'
  await nextTick()
  expect(node.value).toBe('caf')
  node.value = 'café'
  node.dispatchEvent(new CompositionEvent('compositionend'))
  node.dispatchEvent(new InputEvent('input'))
  expect(changed).toHaveBeenCalledTimes(1)
  expect(state.value).toBe('café')
  node.value = 'other'
  node.dispatchEvent(new InputEvent('input'))
  expect(state.value).toBe('other')
  stop()
  node.value = 'gone'
  node.dispatchEvent(new InputEvent('input'))
  node.dispatchEvent(new CompositionEvent('compositionend'))
  expect(state.value).toBe('other')
})

it('uses server defaults and preserves edits, including deselection and disabled options', async () => {
  const host = document.createElement('div')
  const tags = signal(['a&b', 'locked'])
  const text = signal('a&b')
  const html = renderToString(() => [
    element('select', { 'bind:values': tags, multiple: true }, [
      element('option', { value: 'a&b' }, ['A']),
      element('option', null, ['B']),
      element('optgroup', { disabled: true }, [element('option', { value: 'locked' }, ['Locked'])]),
    ]),
    element('textarea', { 'bind:committed': text }, []),
  ])
  expect(html).toBe(
    '<select multiple><option value="a&amp;b" selected>A</option><option>B</option><optgroup disabled><option value="locked" selected>Locked</option></optgroup></select><textarea>a&amp;b</textarea>',
  )
  function Fields() {
    return [
      claim('select', { multiple: true, 'bind:values': tags }, [
        claim('option', { value: 'a&b' }, ['A']),
        claim('option', null, ['B']),
        claim('optgroup', { disabled: true }, [claim('option', { value: 'locked' }, ['Locked'])]),
      ]),
      claim('textarea', { 'bind:committed': text }, []),
    ]
  }
  host.innerHTML = html
  const old = host.querySelector('select')!
  old.selectedIndex = -1
  const input = host.querySelector('textarea')!
  input.value = 'draft'
  const stop = hydrate(Fields, host)
  expect(host.querySelector('select')).toBe(old)
  expect(tags.value).toEqual(['locked'])
  expect(text.value).toBe('draft')
  expect(old.options[0].defaultSelected).toBe(true)
  old.options[1].selected = true
  old.dispatchEvent(new Event('change'))
  expect(tags.value).toEqual(['B', 'locked'])
  tags.value = ['a&b']
  text.value = 'reset'
  await nextTick()
  expect(old.value).toBe('a&b')
  expect(input.value).toBe('reset')
  stop()
  host.innerHTML = html
  tags.value = ['B']
  const dispose = hydrate(Fields, host)
  expect(host.querySelector('select')!.value).toBe('B')
  expect(host.querySelector('textarea')!.value).toBe('reset')
  dispose()
})

it.each([
  ['explicit', 'same'],
  ['explicit', 'different'],
  ['implicit', 'same'],
  ['implicit', 'different'],
] as const)(
  'keeps %s composition with its owner after switching to %s text',
  async (mode, value) => {
    const host = document.createElement('div')
    const a = { text: 'same' }
    const b = { text: value }
    const row = signal(a)
    const stop = mount(() => <textarea bind:committed={row.value.text} />, host)
    try {
      const node = host.querySelector('textarea')!
      if (mode === 'explicit') node.dispatchEvent(new CompositionEvent('compositionstart'))
      node.value = 'draft'
      node.dispatchEvent(new InputEvent('input', { isComposing: true }))
      row.value = b
      if (mode === 'explicit') await nextTick()
      expect(node.value).toBe('draft')
      if (mode === 'explicit') node.dispatchEvent(new CompositionEvent('compositionend'))
      else node.dispatchEvent(new InputEvent('input'))
      expect(node.value).toBe(value)
      node.value = 'draft'
      node.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition' }))
      expect(node.value).toBe(value)
      expect([a.text, b.text]).toEqual(['same', value])
      node.value = 'new'
      node.dispatchEvent(new InputEvent('input'))
      expect(b.text).toBe('new')
    } finally {
      stop()
    }
  },
)

it('cancels composition on a key change and ignores events after unmount', () => {
  const host = document.createElement('div')
  const fields = { one: 'same', two: 'same' }
  const key = signal<keyof typeof fields>('one')
  const stop = mount(() => <input bind:committed={fields[key.value]} />, host)
  const node = host.querySelector('input')!
  node.dispatchEvent(new CompositionEvent('compositionstart'))
  node.value = 'draft'
  key.value = 'two'
  node.dispatchEvent(new CompositionEvent('compositionend'))
  expect(node.value).toBe('same')
  node.dispatchEvent(new CompositionEvent('compositionstart'))
  node.value = 'abandoned'
  stop()
  node.dispatchEvent(new CompositionEvent('compositionend'))
  expect(fields).toEqual({ one: 'same', two: 'same' })
})

it('checks the control, binding and data type and keeps ordinary bundles independent', () => {
  for (const markup of [
    '<select bind:values={v}/>',
    '<select multiple={false} bind:values={v}/>',
    '<select multiple bind:values={v} value="A"/>',
    '<input type="file" bind:committed={v}/>',
    '<input bind:committed={v} bind:value={v}/>',
    '<div bind:committed={v}/>',
  ])
    expect(() => compile('function App(){let v="";return ' + markup + '}')).toThrow(
      /incompatible form control/,
    )
  expect(() => element('select', { multiple: true, 'bind:values': signal([1]) }, [])).toThrow(
    /array of strings/,
  )
  expect(compile('function App(){let v="";return <input bind:value={v}/>}').code).not.toContain(
    'bingox/forms',
  )
  const source = 'function App(){let v="";return <input bind:committed={v}/>}'
  expect(compile(source, { hot: true }).code).toContain('bingox/forms')
  for (const mode of [{ hydrate: true }, { server: true }])
    expect(compile(source, mode).code).not.toContain('bingox/forms')
})

it.each(['same task', 'after flush'] as const)(
  'protects an older accessor pair after a reactive record change in the %s',
  async (timing) => {
    const original = { name: 'equal' }
    const replacement = { name: 'equal' }
    const record = signal(original)
    const set = vi.fn((value: unknown) => {
      record.value.name = String(value)
    })
    const host = document.createElement('div')
    const stop = mount(
      () =>
        formElement(
          'input',
          {
            'bind:committed': [() => record.value.name, set],
          },
          [],
        ),
      host,
    )
    try {
      const field = host.querySelector('input')!
      field.dispatchEvent(new CompositionEvent('compositionstart'))
      field.value = 'old draft'
      record.value = replacement
      if (timing === 'after flush') await nextTick()
      field.dispatchEvent(new CompositionEvent('compositionend'))
      expect(field.value).toBe('equal')
      field.value = 'old draft'
      field.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition' }))
      expect(set).not.toHaveBeenCalled()
      expect(replacement.name).toBe('equal')
      field.dispatchEvent(new CompositionEvent('compositionstart'))
      field.value = 'new draft'
      field.dispatchEvent(new CompositionEvent('compositionend'))
      expect(replacement.name).toBe('new draft')
      expect(set).toHaveBeenCalledTimes(1)
    } finally {
      stop()
    }
  },
)

it.each([
  ['same task', false],
  ['after flush', false],
  ['same task', true],
  ['after flush', true],
] as const)(
  'checks an accessor conversion against a matching replacement (%s, computed=%s)',
  async (timing, indirect) => {
    const first = signal('old')
    const second = signal('kan')
    const row = signal(first)
    const set = vi.fn((value: unknown) => {
      row.value.value = String(value)
    })
    const host = document.createElement('div')
    const stop = mount(() => {
      const text = computed(() => row.value.value)
      return formElement(
        'input',
        { 'bind:committed': [() => (indirect ? text.value : row.value.value), set] },
        [],
      )
    }, host)
    try {
      const field = host.querySelector('input')!
      const data = '\u6f22'
      for (const swap of [false, true]) {
        field.dispatchEvent(new CompositionEvent('compositionstart'))
        field.value = 'kan'
        if (swap)
          field.addEventListener('compositionend', () => (row.value = second), { once: true })
        field.dispatchEvent(new CompositionEvent('compositionend', { data }))
        expect(first.value).toBe('kan')
        set.mockClear()
        if (timing === 'after flush') await nextTick()
        field.value = data
        field.dispatchEvent(new InputEvent('input', { data }))
        expect(set).toHaveBeenCalledTimes(swap ? 0 : 1)
        expect([field.value, row.value.value]).toEqual(swap ? ['kan', 'kan'] : [data, data])
      }
    } finally {
      stop()
    }
  },
)

it('preserves an implicit preedit when an older accessor has a pending update', () => {
  const host = document.createElement('div')
  const record = signal({ name: 'first' })
  const stop = mount(
    () =>
      formElement(
        'input',
        {
          'bind:committed': [
            () => record.value.name,
            (value) => {
              record.value.name = String(value)
            },
          ],
        },
        [],
      ),
    host,
  )
  try {
    const node = host.querySelector('input')!
    record.value = { name: 'second' }
    node.value = 'draft'
    node.dispatchEvent(new InputEvent('input', { isComposing: true }))
    expect(node.value).toBe('draft')
    node.dispatchEvent(new InputEvent('input'))
    expect(record.value.name).toBe('draft')
  } finally {
    stop()
  }
})

it.each(['before', 'during'] as const)(
  'rejects a converted echo if the owner changes %s compositionend, then accepts the next implicit edit',
  (timing) => {
    const host = document.createElement('div')
    const row = signal({ name: 'first' })
    const stop = mount(() => <input bind:committed={row.value.name} />, host)
    try {
      const node = host.querySelector('input')!
      const change = () => {
        row.value = { name: 'second' }
      }
      node.dispatchEvent(new CompositionEvent('compositionstart'))
      node.value = 'kan'
      if (timing === 'before') change()
      else node.addEventListener('compositionend', change, { once: true })
      node.dispatchEvent(new CompositionEvent('compositionend'))
      node.value = '\u6f22'
      node.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition' }))
      expect([row.value.name, node.value]).toEqual(['second', 'second'])
      node.value = 'fresh'
      node.dispatchEvent(new InputEvent('input', { isComposing: true }))
      expect(node.value).toBe('fresh')
      node.dispatchEvent(new InputEvent('input'))
      expect(row.value.name).toBe('fresh')
    } finally {
      stop()
    }
  },
)

it('recognizes a numeric key and its string spelling as the same property', () => {
  const host = document.createElement('div')
  const fields: Record<string, string> = { 1: 'base' }
  const key = signal<string | number>(1)
  const stop = mount(() => <input bind:committed={fields[key.value]} />, host)
  try {
    const node = host.querySelector('input')!
    node.dispatchEvent(new CompositionEvent('compositionstart'))
    node.value = 'draft'
    key.value = '1'
    node.dispatchEvent(new CompositionEvent('compositionend'))
    expect(fields[1]).toBe('draft')
  } finally {
    stop()
  }
})

it.each(['explicit', 'implicit'])(
  'tracks the current branch of an older accessor before an %s preedit',
  async (mode) => {
    for (const change of ['selected', 'retired']) {
      const retired = signal({ name: 'equal' })
      const editing = { name: 'equal' }
      const selected = signal(editing)
      const tab = signal(retired)
      const replacement = { name: 'equal' }
      const host = document.createElement('div')
      const set = vi.fn((value: unknown) => {
        tab.value.value.name = String(value)
      })
      const rendered = vi.fn()
      const stop = mount(() => {
        effect(() => rendered(tab.value))
        return formElement('input', { 'bind:committed': [() => tab.value.value.name, set] }, [])
      }, host)
      try {
        const field = host.querySelector('input')!
        tab.value = selected
        if (mode === 'explicit') field.dispatchEvent(new CompositionEvent('compositionstart'))
        field.value = 'draft'
        field.dispatchEvent(new InputEvent('input', { isComposing: true }))
        expect(rendered).toHaveBeenCalledTimes(1)
        const changed = change === 'selected' ? selected : retired
        changed.value = replacement
        if (mode === 'implicit') await nextTick()
        expect(field.value).toBe('draft')
        field.dispatchEvent(
          mode === 'explicit' ? new CompositionEvent('compositionend') : new InputEvent('input'),
        )
        await nextTick()
        const expected = change === 'selected' ? 'equal' : 'draft'
        expect([editing.name, replacement.name, field.value]).toEqual([expected, 'equal', expected])
        expect(set).toHaveBeenCalledTimes(change === 'selected' ? 0 : 1)
      } finally {
        stop()
      }
    }
  },
)

it.each(['compiled', 'accessor'])(
  'synchronizes %s text before a canceled composition and rejects an edit switched during input',
  async (kind) => {
    const host = document.createElement('div')
    const row = signal({ name: 'old' })
    const stop = mount(
      () =>
        kind === 'compiled' ? (
          <input bind:committed={row.value.name} />
        ) : (
          formElement(
            'input',
            {
              'bind:committed': [() => row.value.name, (text) => (row.value.name = String(text))],
            },
            [],
          )
        ),
      host,
    )
    try {
      const field = host.querySelector('input')!
      const second = { name: 'other' }
      const third = { name: 'last' }
      host.addEventListener('compositionstart', () => (row.value = second), {
        capture: true,
        once: true,
      })
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      await nextTick()
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      expect([field.value, second.name]).toEqual(['other', 'other'])
      field.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText' }))

      const edit = {
        inputType: 'insertCompositionText',
        isComposing: true,
        data: 'X',
        bubbles: true,
      }
      host.addEventListener('input', () => (row.value = third), { capture: true, once: true })
      field.setSelectionRange(0, 1)
      field.dispatchEvent(new InputEvent('beforeinput', edit))
      field.setRangeText('X')
      field.dispatchEvent(new InputEvent('input', edit))
      await nextTick()
      field.dispatchEvent(new InputEvent('input', { ...edit, isComposing: false }))
      expect([field.value, second.name, third.name]).toEqual(['last', 'other', 'last'])
    } finally {
      stop()
    }
  },
)

it.each(['blur', 'focus-next', 'refocus'])(
  'keeps the edit owner across %s in input capture',
  async (action) => {
    for (const kind of ['compiled', 'accessor']) {
      for (const composition of [true, false]) {
        const host = document.createElement('div')
        const next = document.createElement('button')
        document.body.append(host, next)
        const first = { name: 'old' }
        const second = { name: 'other' }
        const row = signal(first)
        const stop = mount(
          () =>
            kind === 'compiled' ? (
              <input bind:committed={row.value.name} />
            ) : (
              formElement(
                'input',
                {
                  'bind:committed': [
                    () => row.value.name,
                    (text) => (row.value.name = String(text)),
                  ],
                },
                [],
              )
            ),
          host,
        )
        try {
          const field = host.querySelector('input')!
          field.focus()
          host.addEventListener(
            'input',
            () => {
              row.value = second
              if (action === 'focus-next') next.focus()
              else field.blur()
              if (action === 'refocus') field.focus()
            },
            { capture: true, once: true },
          )
          const args = {
            bubbles: true,
            data: 'X',
            isComposing: composition,
            inputType: composition ? 'insertCompositionText' : 'insertText',
          }
          field.dispatchEvent(new InputEvent('beforeinput', args))
          field.setRangeText('X', 0, 1)
          field.dispatchEvent(new InputEvent('input', args))
          if (composition)
            field.dispatchEvent(new InputEvent('input', { ...args, isComposing: false }))
          await nextTick()
          expect([first.name, second.name, field.value]).toEqual(['old', 'other', 'other'])
          field.focus()
          field.value = 'fresh'
          field.dispatchEvent(new InputEvent('input', { bubbles: true }))
          expect(second.name).toBe('fresh')
        } finally {
          stop()
          host.remove()
          next.remove()
        }
      }
    }
  },
)

it.each(['committed', 'accessor', 'delayed'])(
  'retains the %s receiver when an outer capture listener moves focus across a shadow boundary',
  async (kind) => {
    const outer = document.body.appendChild(document.createElement('div'))
    const host = outer.attachShadow({ mode: 'closed' }).appendChild(document.createElement('div'))
    const next = document.body.appendChild(document.createElement('button'))
    const first = { name: 'old' }
    const second = { name: 'other' }
    const row = signal(first)
    const stop = mount(() => {
      if (kind === 'committed') return <input bind:committed={row.value.name} />
      if (kind === 'delayed') return <input bind:value={row.value.name} debounce={30} />
      return formElement(
        'input',
        {
          'bind:committed': [() => row.value.name, (value) => (row.value.name = String(value))],
        },
        [],
      )
    }, host)
    try {
      const field = host.querySelector('input')!
      for (const [composing, prepare] of [
        [false, true],
        [true, true],
        [false, false],
        [true, false],
      ]) {
        row.value = first
        await nextTick()
        field.focus()
        outer.addEventListener(
          'input',
          () => {
            row.value = second
            next.focus()
          },
          { capture: true, once: true },
        )
        const edit = {
          bubbles: true,
          composed: true,
          inputType: composing ? 'insertCompositionText' : 'insertText',
          isComposing: composing,
          data: 'X',
        }
        if (prepare) field.dispatchEvent(new InputEvent('beforeinput', edit))
        field.setRangeText('X', 0, 1)
        field.dispatchEvent(new InputEvent('input', edit))
        if (composing) field.dispatchEvent(new InputEvent('input', { ...edit, isComposing: false }))
        await nextTick()
        expect(document.activeElement).toBe(next)
        expect([first.name, second.name, field.value]).toEqual(['old', 'other', 'other'])
      }
    } finally {
      stop()
      outer.remove()
      next.remove()
    }
  },
)

it.each(['committed', 'accessor', 'delayed'])(
  'captures the owner of a focused implicit %s restart before input listeners can switch rows',
  async (kind) => {
    vi.useFakeTimers()
    try {
      for (const during of [false, true]) {
        for (const name of ['replacement', 'previous draft']) {
          const host = document.body.appendChild(document.createElement('div'))
          const first = { name: 'old' }
          const second = { name }
          const row = signal(first)
          const stop = mount(() => {
            if (kind === 'committed') return <input bind:committed={row.value.name} />
            if (kind === 'delayed') return <input bind:value={row.value.name} debounce={30} />
            return formElement(
              'input',
              {
                'bind:committed': [
                  () => row.value.name,
                  (value) => (row.value.name = String(value)),
                ],
              },
              [],
            )
          }, host)
          try {
            const field = host.querySelector('input')!
            field.focus()
            field.dispatchEvent(new CompositionEvent('compositionstart'))
            field.value = 'previous draft'
            field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
            if (during)
              host.addEventListener('input', () => (row.value = second), {
                capture: true,
                once: true,
              })
            else row.value = second
            field.value = 'new'
            field.dispatchEvent(new InputEvent('input', { isComposing: true }))
            field.dispatchEvent(new InputEvent('input'))
            await nextTick()
            const expected = during ? name : 'new'
            expect(field.value).toBe(expected)
            if (kind === 'delayed') expect(second.name).toBe(name)
            vi.advanceTimersByTime(30)
            expect([first.name, second.name]).toEqual([
              kind === 'delayed' ? 'old' : 'previous draft',
              expected,
            ])
          } finally {
            stop()
            host.remove()
          }
        }
      }
    } finally {
      vi.useRealTimers()
    }
  },
)

it.each(['committed', 'accessor', 'delayed', 'money'])(
  'keeps a partial %s restart with its displayed owner through window and document capture',
  async (kind) => {
    vi.useFakeTimers()
    try {
      for (const target of [window, document]) {
        const host = document.body.appendChild(document.createElement('div'))
        const first = { name: 'abc', cents: 1205 }
        const second = { name: 'untouched', cents: 9900 }
        const row = signal(first)
        const stop = mount(() => {
          if (kind === 'money') return <input bind:money={row.value.cents} debounce={30} />
          if (kind === 'committed') return <input bind:committed={row.value.name} />
          if (kind === 'delayed') return <input bind:value={row.value.name} debounce={30} />
          return formElement(
            'input',
            { 'bind:committed': [() => row.value.name, (v) => (row.value.name = String(v))] },
            [],
          )
        }, host)
        const field = host.querySelector('input')!
        const switchRow = () => {
          row.value = second
          // Native event delivery can flush between listeners.
          if (target === document) flushSync()
        }
        try {
          // Register before focus so even the earliest binding listener may run second.
          target.addEventListener('input', switchRow, { capture: true, once: true })
          field.focus()
          field.dispatchEvent(new CompositionEvent('compositionstart'))
          field.value = kind === 'money' ? '23.45' : 'abcd'
          field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
          vi.advanceTimersByTime(50)
          await nextTick()
          const data = kind === 'money' ? '6' : 'e'
          const edit = { inputType: 'insertCompositionText', data, bubbles: true, composed: true }
          field.setRangeText(data, 4, field.value.length)
          field.dispatchEvent(new InputEvent('input', { ...edit, isComposing: true }))
          await nextTick()
          expect(field.value).toBe(kind === 'money' ? '23.46' : 'abcde')
          field.dispatchEvent(new InputEvent('input', edit))
          vi.advanceTimersByTime(50)
          await nextTick()
          expect(first).toEqual(
            kind === 'money' ? { name: 'abc', cents: 2345 } : { name: 'abcd', cents: 1205 },
          )
          expect(second).toEqual({ name: 'untouched', cents: 9900 })
          expect(field.value).toBe(kind === 'money' ? '99.00' : 'untouched')
        } finally {
          target.removeEventListener('input', switchRow, true)
          stop()
          host.remove()
        }
      }
    } finally {
      vi.useRealTimers()
    }
  },
)

it.each(['committed', 'delayed', 'money'])(
  'keeps a %s restart with its owner through shadow retargeting and nested capture',
  async (kind) => {
    vi.useFakeTimers()
    try {
      for (const mode of ['open', 'closed', 'nested', 'host', 'early root', 'late root'] as const) {
        for (const timing of [
          'before',
          'before same',
          'during',
          'same-digit',
          'flush',
          'flush same',
        ]) {
          const during = !timing.startsWith('before')
          const flush = timing.startsWith('flush')
          const outer = document.body.appendChild(document.createElement('div'))
          const root =
            mode === 'nested'
              ? outer
              : outer.attachShadow({ mode: mode === 'open' ? 'open' : 'closed' })
          const host = root.appendChild(document.createElement('div'))
          const first = { text: 'first', cents: 1205 }
          const second = { text: 'other', cents: 9900 }
          const row = signal(first)
          const stop = mount(() => {
            if (kind === 'committed') return <input bind:committed={row.value.text} />
            if (kind === 'money') return <input bind:money={row.value.cents} debounce={30} />
            return <input bind:value={row.value.text} debounce={30} />
          }, host)
          const field = host.querySelector('input')!
          const change = () => {
            row.value = second
            if (flush) flushSync()
          }
          const select = () => {
            document.dispatchEvent(new CustomEvent('selectrow'))
          }
          const target =
            mode === 'nested'
              ? window
              : mode === 'host'
                ? outer
                : mode.endsWith('root')
                  ? root
                  : document
          const capture = mode === 'nested' ? select : change
          const options = { capture: true, once: true }
          try {
            document.addEventListener('selectrow', change, { once: true })
            // An early listener can dispatch a nested selection before window capture.
            if (during && mode !== 'late root') target.addEventListener('input', capture, options)
            field.focus()
            if (during && mode === 'late root') target.addEventListener('input', capture, options)
            field.dispatchEvent(new CompositionEvent('compositionstart'))
            field.value = '23.45'
            field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
            vi.advanceTimersByTime(50)
            await nextTick()
            if (!during) select()
            const edit = {
              bubbles: true,
              composed: true,
              inputType: 'insertCompositionText',
              data: timing.includes('same') ? '5' : '6',
            }
            field.setRangeText(edit.data, 4, 5)
            field.dispatchEvent(new InputEvent('input', { ...edit, isComposing: true }))
            await nextTick()
            expect(field.value).toBe('23.4' + edit.data)
            if (flush || timing === 'before same') {
              edit.data = '7'
              field.value = '23.47'
            }
            field.dispatchEvent(new InputEvent('input', edit))
            vi.advanceTimersByTime(50)
            await nextTick()
            const money = kind === 'money'
            expect(money ? first.cents : first.text).toBe(money ? 2345 : '23.45')
            const expected = '23.4' + edit.data
            expect(money ? second.cents : second.text).toBe(
              during ? (money ? 9900 : 'other') : money ? Number('234' + edit.data) : expected,
            )
            expect(field.value).toBe(during ? (money ? '99.00' : 'other') : expected)
          } finally {
            document.removeEventListener('selectrow', change)
            target.removeEventListener('input', capture, true)
            stop()
            outer.remove()
          }
        }
      }
    } finally {
      vi.useRealTimers()
    }
  },
)

it.each(['capture', 'flush', 'explicit', 'conversion', 'unchanged'])(
  'keeps a forwarding proxy bound to its original row during %s',
  async (mode) => {
    for (const [text, deep] of [
      ['first', false],
      ['other', false],
      ['other', true],
    ] as const) {
      const host = document.body.appendChild(document.createElement('div'))
      const first = deep ? reactive({ text: 'first' }) : { text: 'first' }
      const second = deep ? reactive({ text }) : { text }
      const row = signal(first)
      // The proxy exposes first's own data descriptor even when writes target second.
      const view = new Proxy(first, {
        get: (_, key) => Reflect.get(row.value, key),
        set: (_, key, value) => Reflect.set(row.value, key, value),
      })
      const stop = mount(() => <input bind:committed={view.text} />, host)
      try {
        const field = host.querySelector('input')!
        const edit = { bubbles: true, inputType: 'insertCompositionText' }
        field.focus()
        if (mode === 'capture' || mode === 'flush') {
          host.addEventListener(
            'input',
            () => {
              row.value = second
              if (mode === 'flush') flushSync()
            },
            { capture: true, once: true },
          )
        } else field.dispatchEvent(new CompositionEvent('compositionstart'))
        field.value = 'draft'
        field.dispatchEvent(new InputEvent('input', { ...edit, isComposing: true }))
        if (mode === 'explicit') row.value = second
        await nextTick()
        expect(field.value).toBe('draft')
        if (mode === 'conversion' || mode === 'unchanged' || mode === 'explicit')
          field.dispatchEvent(new CompositionEvent('compositionend', { data: 'draft' }))
        if (mode === 'conversion') row.value = second
        field.value = 'done'
        field.dispatchEvent(new InputEvent('input', edit))
        await nextTick()
        expect([first.text, second.text, field.value]).toEqual([
          mode === 'unchanged' ? 'done' : mode === 'conversion' ? 'draft' : 'first',
          text,
          mode === 'unchanged' ? 'done' : text,
        ])
      } finally {
        stop()
        host.remove()
      }
    }
  },
)

it.each([false, true])(
  'commits an implicit edit after refreshing the same computed row (beforeinput: %s)',
  async (prepared) => {
    for (const replaced of [false, true]) {
      const host = document.body.appendChild(document.createElement('div'))
      const first = { text: 'first' }
      const next = replaced ? { text: 'first' } : first
      const rows = signal([first])
      const row = computed(() => rows.value[0])
      const stop = mount(() => <input bind:committed={row.value.text} />, host)
      try {
        const field = host.querySelector('input')!
        field.focus()
        host.addEventListener(
          'input',
          () => {
            rows.value = [next]
          },
          { capture: true, once: true },
        )
        const edit = { bubbles: true, inputType: 'insertCompositionText', isComposing: true }
        if (prepared) field.dispatchEvent(new InputEvent('beforeinput', edit))
        field.value = 'draft'
        field.dispatchEvent(new InputEvent('input', edit))
        await nextTick()
        expect(field.value).toBe('draft')
        field.dispatchEvent(new InputEvent('input', { ...edit, isComposing: false }))
        await nextTick()
        const expected = replaced ? 'first' : 'draft'
        expect([first.text, next.text, field.value]).toEqual([expected, expected, expected])
      } finally {
        stop()
        host.remove()
      }
    }
  },
)

it.each(['committed', 'signal', 'delayed', 'money', 'record money'])(
  'submits the latest %s model after successive renders following composition',
  async (kind) => {
    vi.useFakeTimers()
    const form = document.body.appendChild(document.createElement('form'))
    const row = signal({ text: 'first', cents: 1205 })
    const text = signal('first')
    const price = signal(1205)
    const money = kind.includes('money')
    const stop = mount(() => {
      if (kind === 'committed') return <input name="field" bind:committed={row.value.text} />
      if (kind === 'delayed') return <input name="field" bind:value={text.value} debounce={30} />
      if (kind === 'money') return <input name="field" bind:money={price.value} debounce={30} />
      if (kind === 'record money')
        return <input name="field" bind:money={row.value.cents} debounce={30} />
      return <input name="field" bind:committed={text.value} />
    }, form)
    try {
      const field = form.querySelector('input')!
      const submitted: FormDataEntryValue[] = []
      form.onsubmit = (event) => {
        event.preventDefault()
        submitted.push(new FormData(form).get('field')!)
      }
      field.focus()
      field.dispatchEvent(new CompositionEvent('compositionstart'))
      field.value = '23.45'
      field.dispatchEvent(new InputEvent('input', { isComposing: true }))
      field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
      vi.advanceTimersByTime(50)
      for (const [name, cents] of [
        ['middle', 9900],
        ['third', 3567],
      ] as const) {
        row.value = { text: name, cents }
        text.value = name
        price.value = cents
        await nextTick()
        flushSync()
        form.requestSubmit()
      }
      expect(submitted).toEqual(money ? ['99.00', '35.67'] : ['middle', 'third'])
    } finally {
      stop()
      form.remove()
      vi.useRealTimers()
    }
  },
)

it.each(['committed', 'accessor', 'forwarded', 'delayed', 'money'])(
  'distinguishes a prior %s selection from a switch during capture, even through a computed row',
  async (kind) => {
    vi.useFakeTimers()
    try {
      for (const mode of [
        'changed',
        'matching',
        'intervening',
        'capture',
        'computed capture',
        'early capture',
      ]) {
        const host = document.body.appendChild(document.createElement('div'))
        const first = { text: 'first', cents: 1205 }
        const middle = { text: 'middle', cents: 9900 }
        const third = { text: 'third', cents: 3567 }
        const selection = signal(first)
        const during = mode.endsWith('capture')
        const money = kind === 'money'
        const switchRow = () => (selection.value = third)
        if (mode === 'early capture')
          window.addEventListener('input', switchRow, { capture: true, once: true })
        const stop = mount(() => {
          const row = during && mode !== 'capture' ? computed(() => selection.value) : selection
          const via = {
            get text() {
              return row.value.text
            },
            set text(next: string) {
              row.value.text = next
            },
          }
          if (money) return <input bind:money={row.value.cents} debounce={30} />
          if (kind === 'committed') return <input bind:committed={row.value.text} />
          if (kind === 'forwarded') return <input bind:committed={via.text} />
          if (kind === 'delayed') return <input bind:value={row.value.text} debounce={30} />
          return formElement(
            'input',
            {
              'bind:committed': [() => row.value.text, (value) => (row.value.text = String(value))],
            },
            [],
          )
        }, host)
        try {
          const field = host.querySelector('input')!
          field.focus()
          field.dispatchEvent(new CompositionEvent('compositionstart'))
          field.value = '23.45'
          field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
          vi.advanceTimersByTime(50)
          if (mode === 'intervening') {
            selection.value = middle
            await nextTick()
          }
          selection.value = during ? middle : third
          if (during && mode !== 'early capture')
            window.addEventListener('input', switchRow, { capture: true, once: true })
          const edit = { inputType: 'insertCompositionText', bubbles: true }
          field.value = mode === 'matching' ? '23.45' : '23.46'
          field.dispatchEvent(new InputEvent('input', { ...edit, isComposing: true }))
          field.value = '23.47'
          field.dispatchEvent(new InputEvent('input', edit))
          vi.advanceTimersByTime(50)
          await nextTick()
          expect(middle).toEqual({ text: 'middle', cents: 9900 })
          expect(money ? first.cents : first.text).toBe(money ? 2345 : '23.45')
          expect(money ? third.cents : third.text).toBe(
            money ? (during ? 3567 : 2347) : during ? 'third' : '23.47',
          )
          expect(field.value).toBe(during ? (money ? '35.67' : 'third') : '23.47')
        } finally {
          window.removeEventListener('input', switchRow, true)
          stop()
          host.remove()
        }
      }
    } finally {
      vi.useRealTimers()
    }
  },
)

it('releases nested computed inputs when a focused editor changes branches or unmounts', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const sources = [createDependency(), createDependency()]
  const records = [{ name: 'first' }, { name: 'second' }]
  const index = signal(0)
  const reads = vi.fn()
  const stop = mount(() => {
    const branch = computed(() => {
      const active = index.value
      sources[active].track()
      reads()
      return records[active]
    })
    const row = computed(() => branch.value)
    return <input bind:committed={row.value.name} />
  }, host)
  try {
    const field = host.querySelector('input')!
    field.focus()
    field.dispatchEvent(new CompositionEvent('compositionstart'))
    field.value = 'edited'
    field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
    index.value = 1
    expect(reads).toHaveBeenCalledTimes(1)
    await nextTick()
    expect(field.value).toBe('second')
    expect(sources[0].empty).toBe(true)
    expect(sources[1].empty).toBe(false)
    sources[0].notify()
    await nextTick()
    expect(reads).toHaveBeenCalledTimes(2)
  } finally {
    stop()
    host.remove()
  }
  expect(sources.every((source) => source.empty)).toBe(true)
})

it('checks the displayed owner even if an edit without beforeinput leaves the same text', () => {
  const host = document.body.appendChild(document.createElement('div'))
  const first = { name: 'old' }
  const row = signal(first)
  const stop = mount(() => <input bind:committed={row.value.name} />, host)
  try {
    const field = host.querySelector('input')!
    field.focus()
    window.addEventListener(
      'input',
      () => {
        row.value = { name: 'other' }
        field.blur()
      },
      { capture: true, once: true },
    )
    field.setRangeText('o', 0, 1)
    field.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'o' }),
    )
    expect([first.name, row.value.name, field.value]).toEqual(['old', 'other', 'other'])
  } finally {
    stop()
    host.remove()
  }
})

it.each(['focus-first', 'cancel-first'])(
  'flushes the prior draft on blur before a %s cancellation and rebind or disposal',
  async (order) => {
    vi.useFakeTimers()
    try {
      for (const dispose of [false, true]) {
        const host = document.body.appendChild(document.createElement('div'))
        const first = { name: 'old' }
        const row = signal(first)
        const second = { name: 'other' }
        const stop = mount(() => <input bind:value={row.value.name} debounce={250} />, host)
        try {
          const field = host.querySelector('input')!
          field.focus()
          field.value = 'oldx'
          field.dispatchEvent(new InputEvent('input', { bubbles: true }))
          expect(first.name).toBe('old')
          let atBlur
          field.addEventListener('blur', () => (atBlur = first.name))
          host.addEventListener('beforeinput', (event) => {
            if (order === 'cancel-first') event.preventDefault()
            field.blur()
            if (order === 'focus-first') event.preventDefault()
            if (dispose) stop()
            else row.value = second
          })
          const edit = new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            inputType: dispose ? 'deleteContentBackward' : 'insertText',
          })
          expect(field.dispatchEvent(edit)).toBe(false)
          await nextTick()
          vi.advanceTimersByTime(300)
          expect([atBlur, first.name, second.name]).toEqual(['oldx', 'oldx', 'other'])
          if (!dispose) expect(field.value).toBe('other')
        } finally {
          stop()
          host.remove()
        }
      }
    } finally {
      vi.useRealTimers()
    }
  },
)

it.each(['deleteContentBackward', 'deleteContentForward'])(
  'flushes the current %s edit on capture blur even with a pending draft',
  (inputType) => {
    const host = document.body.appendChild(document.createElement('div'))
    const row = signal({ name: 'old' })
    const stop = mount(() => <input bind:value={row.value.name} debounce={200} />, host)
    try {
      const field = host.querySelector('input')!
      field.focus()
      field.value = 'older'
      field.dispatchEvent(new InputEvent('input'))
      expect(row.value.name).toBe('old')
      host.addEventListener('input', () => field.blur(), { capture: true, once: true })
      const edit = { bubbles: true, inputType }
      field.dispatchEvent(new InputEvent('beforeinput', edit))
      field.setRangeText('', 0, 1)
      field.dispatchEvent(new InputEvent('input', edit))
      expect([row.value.name, field.value]).toEqual(['lder', 'lder'])
    } finally {
      stop()
      host.remove()
    }
  },
)

it('expires a stopped edit and releases its deferred blur without another input', () => {
  vi.useFakeTimers()
  const host = document.body.appendChild(document.createElement('div'))
  const row = signal({ name: 'old' })
  const stop = mount(() => <input bind:value={row.value.name} debounce={200} />, host)
  try {
    const field = host.querySelector('input')!
    field.focus()
    field.value = 'word'
    field.dispatchEvent(new InputEvent('input'))
    host.addEventListener(
      'input',
      (event) => {
        field.blur()
        event.stopPropagation()
      },
      { capture: true, once: true },
    )
    const edit = { bubbles: true, inputType: 'deleteContentForward' }
    field.dispatchEvent(new InputEvent('beforeinput', edit))
    field.setRangeText('', 0, 1)
    field.dispatchEvent(new InputEvent('input', edit))
    vi.advanceTimersByTime(1)
    expect([row.value.name, field.value]).toEqual(['old', 'old'])
    field.focus()
    field.value = 'next'
    field.dispatchEvent(new InputEvent('input'))
    field.blur()
    expect(row.value.name).toBe('next')
  } finally {
    stop()
    host.remove()
    vi.useRealTimers()
  }
})

it('discards a late-canceled beforeinput before an edit without beforeinput and clears its deadline on disposal', async () => {
  vi.useFakeTimers()
  const host = document.body.appendChild(document.createElement('div'))
  const row = signal({ name: 'old' })
  const stop = mount(() => <input bind:committed={row.value.name} />, host)
  try {
    const field = host.querySelector('input')!
    field.focus()
    const event = () =>
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'deleteContentForward',
      })
    host.addEventListener('beforeinput', (edit) => edit.preventDefault(), { once: true })
    expect(field.dispatchEvent(event())).toBe(false)
    row.value = { name: 'other' }
    await nextTick()
    field.value = 'fresh'
    field.dispatchEvent(new InputEvent('input', { bubbles: true }))
    expect(row.value.name).toBe('fresh')
    // Drain selection notifications from the previous edit.
    vi.runOnlyPendingTimers()
    field.dispatchEvent(event())
  } finally {
    stop()
    host.remove()
    const remaining = vi.getTimerCount()
    vi.useRealTimers()
    expect(remaining).toBe(0)
  }
})

it('releases both roots when focus follows an input across a shadow boundary without blur', () => {
  const host = document.createElement('div')
  const shadow = host.attachShadow({ mode: 'open' })
  const text = signal('old')
  const stop = mount(() => <input bind:committed={text.value} />, host)
  const field = host.querySelector('input')!
  const old = vi.spyOn(host, 'removeEventListener')
  const current = vi.spyOn(shadow, 'removeEventListener')
  try {
    field.dispatchEvent(new FocusEvent('focus'))
    shadow.append(field)
    field.dispatchEvent(new FocusEvent('focus'))
    stop()
    for (const event of ['input', 'beforeinput']) {
      expect(old).toHaveBeenCalledWith(event, expect.any(Function), true)
      expect(current).toHaveBeenCalledWith(event, expect.any(Function), true)
    }
  } finally {
    old.mockRestore()
    current.mockRestore()
    stop()
  }
})
