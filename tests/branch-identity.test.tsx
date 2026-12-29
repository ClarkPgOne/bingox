import { describe, expect, it } from 'vitest'
import { computed, derived, mount, nextTick, onCleanup, signal, type Child } from 'bingox'

describe('selected JSX branch ownership', () => {
  it('disposes nested selectors before they can read a closed editor through a children getter', async () => {
    const draft = signal<{ id: number } | null>(null)
    const seen: number[] = []
    function Dialog(p: { children: Child }) {
      return <aside>{p.children}</aside>
    }
    function isPreset(id: number) {
      seen.push(id)
      return id === 1
    }
    const root = document.createElement('main')
    const stop = mount(
      () => (
        <Dialog>
          {draft.value && (
            <section>{isPreset(draft.value!.id) ? <b>Preset</b> : <input />}</section>
          )}
        </Dialog>
      ),
      root,
    )
    try {
      for (const id of [1, 2, 1]) {
        draft.value = { id }
        await nextTick()
        expect(root.querySelector(id === 1 ? 'b' : 'input')).toBeTruthy()
        draft.value = null
        await nextTick()
        expect(root.querySelector('section')).toBeNull()
      }
      expect(seen).toEqual([1, 2, 1])
    } finally {
      stop()
    }
  })

  it('updates only conditional siblings of a field, including nested choices and keys', async () => {
    const draft = signal({ name: '', count: 0, key: 1 })
    const removed: number[] = []
    function Pair(p: { children: Child }) {
      return (
        <aside>
          {p.children}
          {p.children}
        </aside>
      )
    }
    function Item(p: { key: number }) {
      const key = p.key
      onCleanup(() => removed.push(key))
      return <b>{p.key}</b>
    }
    const root = document.createElement('main')
    const stop = mount(
      () => (
        <Pair>
          <input value={draft.value.name} />
          {draft.value.count &&
            (draft.value.count > 1 ? <Item key={draft.value.key} /> : <i>one</i>)}
          {!draft.value.count && <em>empty</em>}
        </Pair>
      ),
      root,
    )
    try {
      const fields = [...root.querySelectorAll('input')]
      const empty = root.querySelector('em')
      expect(root.textContent).toBe('0empty0empty')
      for (const count of [0, 1, 2, 3, 4, 0]) {
        const first = root.querySelector('b')
        draft.value = { name: 'N' + count, count, key: count >= 4 ? 2 : 1 }
        await nextTick()
        fields.forEach((field, i) => {
          expect(root.querySelectorAll('input')[i]).toBe(field)
          expect(field.value).toBe('N' + count)
        })
        if (!count && !removed.length) expect(root.querySelector('em')).toBe(empty)
        if (count === 3) expect(root.querySelector('b')).toBe(first)
        if (count === 4) expect(root.querySelector('b')).not.toBe(first)
        expect(root.textContent).toBe(
          (!count ? '0empty' : count === 1 ? 'one' : count < 4 ? '1' : '2').repeat(2),
        )
      }
      expect(removed).toEqual([1, 1, 2, 2])
    } finally {
      stop()
    }
  })

  it('keeps ordinary child array inspection synchronous and free of internal readers', async () => {
    const count = signal(0)
    let read!: () => Child
    function Inspect(p: { children: Child }) {
      const value = computed(() => (p.children as Child[])[1])
      read = () => value.value
      return <aside>{(p.children as Child[]).map((child) => typeof child)}</aside>
    }
    const root = document.createElement('main')
    const stop = mount(
      () => (
        <Inspect>
          <i />
          {count.value && <b />}
        </Inspect>
      ),
      root,
    )
    try {
      expect(read()).toBe(0)
      expect(root.textContent).toBe('objectnumber')
      count.value = 1
      expect(read()).toBeInstanceOf(HTMLElement)
      await nextTick()
      expect(root.textContent).toBe('objectobject')
    } finally {
      stop()
    }
  })

  it('retains independently rendered children and returns the original falsy operand', async () => {
    const draft = signal<{ name: string } | 0 | null>({ name: 'Ana' })
    const name = () => (draft.value || { name: '' }).name
    function Pair(p: { children: Child }) {
      return (
        <aside>
          {p.children}
          {p.children}
        </aside>
      )
    }
    const root = document.createElement('main')
    const stop = mount(() => <Pair>{draft.value && <input value={name()} />}</Pair>, root)
    try {
      const initial = [...root.querySelectorAll('input')]
      expect(initial).toHaveLength(2)
      draft.value = { name: 'Ada' }
      await nextTick()
      initial.forEach((input, i) => {
        expect(root.querySelectorAll('input')[i]).toBe(input)
        expect(input.value).toBe('Ada')
      })
      draft.value = 0
      await nextTick()
      expect(root.textContent).toBe('00')
      draft.value = null
      await nextTick()
      expect(root.textContent).toBe('')
    } finally {
      stop()
    }
  })

  it('keeps synchronous reads and keyed replacements through a child getter', async () => {
    const id = signal(0)
    let check!: () => boolean
    function Inspect(p: { children: Child }) {
      const active = computed(() => !!p.children)
      check = () => active.value
      return <aside>{p.children}</aside>
    }
    function Item(p: { key: number }) {
      return <input value={p.key} />
    }
    function Dialog(p: { children: Child }) {
      return <div>{p.children}</div>
    }
    const root = document.createElement('main')
    const stop = mount(
      () => (
        <main>
          <Inspect>{id.value ? <b>Open</b> : null}</Inspect>
          <Dialog>{id.value && <Item key={id.value} />}</Dialog>
        </main>
      ),
      root,
    )
    try {
      expect(check()).toBe(false)
      id.value = 1
      expect(check()).toBe(true)
      await nextTick()
      const item = root.querySelector('input')
      const title = root.querySelector('b')
      expect(item?.value).toBe('1')
      id.value = 2
      await nextTick()
      expect(root.querySelector('input')).not.toBe(item)
      expect(root.querySelector('input')?.value).toBe('2')
      expect(root.querySelector('b')).toBe(title)
    } finally {
      stop()
    }
  })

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
