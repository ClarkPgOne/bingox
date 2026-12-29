import { describe, expect, it } from 'vitest'
import { derived, mount, nextTick, onCleanup, signal } from 'bingox'

describe('selected JSX branch ownership', () => {
  it('keeps local state, selection and live props until an actual branch change', async () => {
    const count = signal(3)
    const calls: string[] = []
    function Editor(p: { title: number }) {
      calls.push('mount')
      onCleanup(() => calls.push('dispose'))
      let draft = 'initial'
      return (
        <label>
          {p.title}
          <input bind:value={draft} />
          <span>{draft}</span>
        </label>
      )
    }
    function App() {
      const open = derived(() => count.value > 0)
      return (
        <main>
          {count.value > 0 && <Editor title={count.value} />}
          {open ? <Editor title={count.value} /> : <p>None</p>}
          {count.value && (
            <section>
              <Editor title={count.value} />
            </section>
          )}
          {count.value < 1 ? null : <Editor title={count.value} />}
        </main>
      )
    }
    const root = document.createElement('main')
    document.body.append(root)
    const stop = mount(App, root)
    try {
      const nodes = Array.from(root.querySelectorAll('input'))
      expect(nodes).toHaveLength(4)
      for (const node of nodes) {
        node.value = 'edited'
        node.dispatchEvent(new Event('input'))
      }
      nodes[0].focus()
      nodes[0].setSelectionRange(1, 5, 'backward')
      count.value = 2
      await nextTick()
      expect(calls).toEqual(Array(4).fill('mount'))
      nodes.forEach((node, i) => {
        expect(root.querySelectorAll('input')[i]).toBe(node)
        expect(node.parentElement!.textContent).toBe('2edited')
      })
      expect(document.activeElement).toBe(nodes[0])
      expect([nodes[0].selectionStart, nodes[0].selectionEnd, nodes[0].selectionDirection]).toEqual(
        [1, 5, 'backward'],
      )
      count.value = 0
      await nextTick()
      expect(root.textContent).toBe('None0')
      expect(calls.slice(4)).toEqual(Array(4).fill('dispose'))
      count.value = 1
      await nextTick()
      expect(root.querySelector('input')!.value).toBe('initial')
      expect(root.querySelector('input')).not.toBe(nodes[0])
    } finally {
      stop()
      root.remove()
    }
    expect(calls.filter((v) => v === 'dispose')).toHaveLength(8)
  })

  it('samples only the active component key once and replaces on arm or identity change', async () => {
    const count = signal(3),
      id = signal(1)
    const keys: number[] = []
    const mounts: number[] = []
    let cleanups = 0
    function key() {
      keys.push(id.value)
      return id.value
    }
    function Field(props: { key: number }) {
      mounts.push(props.key)
      onCleanup(() => cleanups++)
      return <input value={props.key} />
    }
    const root = document.createElement('div')
    const stop = mount(
      () => <section>{count.value > 0 ? <Field key={key()} /> : <Field key={id.value} />}</section>,
      root,
    )
    const first = root.querySelector('input')
    expect(keys).toEqual([1])
    count.value = 2
    await nextTick()
    expect(root.querySelector('input')).toBe(first)
    expect(keys).toEqual([1, 1])
    id.value = 2
    await nextTick()
    expect(root.querySelector('input')).not.toBe(first)
    expect(root.querySelector('input')!.value).toBe('2')
    count.value = 0
    await nextTick()
    id.value = 3
    await nextTick()
    expect(keys).toEqual([1, 1, 2])
    expect(mounts).toEqual([1, 2, 2, 3])
    stop()
    expect(cleanups).toBe(4)
  })

  it('keeps a scalar fallback reactive and cancels work on disposal', async () => {
    const a = signal(false),
      text = signal('one')
    const root = document.createElement('div')
    let mounts = 0
    function Field() {
      mounts++
      return <input />
    }
    const stop = mount(() => <section>{a.value ? <Field /> : text.value}</section>, root)
    expect(root.textContent).toBe('one')
    text.value = 'two'
    await nextTick()
    expect(root.textContent).toBe('two')
    a.value = true
    stop()
    await nextTick()
    expect(mounts).toBe(0)
  })
})

it('keeps nested branches and unsubscribes inactive selectors', async () => {
  const active = signal(false),
    n = signal(3)
  let reads = 0
  function selected() {
    reads++
    return n.value > 0
  }
  const root = document.createElement('main')
  const stop = mount(() => <div>{active.value && (selected() ? <input /> : <button />)}</div>, root)
  expect(reads).toBe(0)
  active.value = true
  await nextTick()
  const first = root.querySelector('input')!
  first.value = 'keep'
  n.value--
  await nextTick()
  expect(root.querySelector('input')).toBe(first)
  expect(reads).toBe(2)
  active.value = false
  await nextTick()
  n.value = 0
  await nextTick()
  expect(reads).toBe(2)
  expect(root.textContent).toBe('')
  stop()
})

function InlineKeyRow(p: { key: number }) {
  return (
    <li>
      {p.key}/{p.key}
    </li>
  )
}

function InlineKeyList(p: { visible: boolean; id: number }) {
  return <ul>{p.visible && <InlineKeyRow key={p.id} />}</ul>
}

it('preserves explicit branch identity when a simple component could be inlined', async () => {
  const id = signal(1)
  let reads = 0
  const host = document.createElement('main')
  const stop = mount(
    () =>
      InlineKeyList({
        visible: true,
        get id() {
          reads++
          return id.value
        },
      }),
    host,
  )
  try {
    const row = host.querySelector('li')
    expect(host.textContent).toBe('1/1')
    expect(reads).toBe(1)
    id.value = 2
    await nextTick()
    expect(host.textContent).toBe('2/2')
    expect(host.querySelector('li')).not.toBe(row)
    expect(reads).toBe(2)
  } finally {
    stop()
  }
})

it('disposes a guarded child before its shared source disappears after a guard-only update', async () => {
  const user = signal<{ name: string } | null>({ name: 'Joe' })
  const mode = signal(1)
  const host = document.createElement('main')
  const stop = mount(
    () => <section>{mode.value && user.value && <span>{user.value!.name}</span>}</section>,
    host,
  )
  try {
    const child = host.querySelector('span')
    mode.value = 2
    await nextTick()
    expect(host.querySelector('span')).toBe(child)
    user.value = null
    await nextTick()
    expect(host.textContent).toBe('')
    user.value = { name: 'May' }
    await nextTick()
    expect(host.textContent).toBe('May')
  } finally {
    stop()
  }
})
