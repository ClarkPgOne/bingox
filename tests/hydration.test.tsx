import { expect, it, vi } from 'vitest'
import { effect, flushSync, mount, nextTick, onCleanup, For, signal, type Child } from 'bingox'
import {
  hydrate,
  hydrateStream,
  element as hydrateElement,
  type HydrationMismatch,
} from 'bingox/hydrate'
import { element, listBlock, renderToString } from 'bingox/server'
import { compile } from '@bingox/compiler'
import bingo from '@bingox/vite-plugin'

function hostWith(html: string) {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

it('claims existing elements and merged text, then updates signals, props and handlers', async () => {
  const host = hostWith(
    '<section class="timer"><button disabled>+1</button><output>Price $18!</output></section>',
  )
  const before = [...host.querySelectorAll('*')]
  const text = before[2].firstChild
  const ref = vi.fn()
  const called = vi.fn()
  const mismatch = vi.fn()
  const stop = vi.fn()
  function Quantity() {
    'use bingox'
    let count = 1
    const total = count * 18
    onCleanup(stop)
    return (
      <section class="timer">
        <button
          ref={ref}
          disabled={count >= 2}
          onClick={() => {
            called()
            count++
          }}
        >
          +1
        </button>
        <output>Price ${total}!</output>
      </section>
    )
  }
  const dispose = hydrate(Quantity, host, { onMismatch: mismatch })
  expect(mismatch).not.toHaveBeenCalled()
  before.forEach((node, i) => expect(host.querySelectorAll('*')[i]).toBe(node))
  expect(before[2].firstChild).toBe(text)
  expect(ref).toHaveBeenCalledExactlyOnceWith(before[1])
  const button = before[1] as HTMLButtonElement
  expect(button.disabled).toBe(false)
  button.click()
  await nextTick()
  expect(button.disabled).toBe(true)
  expect(before[2].textContent).toBe('Price $36!')
  dispose()
  dispose()
  expect(stop).toHaveBeenCalledOnce()
  expect(host.innerHTML).toBe('')
  button.disabled = false
  button.click()
  expect(called).toHaveBeenCalledOnce()
})

it.each([null, {}, { color: 'red' }])(
  'drops obsolete server styles on the first claim with %j and preserves later imperative edits',
  async (initial) => {
    const host = hostWith(
      renderToString(() =>
        element('button', { style: () => ({ display: 'none', '--tone': 'dark' }) }, ['Buy']),
      ),
    )
    const button = host.querySelector('button')!
    const style = signal<{ color?: string } | null>(initial)
    const dispose = hydrate(
      () => hydrateElement('button', { style: () => style.value }, ['Buy']),
      host,
    )
    try {
      expect(host.firstChild).toBe(button)
      expect(button.style.display).toBe('')
      expect(button.style.getPropertyValue('--tone')).toBe('')
      expect(button.style.color).toBe(initial?.color ?? '')
      button.style.display = 'grid'
      style.value = { color: 'blue' }
      await nextTick()
      expect(button.style.display).toBe('grid')
      expect(button.style.color).toBe('blue')
    } finally {
      dispose()
    }
  },
)

it('keeps pre-activation input, selection, textarea and checked state including typed member bindings', async () => {
  const host = hostWith(
    '<input value="One"><input type="checkbox"><textarea>Note</textarea><input type="number" value="1"><span>One 1 Note</span>',
  )
  document.body.append(host)
  const [name, checked, qty] = host.querySelectorAll('input')
  const note = host.querySelector('textarea')!
  name.value = 'Ada'
  checked.checked = true
  qty.value = '7'
  note.value = 'Hello'
  name.focus()
  name.setSelectionRange(1, 2, 'backward')
  function Fields() {
    'use bingox'
    let label = 'One'
    let description = 'Note'
    const form = { enabled: false, n: 1 }
    return (
      <>
        <input bind:value={label} />
        <input type="checkbox" bind:checked={form.enabled} />
        <textarea bind:value={description} />
        <input type="number" bind:value={form.n} />
        <span>
          {label} {form.n + 1} {description} {form.enabled ? 'yes' : 'no'}
        </span>
      </>
    )
  }
  const dispose = hydrate(Fields, host)
  try {
    expect(document.activeElement).toBe(name)
    expect([name.selectionStart, name.selectionEnd, name.selectionDirection]).toEqual([
      1,
      2,
      'backward',
    ])
    expect(note.firstChild?.textContent).toBe('Note')
    expect(host.querySelector('span')!.textContent).toBe('Ada 8 Hello yes')
    qty.value = '8'
    qty.dispatchEvent(new Event('input'))
    checked.click()
    await nextTick()
    expect(host.querySelector('span')!.textContent).toBe('Ada 9 Hello no')
  } finally {
    dispose()
    host.remove()
  }
})

it('keeps pristine server fields under client control and avoids crossing input identities', () => {
  const host = hostWith('<input value="old"><input name="old" value="old">')
  const [first, second] = host.querySelectorAll('input')
  second.value = 'sensitive draft'
  function Fields() {
    let label = 'new'
    let next = 'next'
    return (
      <>
        <input bind:value={label} />
        <input name="new" bind:value={next} />
      </>
    )
  }
  const dispose = hydrate(Fields, host)
  expect(host.querySelector('input')).toBe(first)
  expect(first.value).toBe('new')
  expect(host.querySelectorAll('input')[1].value).toBe('next')
  expect(host.contains(second)).toBe(false)
  dispose()
})

it('repairs missing, stale and extra content locally without replaying setup', () => {
  const host = hostWith('<main stale="x"><i>Wrong</i><strong>old</strong><em>drop</em></main>')
  const saved = host.querySelector('strong')
  const ran = vi.fn()
  const differences: HydrationMismatch[] = []
  function View() {
    ran()
    return (
      <main>
        <b>Added</b>
        <strong>new</strong>
      </main>
    )
  }
  const dispose = hydrate(View, host, { onMismatch: (e) => differences.push(e) })
  expect(ran).toHaveBeenCalledOnce()
  expect(host.querySelector('strong')).toBe(saved)
  expect(host.innerHTML).toBe('<main><b>Added</b><strong>new</strong></main>')
  expect(new Set(differences.map((d) => d.kind))).toEqual(new Set(['element', 'extra', 'text']))
  dispose()
})

it('handles a missing root and cleanly tears down a partly bound failed view', async () => {
  const host = hostWith('')
  const callback = vi.fn()
  const stop = vi.fn()
  const fail = () => {
    throw Error('failed binding')
  }
  function Failing() {
    onCleanup(stop)
    return (
      <>
        <button onClick={callback}>Go</button>
        <i>{fail()}</i>
      </>
    )
  }
  expect(() => hydrate(Failing, host)).toThrow('failed binding')
  expect(stop).toHaveBeenCalledOnce()
  host.querySelector('button')!.click()
  expect(callback).not.toHaveBeenCalled()
  const dispose = hydrate(() => <div>ready</div>, host)
  expect(host.innerHTML).toBe('<div>ready</div>')
  const unmount = mount(() => <i>replaced</i>, host)
  dispose()
  expect(host.innerHTML).toBe('<i>replaced</i>')
  unmount()
  expect(host.hasChildNodes()).toBe(false)
  expect(() => hydrate(() => null, '#absent')).toThrow(/target not found/)
})

it('switches text, empty and nested branches without moving unrelated siblings', async () => {
  const host = hostWith('<div>start<i>one</i><b>end</b></div>')
  const prior = host.querySelector('i')
  const last = host.querySelector('b')
  const mode = signal(1)
  const count = signal('one')
  const removed = vi.fn()
  function Branch() {
    onCleanup(removed)
    return <i>{count.value}</i>
  }
  const dispose = hydrate(
    () => (
      <div>
        start{mode.value === 1 ? <Branch /> : mode.value === 0 ? null : 'middle'}
        <b>end</b>
      </div>
    ),
    host,
  )
  expect(host.querySelector('i')).toBe(prior)
  count.value = 'two'
  await nextTick()
  expect(prior!.textContent).toBe('two')
  mode.value = 0
  await nextTick()
  expect(removed).toHaveBeenCalledOnce()
  expect(host.textContent).toBe('startend')
  mode.value = 2
  await nextTick()
  expect(host.textContent).toBe('startmiddleend')
  mode.value = 1
  await nextTick()
  expect(host.textContent).toBe('starttwoend')
  expect(host.querySelector('b')).toBe(last)
  dispose()
  expect(removed).toHaveBeenCalledTimes(2)
})

it('hydrates keyed rows and retains control identity through swaps, additions and replacement', async () => {
  const host = hostWith(
    '<main><div><input value="A"><small>0</small></div><div><input value="B"><small>1</small></div><b>AB</b></main>',
  )
  const items = signal([
    { id: 1, name: 'A' },
    { id: 2, name: 'B' },
  ])
  const [first, second] = host.querySelectorAll('input')
  second.value = 'C'
  const record = vi.fn()
  function Table() {
    'use bingox'
    const data = { rows: items.value }
    return (
      <main>
        {data.rows.map((row, i) => (
          <div key={row.id}>
            <input bind:value={row.name} onChange={() => record(row.name, i)} />
            <small>{i}</small>
          </div>
        ))}
        <b>{data.rows.map((row) => row.name).join('')}</b>
        <button
          onClick={() => {
            data.rows.reverse()
            data.rows.push({ id: 3, name: 'E' })
          }}
        >
          Swap
        </button>
        <button
          onClick={() => {
            data.rows = [{ id: 2, name: 'Z' }]
          }}
        >
          Replace
        </button>
      </main>
    )
  }
  const dispose = hydrate(Table, host)
  expect(host.querySelector('b')!.textContent).toBe('AC')
  expect(host.querySelectorAll('input')[1]).toBe(second)
  host.querySelector('button')!.click()
  await nextTick()
  expect(host.querySelector('input')).toBe(second)
  expect(host.querySelector('small')!.textContent).toBe('0')
  expect(host.querySelector('b')!.textContent).toBe('CAE')
  second.dispatchEvent(new Event('change'))
  expect(record).toHaveBeenCalledWith('C', 0)
  host.querySelectorAll('button')[1].click()
  await nextTick()
  expect(host.querySelectorAll('input')).toHaveLength(1)
  expect(second.value).toBe('Z')
  first.dispatchEvent(new Event('change'))
  dispose()
  second.dispatchEvent(new Event('change'))
  expect(record).toHaveBeenCalledOnce()
})

it('checks duplicate keys and handles projected rows, empty lists and insertion', async () => {
  const host = hostWith('<ul><li>0a</li><li>1b</li></ul>')
  const rows = signal(['a', 'b'])
  function List() {
    return (
      <ul>
        <For each={rows.value} by={(row) => row}>
          {(row, index) => <li>{index() + row()}</li>}
        </For>
      </ul>
    )
  }
  const b = host.querySelectorAll('li')[1]
  const dispose = hydrate(List, host)
  expect(host.querySelectorAll('li')[1]).toBe(b)
  rows.value = ['b', 'b']
  await expect(nextTick()).rejects.toThrow(/duplicate key/)
  rows.value = ['b', 'a']
  await nextTick()
  expect(host.querySelector('li')).toBe(b)
  expect(host.textContent).toBe('0b1a')
  rows.value = []
  await nextTick()
  expect(host.textContent).toBe('')
  rows.value = ['c']
  await nextTick()
  expect(host.textContent).toBe('0c')
  dispose()
})

it.each(['event', 'factory', 'native', 'wrapped', 'fragment', 'late parent'])(
  'keeps a DOM child inserted after finish in its first stream region (%s)',
  async (mode) => {
    const host = hostWith(
      '<div data-bingox-boundary="a"><section><button>Add</button></section></div><!--bx:ready-->' +
        '<div data-bingox-boundary="b"></div><!--bx:ready-->',
    )
    const child = signal<Child>(null)
    const visible = signal(false)
    const model = signal('account B')
    let waiting = true
    const stream = hydrateStream(host, {
      a: () => (
        <section>
          <button
            onClick={() => {
              if (mode === 'factory') child.value = () => <textarea name="note" />
              else if (mode === 'event' || mode === 'late parent')
                child.value = <textarea name="note" />
              else {
                const field = document.createElement('textarea')
                field.name = 'note'
                if (mode === 'native') child.value = field
                else {
                  const container =
                    mode === 'fragment'
                      ? document.createDocumentFragment()
                      : document.createElement('form')
                  container.append(field)
                  child.value = container
                }
              }
            }}
          >
            Add
          </button>
          {mode === 'late parent' ? visible.value && <div>{child.value}</div> : child.value}
        </section>
      ),
      b() {
        if (waiting) throw Error('Waiting for B')
        return <textarea name="note" bind:value={model.value} />
      },
    })
    try {
      expect(stream.finish()).toEqual(['b'])
      visible.value = true
      flushSync()
      host.querySelector('button')!.click()
      flushSync()
      const field = host.firstElementChild!.querySelector('textarea')!
      field.value = 'private A'
      field.dispatchEvent(new Event('input', { bubbles: true }))
      // Exercise both delivered mutations and a move immediately followed by retry.
      if (mode === 'wrapped' || mode === 'native') await nextTick()
      const destination = host.lastElementChild!
      destination.append(field)
      waiting = false
      expect(stream.retry('b')).toBe(true)
      const fresh = destination.querySelector('textarea')!
      expect(fresh).not.toBe(field)
      expect(model.value).toBe('account B')
      expect(fresh.value).toBe('account B')
      fresh.value = 'edited B'
      fresh.dispatchEvent(new Event('input', { bubbles: true }))
      expect(model.value).toBe('edited B')
      expect(stream.finish()).toEqual([])
    } finally {
      stream.dispose()
    }
  },
)

it('keeps projected textarea rows in their original stream region after finish', async () => {
  const host = hostWith(
    '<div data-bingox-boundary="a"></div><!--bx:ready-->' +
      '<div data-bingox-boundary="b"></div><!--bx:ready-->',
  )
  const visible = signal(false)
  const rows = signal([{ id: 1, note: 'first' }])
  const model = signal('account B')
  let waiting = true
  const stream = hydrateStream(host, {
    a: () => (
      <>
        {visible.value && (
          <section>
            <For each={rows.value} by={(row) => row.id}>
              {(row) => <textarea name="note">{row().note}</textarea>}
            </For>
          </section>
        )}
      </>
    ),
    b() {
      if (waiting) throw Error('Waiting for B')
      return <textarea name="note" bind:value={model.value} />
    },
  })
  try {
    expect(stream.finish()).toEqual(['b'])
    visible.value = true
    await nextTick()
    // Static attributes and a single text expression select the projected list path.
    const original = host.querySelector('textarea')!
    expect(original.value).toBe('first')
    rows.value = [
      { id: 2, note: 'second' },
      { id: 1, note: 'updated' },
    ]
    await nextTick()
    const [field, retained] = host.querySelectorAll('textarea')
    expect(retained).toBe(original)
    expect(retained.value).toBe('updated')
    expect(field.value).toBe('second')
    field.value = 'private A'
    field.dispatchEvent(new Event('input', { bubbles: true }))
    const destination = host.lastElementChild!
    destination.append(field)
    waiting = false
    expect(stream.retry('b')).toBe(true)
    const current = destination.querySelector('textarea')!
    expect(current).not.toBe(field)
    expect(model.value).toBe('account B')
    expect(current.value).toBe('account B')
    current.value = 'edited B'
    current.dispatchEvent(new Event('input', { bubbles: true }))
    expect(model.value).toBe('edited B')
    expect(stream.finish()).toEqual([])
  } finally {
    stream.dispose()
  }
})

it('uses normal DOM creation for a non-hydrated mount in the same module', async () => {
  const host = hostWith('<b>obsolete</b>')
  const dispose = mount(() => <main>Hello</main>, host)
  expect(host.innerHTML).toBe('<main>Hello</main>')
  dispose()
})

it('selects hydration helpers only for the configured client modules', () => {
  const source = 'export function Page(){ return <div><i>Hi</i></div> }'
  expect(compile(source, { hydrate: true }).code).not.toContain('template as')
  expect(compile(source, { hydrate: true, server: true }).code).toContain('bingox/server')
  const run = bingo({ server: true, hydrate: (file) => file.endsWith('/Page.tsx') }).transform as (
    s: string,
    id: string,
    options?: { ssr: boolean },
  ) => { code: string }
  expect(run(source, '/Page.tsx').code).toContain('bingox/hydrate')
  expect(run(source, '/Another.tsx').code).not.toContain('hydrate')
  expect(run(source, '/Page.tsx', { ssr: true }).code).toContain('bingox/server')
  expect(run(source, '/Page.tsx?compiled').code).not.toContain('hydrate')
})

it('releases all row scopes even when a child cleanup fails', async () => {
  const host = hostWith('<ul><li>1</li><li>2</li></ul>')
  const rows = signal([1, 2])
  const stopped = vi.fn()
  function Item(p: { n: number }) {
    onCleanup(() => {
      stopped(p.n)
      if (p.n === 1) throw Error('broken cleanup')
    })
    return <li>{p.n}</li>
  }
  const dispose = hydrate(
    () => (
      <ul>
        <For each={rows.value} by={(n) => n}>
          {(n) => <Item n={n()} />}
        </For>
      </ul>
    ),
    host,
  )
  rows.value = [3]
  await expect(nextTick()).rejects.toThrow(/cleanup/)
  expect(stopped.mock.calls.flat()).toEqual([1, 2])
  expect(host.textContent).toBe('3')
  dispose()
  expect(stopped).toHaveBeenCalledTimes(3)
})

it('does not carry a draft from a named or password field into an anonymous text control', () => {
  const host = hostWith('<input name="secret" type="password">')
  host.querySelector('input')!.value = 'secret'
  function View() {
    let value = ''
    return <input bind:value={value} />
  }
  const dispose = hydrate(View, host)
  expect(host.querySelector('input')!.value).toBe('')
  dispose()
})

it.each(['name', 'id', 'type'])('isolates drafts when a dynamic %s differs', (key) => {
  const host = hostWith('<input ' + key + '="password">')
  const old = host.querySelector('input')!
  old.value = 'sensitive'
  function View() {
    let value = 'clean'
    return (
      <input
        name={key === 'name' ? 'new' : ''}
        id={key === 'id' ? 'new' : ''}
        type={key === 'type' ? 'text' : undefined}
        bind:value={value}
      />
    )
  }
  const dispose = hydrate(View, host)
  expect(host.contains(old)).toBe(false)
  expect(host.querySelector('input')!.value).toBe('clean')
  dispose()
})

it('reads a dynamic field name once per change, including during mismatch recovery', async () => {
  const host = hostWith('<input name="other"><input name="target">')
  const target = host.querySelectorAll('input')[1]
  target.value = 'draft'
  const name = signal('target')
  const read = vi.fn(() => name.value)
  function View() {
    let value = ''
    return (
      <>
        <input name={read()} bind:value={value} />
        <b>{value}</b>
      </>
    )
  }
  const dispose = hydrate(View, host)
  expect(host.querySelector('input')).toBe(target)
  expect(host.textContent).toBe('draft')
  expect(read).toHaveBeenCalledOnce()
  name.value = 'changed'
  await nextTick()
  expect(read).toHaveBeenCalledTimes(2)
  expect(target.name).toBe('changed')
  dispose()
  name.value = 'gone'
  await nextTick()
  expect(read).toHaveBeenCalledTimes(2)
})

it('rejects file bindings even on a newly inserted input', () => {
  function View() {
    let file = ''
    const type = 'file'
    return <input type={type} bind:value={file} />
  }
  expect(() => hydrate(View, hostWith(''))).toThrow(/file inputs/)
})

it('releases staged row scopes when a ref unmounts the list during an update', async () => {
  const host = hostWith('<ul><li>1</li></ul>')
  const items = signal([1])
  const tick = signal(0)
  const observe = vi.fn()
  const cleanup = vi.fn()
  let dispose: () => void
  function Item(p: { n: number }) {
    const id = p.n
    effect(() => {
      observe(id, tick.value)
    })
    onCleanup(() => cleanup(id))
    return (
      <li
        ref={() => {
          if (id === 3) dispose()
        }}
      >
        {id}
      </li>
    )
  }
  dispose = hydrate(
    () => (
      <ul>
        <For each={items.value} by={(n) => n}>
          {(n) => <Item n={n()} />}
        </For>
      </ul>
    ),
    host,
  )
  items.value = [1, 2, 3, 4]
  await nextTick()
  expect(host.innerHTML).toBe('')
  expect(cleanup.mock.calls.flat().sort()).toEqual([1, 2, 3])
  observe.mockClear()
  tick.value++
  await nextTick()
  expect(observe).not.toHaveBeenCalled()
  dispose()
  expect(cleanup).toHaveBeenCalledTimes(3)
})

it('does not subscribe a text expression to signals read by the repair callback', async () => {
  const host = hostWith('<span>old</span>')
  const noise = signal(1)
  const state = signal('new')
  const read = vi.fn(() => state.value)
  const report = vi.fn(() => noise.value)
  const dispose = hydrate(() => <span>{read()}</span>, host, { onMismatch: report })
  expect(report).toHaveBeenCalledOnce()
  noise.value++
  await nextTick()
  expect(read).toHaveBeenCalledOnce()
  state.value = 'updated'
  await nextTick()
  expect(host.textContent).toBe('updated')
  dispose()
})

it('keeps the active row attached while deleting a sibling and moving it in both directions', async () => {
  const host = hostWith('<div><input><input><input></div>')
  document.body.append(host)
  const items = signal(['a', 'b', 'c'])
  const blur = vi.fn()
  const dispose = hydrate(
    () => (
      <div>
        <For each={items.value} by={(n) => n}>
          {(n) => <input value={n() + 'ed'} onBlur={blur} />}
        </For>
      </div>
    ),
    host,
  )
  try {
    const field = host.querySelectorAll('input')[1]
    field.focus()
    field.setSelectionRange(0, 2, 'backward')
    for (const order of [
      ['a', 'b'],
      ['b', 'a'],
      ['d', 'a', 'b'],
      ['b', 'z', 'd', 'a'],
    ]) {
      items.value = order
      await nextTick()
      expect(Array.from(host.querySelectorAll('input'), (node) => node.value)).toEqual(
        order.map((id) => id + 'ed'),
      )
      expect(document.activeElement).toBe(field)
      expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([
        0,
        2,
        'backward',
      ])
    }
    expect(blur).not.toHaveBeenCalled()
  } finally {
    dispose()
    host.remove()
  }
})

function serverFields(keys: PropertyKey[]) {
  return renderToString(
    () => [
      listBlock({
        each: keys,
        by: (key) => key,
        children: () => element('input', { value: 'saved' }, []),
      }),
      element('input', { value: 'footer' }, []),
    ],
    { keyed: true },
  )
}

function editor(id: PropertyKey) {
  return { id, text: signal('initial') }
}

function Editors(props: { rows: ReturnType<typeof editor>[] }) {
  return (
    <>
      <For each={props.rows} by={(item) => item.id}>
        {(item) => <input bind:value={item().text.value} />}
      </For>
      <input value="footer" />
    </>
  )
}

it('adopts drafts by public key on first load, even when the focused row moves', async () => {
  const host = hostWith(serverFields(['a', 'b', 'deleted', 'c']))
  document.body.append(host)
  const [a, b, removed, c, footer] = host.querySelectorAll('input')
  a.value = 'Ada'
  b.value = 'Brian'
  b.focus()
  b.setSelectionRange(1, 3, 'backward')
  removed.value = 'private'
  const blur = vi.fn()
  b.addEventListener('blur', blur)
  const rows = signal(['b', 'new', 'c', 'a'].map(editor))
  const mismatch = vi.fn()
  const dispose = hydrate(() => <Editors rows={rows.value} />, host, {
    keyed: true,
    onMismatch: mismatch,
  })
  try {
    const fields = () => Array.from(host.querySelectorAll('input'))
    expect(fields()[0]).toBe(b)
    expect(fields()[2]).toBe(c)
    expect(fields()[3]).toBe(a)
    expect(fields()[4]).toBe(footer)
    expect(host.contains(removed)).toBe(false)
    expect(document.activeElement).toBe(b)
    expect([b.selectionStart, b.selectionEnd, b.selectionDirection]).toEqual([1, 3, 'backward'])
    expect(blur).not.toHaveBeenCalled()
    expect(mismatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'list' }))
    expect(rows.value.map((item) => item.text.value)).toEqual([
      'Brian',
      'initial',
      'initial',
      'Ada',
    ])
    expect(host.innerHTML).not.toContain('b:row')
    rows.value = rows.value.slice().reverse()
    await nextTick()
    expect(fields()[3]).toBe(b)
    b.value = 'Edited'
    b.dispatchEvent(new Event('input'))
    expect(rows.value[3].text.value).toBe('Edited')
    rows.value = []
    await nextTick()
    expect(fields()).toEqual([footer])
  } finally {
    dispose()
    host.remove()
  }
})

it('identifies hostile string keys, distinguishes numbers and remounts non-portable symbols', () => {
  const symbol = Symbol('local')
  const ids = ['--><script>bad()</script>\u0000', '\ud800', '\udfff', 1, '1', '', symbol]
  const host = hostWith(serverFields(ids))
  const nodes = Array.from(host.querySelectorAll('input'))
  nodes.forEach((node, i) => {
    node.value = 'draft ' + i
  })
  const items = ids.map(editor).reverse()
  const dispose = hydrate(() => <Editors rows={items} />, host)
  expect(host.querySelector('script')).toBeNull()
  expect(items.map((item) => item.text.value)).toEqual([
    'initial',
    'draft 5',
    'draft 4',
    'draft 3',
    'draft 2',
    'draft 1',
    'draft 0',
  ])
  expect(host.contains(nodes[6])).toBe(false)
  dispose()
})

it('keeps nested same-level fragment ranges independent when inner keys repeat across parents', () => {
  const host = hostWith(
    renderToString(
      () =>
        listBlock({
          each: ['A', 'B'],
          by: (key) => key,
          children: (key) => [
            element('strong', null, [key()]),
            listBlock({
              each: [1, 2],
              by: (n) => n,
              children: () => [element('input', null, []), element('br', null, [])],
            }),
            element('em', null, [key()]),
          ],
        }),
      { keyed: true },
    ),
  )
  const prior = Array.from(host.querySelectorAll('input'))
  prior.forEach((field, i) => {
    field.value = 'draft ' + i
  })
  const rows = ['B', 'A'].map((id) => ({ id, children: [2, 1].map(editor) }))
  const dispose = hydrate(
    () => (
      <For each={rows} by={(group) => group.id}>
        {(group) => (
          <>
            <strong>{group().id}</strong>
            <For each={group().children} by={(item) => item.id}>
              {(item) => (
                <>
                  <input bind:value={item().text.value} />
                  <br />
                </>
              )}
            </For>
            <em>{group().id}</em>
          </>
        )}
      </For>
    ),
    host,
  )
  expect(host.textContent).toBe('BBAA')
  expect(host.querySelectorAll('br')).toHaveLength(4)
  expect(rows.flatMap((group) => group.children.map((item) => item.text.value))).toEqual([
    'draft 3',
    'draft 2',
    'draft 1',
    'draft 0',
  ])
  for (const [i, input] of host.querySelectorAll('input').entries())
    expect(input).toBe(prior[3 - i])
  dispose()
})

it('keeps projected and initially empty lists separate from adjacent siblings', () => {
  const host = hostWith(
    renderToString(
      () => [
        listBlock({ each: ['A', 'B'], by: (n) => n, children: (n) => n }, 'i'),
        listBlock({ each: [], by: (n) => n, children: () => null }),
        element('i', null, ['last']),
      ],
      { keyed: true },
    ),
  )
  const [a, b, last] = host.querySelectorAll('i')
  const dispose = hydrate(
    () => (
      <>
        <For each={['B', 'A']} by={(n) => n}>
          {(n) => <i>{n()}</i>}
        </For>
        <For each={['C']} by={(n) => n}>
          {(n) => <i>{n()}</i>}
        </For>
        <i>last</i>
      </>
    ),
    host,
  )
  expect(host.textContent).toBe('BAClast')
  expect(host.querySelectorAll('i')[0]).toBe(b)
  expect(host.querySelectorAll('i')[1]).toBe(a)
  expect(host.querySelectorAll('i')[3]).toBe(last)
  dispose()
})

it.each(['duplicate', 'malformed', 'stripped', 'truncated'])(
  'remounts ambiguous rows on %s markers without adopting stale drafts',
  (kind) => {
    let html = serverFields(['a', 'b'])
    if (kind === 'duplicate') html = html.replace('b:row:s0062', 'b:row:s0061')
    if (kind === 'malformed') html = html.replace('b:row:s0062', 'b:row:?')
    if (kind === 'stripped') html = html.replace(/<!--[^>]*-->/g, '')
    if (kind === 'truncated') html = html.replace('<!--b:/list-->', '')
    const host = hostWith(html)
    const [a, b, footer] = host.querySelectorAll('input')
    a.value = b.value = 'private draft'
    const items = ['b', 'a'].map(editor)
    const mismatch = vi.fn()
    const dispose = hydrate(() => <Editors rows={items} />, host, {
      keyed: true,
      onMismatch: mismatch,
    })
    expect(mismatch).toHaveBeenCalledWith(expect.objectContaining({ kind: 'list' }))
    expect(host.contains(a)).toBe(false)
    expect(host.contains(b)).toBe(false)
    expect(Array.from(host.querySelectorAll('input'), (node) => node.value)).toEqual([
      'initial',
      'initial',
      'footer',
    ])
    if (kind === 'duplicate' || kind === 'malformed')
      expect(host.querySelectorAll('input')[2]).toBe(footer)
    dispose()
  },
)

it('does not scan into the next row for an input missing from the current row', () => {
  const host = hostWith(
    renderToString(
      () => [
        listBlock({
          each: [1, 2, 3],
          by: (n) => n,
          children: (n) =>
            n() === 1 ? null : element('input', n() === 2 ? { type: 'password' } : null, []),
        }),
        element('input', { value: 'footer' }, []),
      ],
      { keyed: true },
    ),
  )
  const [secret, last, footer] = host.querySelectorAll('input')
  secret.value = 'secret'
  last.value = 'note'
  const items = [1, 2, 3].map(editor)
  const dispose = hydrate(() => <Editors rows={items} />, host, { keyed: true })
  expect(items.map((item) => item.text.value)).toEqual(['initial', 'initial', 'note'])
  expect(host.contains(secret)).toBe(false)
  expect(host.querySelectorAll('input')[2]).toBe(last)
  expect(host.querySelectorAll('input')[3]).toBe(footer)
  dispose()
})

it('reuses a parser-inserted tbody between explicit sections and updates its direct rows', async () => {
  const host = hostWith(
    '<table><caption>Stock</caption><tr><td>1</td></tr><tr><td>2</td></tr><tfoot><tr><td>Total</td></tr></tfoot></table>',
  )
  const before = Array.from(host.querySelectorAll('*'))
  const count = signal(1)
  const report = vi.fn()
  const stop = hydrate(
    () => (
      <table>
        <caption>Stock</caption>
        <tr>
          <td>{count.value}</td>
        </tr>
        <tr>
          <td>2</td>
        </tr>
        <tfoot>
          <tr>
            <td>Total</td>
          </tr>
        </tfoot>
      </table>
    ),
    host,
    { onMismatch: report },
  )
  expect(report).not.toHaveBeenCalled()
  before.forEach((node, i) => expect(host.querySelectorAll('*')[i]).toBe(node))
  count.value = 7
  await nextTick()
  expect(host.querySelector('tbody td')!.textContent).toBe('7')
  stop()
})

it.each([false, true])(
  'retains direct table row bindings inside implicit tbody (keyed markers = %s)',
  async (keyed) => {
    const host = hostWith(
      renderToString(
        () =>
          element('table', null, [
            listBlock({
              each: ['a', 'b'],
              by: (id) => id,
              children: () =>
                element('tr', null, [
                  element('td', null, [element('input', { value: 'saved' }, [])]),
                ]),
            }),
            element('tfoot', null, [element('tr', null, [element('td', null, ['End'])])]),
          ]),
        { keyed },
      ),
    )
    const [a, b] = host.querySelectorAll('input')
    const footer = host.querySelector('tfoot')
    const body = host.querySelector('tbody')!
    b.value = 'Draft'
    const items = signal((keyed ? ['b', 'a'] : ['a', 'b']).map(editor))
    const stop = hydrate(
      () => (
        <table>
          <For each={items.value} by={(item) => item.id}>
            {(item) => (
              <tr>
                <td>
                  <input bind:value={item().text.value} />
                </td>
              </tr>
            )}
          </For>
          <tfoot>
            <tr>
              <td>End</td>
            </tr>
          </tfoot>
        </table>
      ),
      host,
      { keyed },
    )
    expect(body.querySelectorAll('input')[keyed ? 0 : 1]).toBe(b)
    expect(items.value.find((item) => item.id === 'b')!.text.value).toBe('Draft')
    items.value = [editor('new'), ...items.value.slice().reverse()]
    await nextTick()
    expect(host.querySelector('tbody')).toBe(body)
    expect(body.rows).toHaveLength(3)
    expect(body.querySelectorAll('input')[keyed ? 1 : 2]).toBe(a)
    expect(body.querySelectorAll('input')[keyed ? 2 : 1]).toBe(b)
    expect(host.querySelector('tfoot')).toBe(footer)
    stop()
  },
)

it('distinguishes explicitly keyed table sections from implicit row groups', () => {
  const host = hostWith(
    renderToString(
      () =>
        element('table', null, [
          listBlock({
            each: ['a', 'b'],
            by: (id) => id,
            children: (id) =>
              element('tbody', null, [element('tr', null, [element('td', null, [id])])]),
          }),
        ]),
      { keyed: true },
    ),
  )
  const [a, b] = host.querySelectorAll('tbody')
  const stop = hydrate(
    () => (
      <table>
        <For each={['b', 'a']} by={(id) => id}>
          {(id) => (
            <tbody>
              <tr>
                <td>{id()}</td>
              </tr>
            </tbody>
          )}
        </For>
      </table>
    ),
    host,
    { keyed: true },
  )
  expect(host.querySelectorAll('tbody')[0]).toBe(b)
  expect(host.querySelectorAll('tbody')[1]).toBe(a)
  stop()
})

it('keeps normalized textarea text, pristine control state and pre-activation edits separate', async () => {
  const text = signal('\r\nStart\rEnd')
  const host = hostWith(
    renderToString(() => [
      element('textarea', null, [text.value]),
      element('textarea', { value: text.value }, []),
      element('textarea', { value: text.value }, []),
    ]),
  )
  const [label, pristine, edited] = host.querySelectorAll('textarea')
  const first = label.firstChild
  expect(label.value).toBe('\nStart\nEnd')
  edited.value = 'draft\r\ntext'
  const note = signal('client')
  const draft = signal('client')
  const report = vi.fn()
  const stop = hydrate(
    () => (
      <>
        <textarea>{text.value}</textarea>
        <textarea bind:value={note.value} />
        <textarea bind:value={draft.value} />
      </>
    ),
    host,
    { onMismatch: report },
  )
  expect(report).not.toHaveBeenCalled()
  expect(label.firstChild).toBe(first)
  expect(pristine.value).toBe('client')
  expect(draft.value).toBe('draft\ntext')
  text.value = 'A\rB'
  await nextTick()
  expect(label.textContent).toBe('A\nB')
  stop()
})

it('adopts a changed numeric select after repairing grouped options and keeps the original default', async () => {
  const host = hostWith(
    renderToString(() =>
      element('select', { 'bind:value': signal(1) }, [
        element('optgroup', { label: 'Sizes' }, [
          element('option', { value: 1 }, ['Small']),
          element('option', { value: 2 }, ['Large']),
        ]),
      ]),
    ),
  )
  const select = host.querySelector('select')!
  const first = select.options[0]
  expect(first.defaultSelected).toBe(true)
  select.value = '2'
  const choice = signal(1)
  const stop = hydrate(
    () => (
      <select bind:value={choice.value}>
        <optgroup label="Sizes">
          <option value="1">Small</option>
          <option value="2">Large</option>
        </optgroup>
      </select>
    ),
    host,
  )
  expect(host.querySelector('select')).toBe(select)
  expect(first.defaultSelected).toBe(true)
  expect(choice.value).toBe(2)
  expect(select.value).toBe('2')
  select.value = '1'
  select.dispatchEvent(new Event('change'))
  expect(choice.value).toBe(1)
  choice.value = 2
  await nextTick()
  expect(select.value).toBe('2')
  stop()
})

it('ignores pristine defaults, disabled or removed selections and renamed selects', () => {
  const host = hostWith(
    '<select><optgroup disabled><option>A</option></optgroup><option>B</option><option>C</option></select>' +
      '<select><option selected>B</option><option>C</option></select>'.repeat(2) +
      '<select name="old"><option selected>B</option><option>C</option></select>',
  )
  const [pristine, removed, disabled, renamed] = host.querySelectorAll('select')
  pristine.value = 'B'
  removed.value = disabled.value = renamed.value = 'C'
  const choices = [signal('C'), signal('B'), signal('B'), signal('B')]
  const stop = hydrate(
    () => (
      <>
        <select bind:value={choices[0].value}>
          <optgroup disabled>
            <option>A</option>
          </optgroup>
          <option>B</option>
          <option>C</option>
        </select>
        <select bind:value={choices[1].value}>
          <option>B</option>
        </select>
        <select bind:value={choices[2].value}>
          <option>B</option>
          <option disabled>C</option>
        </select>
        <select name="new" bind:value={choices[3].value}>
          <option>B</option>
          <option>C</option>
        </select>
      </>
    ),
    host,
  )
  expect(choices.map((v) => v.value)).toEqual(['C', 'B', 'B', 'B'])
  expect(Array.from(host.querySelectorAll('select'), (node) => node.value)).toEqual([
    'C',
    'B',
    'B',
    'B',
  ])
  expect(host.contains(renamed)).toBe(false)
  stop()
})

it('rejects scalar multiple select bindings during hydration', () => {
  const choice = signal('A')
  expect(() =>
    hydrate(
      () => (
        <select multiple bind:value={choice.value}>
          <option>A</option>
        </select>
      ),
      hostWith(''),
    ),
  ).toThrow(/multiple selects/)
})

it('reports structured hydration mismatches and render failures', () => {
  const host = hostWith('<span>server</span>')
  const mismatch = vi.fn()
  const errors: Array<{ phase: string; kind: string; difference?: unknown; error?: unknown }> = []
  const dispose = hydrate(() => hydrateElement('div', null, ['client']), host, {
    onMismatch: mismatch,
    onError: (context) => errors.push(context),
  })
  expect(mismatch).toHaveBeenCalled()
  expect(errors).toHaveLength(mismatch.mock.calls.length)
  expect(errors[0].phase).toBe('hydrate')
  expect(errors[0].kind).toBe('mismatch')
  expect(errors[0].difference).toBe(mismatch.mock.calls[0][0])
  expect(errors[0].error).toBeUndefined()
  dispose()

  const failure = new Error('hydrate context')
  const failed = hostWith('')
  const reported = vi.fn()
  expect(() =>
    hydrate(
      () => {
        throw failure
      },
      failed,
      { onError: reported },
    ),
  ).toThrow(failure)
  expect(reported).toHaveBeenCalledOnce()
  expect(reported.mock.calls[0][0]).toMatchObject({
    phase: 'hydrate',
    kind: 'render',
    target: failed,
    error: failure,
  })
})

it('preserves keyed drafts and focus when a later claim fails and the host is retried', () => {
  const host = hostWith(serverFields(['a', 'b', 'c']) + '<button>Save</button>')
  document.body.append(host)
  const [a, b, c] = host.querySelectorAll('input')
  a.value = 'Ada'
  b.value = 'Brian'
  c.value = 'Cora'
  b.focus()
  b.setSelectionRange(1, 4, 'backward')
  const failed = ['b', 'new', 'a'].map(editor)
  const click = vi.fn()
  const fail = () => {
    throw Error('late ref')
  }
  try {
    expect(() =>
      hydrate(
        () => (
          <>
            <Editors rows={failed} />
            <button onClick={click} ref={fail}>
              Save
            </button>
          </>
        ),
        host,
        { keyed: true },
      ),
    ).toThrow('late ref')
    host.querySelector('button')!.click()
    expect(click).not.toHaveBeenCalled()
    expect([b.selectionStart, b.selectionEnd, b.selectionDirection]).toEqual([1, 4, 'backward'])
    b.value = 'Bryan'
    b.dispatchEvent(new Event('input'))
    expect(failed[0].text.value).toBe('Brian')
    const rows = ['a', 'b', 'c'].map(editor)
    const dispose = hydrate(
      () => (
        <>
          <Editors rows={rows} />
          <button onClick={click}>Save</button>
        </>
      ),
      host,
      { keyed: true },
    )
    expect(host.querySelectorAll('input')[0]).toBe(a)
    expect(host.querySelectorAll('input')[1]).toBe(b)
    expect(host.querySelectorAll('input')[2]).toBe(c)
    expect(rows.map((row) => row.text.value)).toEqual(['Ada', 'Bryan', 'Cora'])
    expect(document.activeElement).toBe(b)
    expect(host.innerHTML).not.toContain('b:row')
    host.querySelector('button')!.click()
    expect(click).toHaveBeenCalledOnce()
    dispose()
  } finally {
    host.remove()
  }
})
