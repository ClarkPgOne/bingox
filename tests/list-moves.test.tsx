import { expect, it, vi } from 'vitest'
import { For, effect, mount, nextTick, onCleanup, signal } from 'bingox'

it('uses the longest surviving subsequence after removals, then swaps only displaced nodes', async () => {
  const host = document.createElement('main')
  const keys = signal(Array.from({ length: 10 }, (_, i) => i))
  const stop = mount(
    () => (
      <ol>
        <For each={keys.value} by={(id) => id}>
          {(id, index) => <li>{id() + ':' + index()}</li>}
        </For>
      </ol>
    ),
    host,
  )
  const list = host.querySelector('ol')!
  const nodes = [...list.children]
  const insert = vi.spyOn(list, 'insertBefore')
  try {
    // Old positions 1, 2, 5 and 7 form the only longest increasing subsequence.
    keys.value = [8, 1, 2, 9, 5, 7, 22]
    await nextTick()
    expect(insert).toHaveBeenCalledTimes(3)
    expect([...list.children].map((node) => node.textContent)).toEqual(
      keys.value.map((id, i) => id + ':' + i),
    )
    keys.value.forEach((id, i) => {
      if (id < 10) expect(list.children[i]).toBe(nodes[id])
    })
    insert.mockClear()
    const added = list.lastElementChild
    keys.value = [22, 1, 2, 9, 5, 7, 8]
    await nextTick()
    expect(insert).toHaveBeenCalledTimes(2)
    expect(list.firstElementChild).toBe(added)
    expect(list.lastElementChild).toBe(nodes[8])
  } finally {
    insert.mockRestore()
    stop()
  }
})

it('uses a single read of each For item for its key, row and index across reorders', async () => {
  const ids = signal([1, 2, 3])
  const host = document.createElement('main')
  const stop = mount(
    () => (
      <ul>
        <For each={ids.value} by={(id) => id}>
          {(item, index) => <li data-index={index()}>{item()}</li>}
        </For>
      </ul>
    ),
    host,
  )
  const rows = () => [...host.querySelectorAll('li')]
  const original = rows()
  try {
    for (const order of [
      [3, 2, 1],
      [3, 2, 1],
      [1, 2, 3],
    ]) {
      const reads = [0, 0, 0]
      const incoming = order.slice()
      order.forEach((id, i) => {
        Object.defineProperty(incoming, i, { get: () => (++reads[i] === 1 ? id : 99) })
      })
      ids.value = incoming
      await nextTick()
      expect(reads).toEqual([1, 1, 1])
      const current = rows()
      expect(current.map((row) => row.textContent)).toEqual(order.map(String))
      current.forEach((row, i) => {
        expect(row).toBe(original[order[i] - 1])
        expect(row.dataset.index).toBe(String(i))
      })
    }
  } finally {
    stop()
  }
})

it('refills a list of fragments at its original boundary after an empty pass', async () => {
  const host = document.createElement('main')
  const keys = signal<number[]>([])
  const stop = mount(
    () => (
      <section>
        <i>before</i>
        <For each={keys.value} by={(id) => id}>
          {(item) => (
            <>
              <b>{item()}</b>
              <em>!</em>
            </>
          )}
        </For>
        <i>after</i>
      </section>
    ),
    host,
  )
  try {
    for (const values of [[1, 2, 3], [3, 1, 2], [], [8, 9], [42, 9, 8]]) {
      keys.value = values
      await nextTick()
      expect(host.textContent).toBe('before' + values.map((id) => id + '!').join('') + 'after')
    }
  } finally {
    stop()
  }
})

it('promotes a partially matched dense list and rolls back a later duplicate', async () => {
  const symbol = Symbol('tail')
  const keys = signal<PropertyKey[]>([7, 8, 9, 10])
  const host = document.createElement('main')
  const stop = mount(
    () => (
      <ul>
        <For each={keys.value} by={(key) => key}>
          {(key, index) => <li>{index() + ':' + String(key())}</li>}
        </For>
      </ul>
    ),
    host,
  )
  try {
    const original = [...host.querySelectorAll('li')]
    keys.value = [8, 7, symbol, 8]
    await expect(nextTick()).rejects.toThrow(/duplicate/)
    expect([...host.querySelectorAll('li')]).toEqual(original)
    keys.value = [8, 7, symbol, '9']
    await nextTick()
    const after = [...host.querySelectorAll('li')]
    expect(after[0]).toBe(original[1])
    expect(after[1]).toBe(original[0])
    expect(after[3]).not.toBe(original[2])
    expect(after.map((el) => el.textContent)).toEqual(['0:8', '1:7', '2:Symbol(tail)', '3:9'])
  } finally {
    stop()
  }
})

it('rolls back a fresh string-keyed refill without losing its insertion point', async () => {
  const host = document.createElement('main')
  const rows = signal<string[]>([])
  const disposed: string[] = []
  const stop = mount(
    () => (
      <section>
        <i>before</i>
        <For each={rows.value} by={(key) => key}>
          {(item) => {
            const key = item()
            onCleanup(() => disposed.push(key))
            return <b>{key}</b>
          }}
        </For>
        <i>after</i>
      </section>
    ),
    host,
  )
  try {
    rows.value = ['x', 'y', 'x']
    await expect(nextTick()).rejects.toThrow(/duplicate/)
    expect(disposed).toEqual(['x', 'y'])
    expect(host.textContent).toBe('beforeafter')
    rows.value = ['y', 'z']
    await nextTick()
    expect(host.textContent).toBe('beforeyzafter')
    const [y, z] = host.querySelectorAll('b')
    rows.value = ['z', 'y']
    await nextTick()
    expect(host.textContent).toBe('beforezyafter')
    expect(host.querySelector('b')).toBe(z)
    expect(host.querySelector('b:last-of-type')).toBe(y)
  } finally {
    stop()
  }
  expect(disposed).toEqual(['x', 'y', 'y', 'z'])
})

it('patches a string-keyed row in place after a failed insertion without rescanning keys', async () => {
  const make = (id: string) => ({ id, label: signal(id) })
  const [a, b, c] = ['a', 'b', 'c'].map(make)
  const rows = signal([a, b])
  const key = vi.fn((row: typeof a) => row.id)
  const host = document.createElement('main')
  const stop = mount(
    () => (
      <ul>
        <For each={rows.value} by={key}>
          {(row) => <li>{row().label.value}</li>}
        </For>
      </ul>
    ),
    host,
  )
  try {
    const [first, second] = host.querySelectorAll('li')
    const text = first.firstChild
    rows.value = [b, c, make('c')]
    await expect(nextTick()).rejects.toThrow(/duplicate/)
    key.mockClear()
    a.label.value = 'A'
    c.label.value = 'C'
    await nextTick()
    expect(key).not.toHaveBeenCalled()
    expect(first.firstChild).toBe(text)
    expect(host.textContent).toBe('Ab')
    rows.value = [c, b, a]
    await nextTick()
    expect(host.textContent).toBe('CbA')
    expect(host.querySelectorAll('li')[1]).toBe(second)
    expect(host.querySelector('li:last-child')?.firstChild).toBe(text)
  } finally {
    stop()
  }
})

it('releases stale dependencies and patches only changed text after swapping projected rows', async () => {
  const make = (id: number) => ({
    id,
    expanded: signal(true),
    a: signal('a'),
    b: signal('b'),
    short: signal(String(id)),
  })
  const first = make(0)
  const second = make(1)
  const rows = signal([first, second])
  const key = vi.fn((row: typeof first) => row.id)
  const render = vi.fn((row: typeof first) =>
    row.expanded.value ? row.a.value + row.b.value : row.short.value,
  )
  const host = document.createElement('main')
  const stop = mount(
    () => (
      <ul>
        <For each={rows.value} by={key}>
          {(row) => <li>{render(row())}</li>}
        </For>
      </ul>
    ),
    host,
  )
  try {
    const [left, right] = host.querySelectorAll('li')
    const text = left.firstChild
    rows.value = [second, first]
    await nextTick()
    expect(host.querySelector('li')).toBe(right)
    key.mockClear()
    render.mockClear()
    first.a.value = 'X'
    first.expanded.value = false
    first.b.value = 'Y'
    await nextTick()
    expect(render).toHaveBeenCalledOnce()
    expect(left.textContent).toBe('0')
    first.a.value = 'A'
    first.b.value = 'B'
    await nextTick()
    expect(render).toHaveBeenCalledOnce()
    first.expanded.value = true
    await nextTick()
    expect(render).toHaveBeenCalledTimes(2)
    expect(left.firstChild).toBe(text)
    expect(host.textContent).toBe('abAB')
    expect(key).not.toHaveBeenCalled()
  } finally {
    stop()
  }
})

it('rechecks a single-source row getter without mutating unchanged text or retaining stale signals', async () => {
  const old = signal('same')
  const fresh = signal('same')
  let selected = old
  const read = vi.fn(() => selected)
  const rows = signal([
    {
      id: 'a',
      get label() {
        return read()
      },
    },
  ])
  const host = document.createElement('main')
  const stop = mount(
    () => (
      <ul>
        <For each={rows.value} by={(row) => row.id}>
          {(row) => <li>{row().label.value}</li>}
        </For>
      </ul>
    ),
    host,
  )
  const text = host.querySelector('li')!.firstChild!
  const mutations = vi.fn()
  const observer = new MutationObserver(mutations)
  observer.observe(text, { characterData: true })
  try {
    read.mockClear()
    selected = fresh
    old.value = 'trigger'
    await nextTick()
    expect(read).toHaveBeenCalledOnce()
    expect(text.textContent).toBe('same')
    expect(mutations).not.toHaveBeenCalled()
    old.value = 'ignored'
    await nextTick()
    expect(read).toHaveBeenCalledOnce()
    fresh.value = 'updated'
    await nextTick()
    expect(read).toHaveBeenCalledTimes(2)
    expect(text.textContent).toBe('updated')
    expect(host.querySelector('li')!.firstChild).toBe(text)
    expect(mutations).toHaveBeenCalledOnce()
  } finally {
    observer.disconnect()
    stop()
  }
  fresh.value = 'gone'
  await nextTick()
  expect(read).toHaveBeenCalledTimes(2)
})

it('updates growing and equal-length text without replacing the projected text node', async () => {
  const title = signal('ab')
  const items = [{ id: 1, title }]
  const host = document.createElement('div')
  const dispose = mount(
    () => (
      <ul>
        <For each={items} by={(row) => row.id}>
          {(row) => <li>{row().title.value}</li>}
        </For>
      </ul>
    ),
    host,
  )
  try {
    const node = host.querySelector('li')!.firstChild as Text
    for (const next of ['cd', '🟢', 'different', '', 'x', 'y']) {
      title.value = next
      await nextTick()
      expect(node.data).toBe(next)
      expect(host.querySelector('li')!.firstChild).toBe(node)
    }
  } finally {
    dispose()
  }
})

it('checks live text across mixed edit widths and external DOM changes', async () => {
  const first = signal('A')
  const second = signal('Y')
  const rows = [first, second]
  const host = document.createElement('div')
  const dispose = mount(
    () => (
      <ol>
        <For each={rows} by={(row) => (row === first ? 'a' : 'b')}>
          {(row) => <li>{row().value}</li>}
        </For>
      </ol>
    ),
    host,
  )
  const [a, b] = [...host.querySelectorAll('li')].map((li) => li.firstChild as Text)
  const changes = vi.fn()
  const observer = new MutationObserver(changes)
  observer.observe(host, { characterData: true, subtree: true })
  try {
    first.value = 'B'
    second.value = 'YY'
    await nextTick()
    expect([a.data, b.data]).toEqual(['B', 'YY'])
    // An external renderer has already installed the next values. One of
    // them differs in UTF-16 width from the last value observed by BingoX.
    a.data = '🟢'
    b.data = 'ZZ'
    observer.takeRecords()
    changes.mockClear()
    first.value = '🟢'
    second.value = 'ZZ'
    await nextTick()
    expect(changes).not.toHaveBeenCalled()
    a.data = 'xx'
    b.data = ''
    first.value = '🟡'
    second.value = 'Z'
    await nextTick()
    expect([a.data, b.data]).toEqual(['🟡', 'Z'])
    expect(host.querySelector('li')!.firstChild).toBe(a)
    expect(host.querySelector('li:last-child')!.firstChild).toBe(b)
  } finally {
    observer.disconnect()
    dispose()
  }
})

it('performs one live DOM read per edit in homogeneous text runs', async () => {
  const label = signal('A')
  const host = document.createElement('div')
  const dispose = mount(
    () => (
      <ul>
        <For each={[label]} by={() => 1}>
          {(row) => <li>{row().value}</li>}
        </For>
      </ul>
    ),
    host,
  )
  const node = host.querySelector('li')!.firstChild as Text
  const lengths = vi.spyOn(node, 'length', 'get')
  const contents = vi.spyOn(node, 'data', 'get')
  const edit = async (value: string) => {
    label.value = value
    await nextTick()
  }
  try {
    // Establish the current pattern independently of earlier roots or tests.
    await edit('B')
    lengths.mockClear()
    contents.mockClear()
    for (const next of ['C', 'D', 'E']) await edit(next)
    expect(contents).toHaveBeenCalledTimes(3)
    expect(lengths).not.toHaveBeenCalled()
    await edit('EE')
    lengths.mockClear()
    contents.mockClear()
    for (const next of ['EEE', 'EEEE', 'EEEEE']) await edit(next)
    expect(lengths).toHaveBeenCalledTimes(3)
    expect(contents).not.toHaveBeenCalled()
    expect(node.textContent).toBe('EEEEE')
  } finally {
    lengths.mockRestore()
    contents.mockRestore()
    dispose()
  }
})

it('keeps pending leaf edits on dense keys through sparse promotion and disposal', async () => {
  const make = (id: number) => ({ id, name: signal('a') })
  const original = Array.from({ length: 256 }, (_, i) => make(i + 17))
  const rows = signal(original)
  const host = document.createElement('main')
  const dispose = mount(
    () => (
      <ul>
        <For each={rows.value} by={(row) => row.id}>
          {(row) => <li>{row().name.value}</li>}
        </For>
      </ul>
    ),
    host,
  )
  try {
    const elements = [...host.querySelectorAll('li')]
    const texts = elements.map((el) => el.firstChild)
    rows.value = [make(400), ...original.slice(1).reverse()]
    for (const row of original) {
      row.name.value = 'b'
      row.name.value = 'c'
    }
    await nextTick()
    expect(elements[0].parentNode).toBeNull()
    expect(elements[0].textContent).toBe('a')
    expect(host.textContent).toBe('a' + 'c'.repeat(original.length - 1))
    const reordered = [...host.querySelectorAll('li')]
    for (let i = 1; i < original.length; i++) {
      const old = original.length - i
      expect(reordered[i]).toBe(elements[old])
      expect(reordered[i].firstChild).toBe(texts[old])
      original[i].name.value = 'pending'
    }
    dispose()
    await nextTick()
    expect(host.childNodes).toHaveLength(0)
    expect(elements.slice(1).every((el) => el.textContent === 'c')).toBe(true)
  } finally {
    dispose()
  }
})

it('keeps projected text regions live when a shared source loses sibling readers', async () => {
  const shared = signal<string | readonly string[]>('a')
  const rows = signal([1, 2, 3].map((id) => ({ id, shared })))
  const host = document.createElement('main')
  const dispose = mount(
    () => (
      <ol>
        <For each={rows.value} by={(row) => row.id}>
          {(row) => <li>{row().shared.value}</li>}
        </For>
      </ol>
    ),
    host,
  )
  const [first, middle, last] = [...host.querySelectorAll('li')]
  try {
    shared.value = ['b', 'c']
    await nextTick()
    expect(host.textContent).toBe('bcbcbc')
    const suffix = document.createTextNode('!')
    middle.appendChild(suffix)
    rows.value = [rows.value[1]]
    shared.value = 'de'
    await nextTick()
    expect([...host.querySelectorAll('li')]).toEqual([middle])
    expect([first.textContent, middle.textContent, last.textContent]).toEqual(['bc', 'de!', 'bc'])
    shared.value = 'fg'
    await nextTick()
    expect(middle.textContent).toBe('fg!')
    expect(middle.lastChild).toBe(suffix)
  } finally {
    dispose()
  }
  shared.value = 'hi'
  await nextTick()
  expect(middle.textContent).toBe('fg!')
})

it('retains empty projected text and inserts fresh ranges inside a refilled list', async () => {
  type Value = string | number | bigint | null | readonly string[]
  const make = (id: number, value: Value) => ({ id, label: signal<Value>(value) })
  const first = make(5, '')
  const second = make(6, ['A', 'B'])
  const rows = signal([first, second, make(7, null)])
  const host = document.createElement('main')
  const dispose = mount(
    () => (
      <section>
        <i>before</i>
        <For each={rows.value} by={(row) => row.id}>
          {(row) => <b class="label">{row().label.value}</b>}
        </For>
        <i>after</i>
      </section>
    ),
    host,
  )
  try {
    const [empty, range] = host.querySelectorAll('b.label')
    const text = empty.firstChild
    expect(text?.nodeType).toBe(Node.TEXT_NODE)
    expect(host.textContent).toBe('beforeABafter')
    first.label.value = 0
    second.label.value = 17n
    rows.value = [second, first]
    await nextTick()
    expect(host.textContent).toBe('before170after')
    expect(host.querySelector('b.label')).toBe(range)
    expect(empty.firstChild).toBe(text)
    rows.value = []
    await nextTick()
    rows.value = [make(20, 3n), make(21, ['C', 'D'])]
    await nextTick()
    expect(host.textContent).toBe('before3CDafter')
  } finally {
    dispose()
  }
})

it('distinguishes a same-length replacement with two displaced rows from a pure swap', async () => {
  const host = document.createElement('main')
  const ids = signal([0, 1, 2, 3])
  const dispose = mount(
    () => (
      <ol>
        <For each={ids.value} by={(id) => id}>
          {(id, index) => <li>{id() + ':' + index()}</li>}
        </For>
      </ol>
    ),
    host,
  )
  const list = host.querySelector('ol')!
  const [, one, two, three] = list.children
  const insert = vi.spyOn(list, 'insertBefore')
  try {
    // The retained rows are in order. Only the new row needs to be inserted.
    ids.value = [1, 2, 4, 3]
    await nextTick()
    expect(insert).toHaveBeenCalledTimes(1)
    const four = list.children[2]
    expect([...list.children]).toEqual([one, two, four, three])
    insert.mockClear()

    ids.value = [3, 2, 4, 1]
    await nextTick()
    expect(insert).toHaveBeenCalledTimes(2)
    const expected = [three, two, four, one]
    expected.forEach((node, i) => {
      expect(list.children[i]).toBe(node)
      expect(node.textContent).toBe(ids.value[i] + ':' + i)
    })
  } finally {
    insert.mockRestore()
    dispose()
  }
})

it('promotes negative dense keys once without aliasing fractions or numeric strings', async () => {
  const ids = signal<PropertyKey[]>([-2, -1, 0, 1])
  const by = vi.fn((id: PropertyKey) => id)
  const host = document.createElement('main')
  const dispose = mount(
    () => (
      <ol>
        <For each={ids.value} by={by}>
          {(id, index) => <li>{index() + ':' + String(id())}</li>}
        </For>
      </ol>
    ),
    host,
  )
  const list = host.querySelector('ol')!
  const [first, second, third, fourth] = list.children
  try {
    by.mockClear()
    ids.value = [1, -1, -0, -2]
    await nextTick()
    expect(by.mock.calls).toEqual(ids.value.map((id) => [id]))
    expect(list.children[2]).toBe(third)
    expect(list.lastElementChild).toBe(first)

    by.mockClear()
    ids.value = [1, -0.5, '0', 1]
    await expect(nextTick()).rejects.toThrow(/duplicate/)
    expect(by.mock.calls).toEqual(ids.value.map((id) => [id]))
    const old = [fourth, second, third, first]
    old.forEach((node, i) => expect(list.children[i]).toBe(node))

    by.mockClear()
    ids.value = [1, -0.5, '0', -1]
    await nextTick()
    expect(by.mock.calls).toEqual(ids.value.map((id) => [id]))
    expect(list.children[0]).toBe(fourth)
    expect(list.children[2]).not.toBe(third)
    expect(list.children[3]).toBe(second)
    expect([...list.children].map((row) => row.textContent)).toEqual([
      '0:1',
      '1:-0.5',
      '2:0',
      '3:-1',
    ])
  } finally {
    dispose()
  }
})

it('moves fragment rows inside live boundaries and updates stationary items during swaps', async () => {
  const rows = signal(['a', 'b', 'c', 'd'].map((id) => ({ id, label: id })))
  const host = document.createElement('main')
  const dispose = mount(
    () => (
      <section>
        <i>before</i>
        <For each={rows.value} by={(item) => item.id}>
          {(item, index) => (
            <>
              <b>{item().label}</b>
              <em>{index()}</em>
            </>
          )}
        </For>
        <i>after</i>
      </section>
    ),
    host,
  )
  try {
    const labels = [...host.querySelectorAll('b')]
    const positions = [...host.querySelectorAll('em')]
    for (const order of ['dbca', 'dcba', 'acbd', 'abcd']) {
      rows.value = [...order].map((id) => ({ id, label: id + order }))
      await nextTick()
      const nodes = [...host.querySelectorAll('b,em')]
      let text = 'before'
      rows.value.forEach(({ id, label }, index) => {
        const previous = 'abcd'.indexOf(id)
        expect(nodes[index * 2]).toBe(labels[previous])
        expect(nodes[index * 2 + 1]).toBe(positions[previous])
        text += label + index
      })
      expect(host.textContent).toBe(text + 'after')
    }
  } finally {
    dispose()
  }
})

it('validates cached sparse keys across failed and successful swaps, replacement and refill', async () => {
  const host = document.createElement('main')
  const marker = Symbol('same')
  const other = Symbol('same')
  const ids: PropertyKey[] = ['__proto__', marker, other, NaN, '0', 0]
  const items = signal(ids.map((id, i) => ({ id, label: String(i) })))
  const by = vi.fn((item: { id: PropertyKey }) => item.id)
  const stop = mount(
    () => (
      <ol>
        <For each={items.value} by={by}>
          {(item, index) => <li>{item().label + ':' + index()}</li>}
        </For>
      </ol>
    ),
    host,
  )
  const nodes = () => [...host.querySelectorAll('li')]
  const original = nodes()
  try {
    const swap = [5, 1, 2, 3, 4, 0]
    const moved = swap.map((i) => ({ id: ids[i], label: 'new' + i }))
    items.value = moved
    await nextTick()
    nodes().forEach((row, i) => {
      expect(row).toBe(original[swap[i]])
      expect(row.textContent).toBe('new' + swap[i] + ':' + i)
    })
    for (const key of [marker, NaN, -0, '0']) {
      by.mockClear()
      items.value = [...moved.slice(0, -1), { id: key, label: 'invalid' }]
      await expect(nextTick()).rejects.toThrow(/duplicate/)
      expect(by).toHaveBeenCalledTimes(ids.length)
      nodes().forEach((row, i) => expect(row).toBe(original[swap[i]]))
    }
    items.value = ids.map((id, i) => ({ id, label: 'restored' + i }))
    await nextTick()
    nodes().forEach((row, i) => {
      expect(row).toBe(original[i])
      expect(row.textContent).toBe('restored' + i + ':' + i)
    })
    items.value = []
    await nextTick()
    expect(nodes()).toHaveLength(0)
    items.value = moved
    await nextTick()
    nodes().forEach((row, i) => expect(row).not.toBe(original[swap[i]]))
  } finally {
    stop()
  }
})

it('disposes every constructed row after a failed dense refill and allows another refill', async () => {
  const host = document.createElement('main')
  const values = signal<number[]>([])
  const disposed: number[] = []
  const stop = mount(
    () => (
      <ol>
        <For each={values.value} by={(id) => id}>
          {(item) => {
            const value = item()
            onCleanup(() => disposed.push(value))
            return <li>{value}</li>
          }}
        </For>
      </ol>
    ),
    host,
  )
  const list = host.querySelector('ol')!
  const insert = vi.spyOn(list, 'insertBefore')
  try {
    insert.mockImplementationOnce(() => {
      throw new Error('insertion failed')
    })
    values.value = [1, 2]
    await expect(nextTick()).rejects.toThrow(/insertion failed/)
    expect(disposed).toEqual([1])
    expect(list.children).toHaveLength(0)
    values.value = [1, 2]
    await nextTick()
    expect(list.textContent).toBe('12')
  } finally {
    insert.mockRestore()
    stop()
  }
  expect(disposed).toEqual([1, 1, 2])
})

it('keeps mixed keys unique when insertion order and rendered positions diverge', async () => {
  const root = document.createElement('main')
  const symbol = Symbol('b')
  const rows = signal<PropertyKey[]>(['a', symbol, 0, '0'])
  const stop = mount(
    () => (
      <ol>
        <For each={rows.value} by={(key) => key}>
          {(key, index) => <li>{index() + ':' + String(key())}</li>}
        </For>
      </ol>
    ),
    root,
  )
  const nodes = () => [...root.querySelectorAll('li')]
  const [a, b, zero, literal] = nodes()
  try {
    rows.value = ['0', 'a', symbol, 0]
    await nextTick()
    // The key at the second position matches insertion order. The first
    // position already consumed it, so this update must still fail.
    rows.value = [symbol, symbol, 'a', 0]
    await expect(nextTick()).rejects.toThrow(/duplicate/)
    nodes().forEach((node, i) => expect(node).toBe([literal, a, b, zero][i]))

    // Earlier insertions must not affect a later duplicate check.
    rows.value = ['added', symbol, '0', 0, 'added']
    await expect(nextTick()).rejects.toThrow(/duplicate/)
    nodes().forEach((node, i) => expect(node).toBe([literal, a, b, zero][i]))
    rows.value = [0, 'added', symbol, '0', 'a']
    await nextTick()
    const final = nodes()
    expect(final.map((node) => node.textContent)).toEqual([
      '0:0',
      '1:added',
      '2:Symbol(b)',
      '3:0',
      '4:a',
    ])
    expect(final[0]).toBe(zero)
    expect(final[2]).toBe(b)
    expect(final[3]).toBe(literal)
    expect(final[4]).toBe(a)
  } finally {
    stop()
  }
})

it('recovers after a row throws following a tentative map insertion', async () => {
  const root = document.createElement('main')
  const rows = signal(['a', 'b'])
  const cleaned: string[] = []
  const stop = mount(
    () => (
      <ol>
        <For each={rows.value} by={(key) => key}>
          {(key) => {
            const id = key()
            onCleanup(() => cleaned.push(id))
            if (id === 'bad') throw new Error('row setup failed')
            return <li>{key()}</li>
          }}
        </For>
      </ol>
    ),
    root,
  )
  const [a, b] = root.querySelectorAll('li')
  try {
    rows.value = ['x', 'b', 'bad']
    await expect(nextTick()).rejects.toThrow('row setup failed')
    expect(cleaned).toEqual(['bad', 'x'])
    expect(root.textContent).toBe('ab')
    rows.value = ['b', 'x', 'a', 'y']
    await nextTick()
    const current = root.querySelectorAll('li')
    expect(root.textContent).toBe('bxay')
    expect(current[0]).toBe(b)
    expect(current[2]).toBe(a)
  } finally {
    stop()
  }
  expect(cleaned.sort()).toEqual(['a', 'b', 'bad', 'x', 'x', 'y'])
})

it('keeps an indexed row with undefined input live when a later item starts reading signals', async () => {
  const host = document.createElement('section')
  const label = signal('first')
  const rows = signal<(typeof label | undefined)[]>([undefined])
  const dispose = mount(
    () => (
      <ol>
        <For each={rows.value} by={() => 'row'}>
          {(item, index) => <li>{index() + ':' + (item()?.value ?? 'empty')}</li>}
        </For>
      </ol>
    ),
    host,
  )
  const row = host.querySelector('li')!
  const text = row.firstChild
  try {
    expect(row.textContent).toBe('0:empty')
    rows.value = [label]
    await nextTick()
    expect(row.textContent).toBe('0:first')
    label.value = 'second'
    await nextTick()
    expect(row.textContent).toBe('0:second')
    rows.value = [undefined]
    await nextTick()
    label.value = 'detached'
    await nextTick()
    expect(host.querySelector('li')).toBe(row)
    expect(row.firstChild).toBe(text)
    expect(row.textContent).toBe('0:empty')
    rows.value = [label]
    await nextTick()
    expect(row.textContent).toBe('0:detached')
    label.value = 'pending'
  } finally {
    dispose()
  }
  await nextTick()
  expect(row.textContent).toBe('0:detached')
})

it('keeps row identity as a keyed list starts caching, fails validation and refills', async () => {
  const host = document.createElement('section')
  const keys = signal(['a', 'b', 'c'])
  const dispose = mount(
    () => (
      <ol>
        <For each={keys.value} by={(id) => id}>
          {(item, i) => <li>{item() + i()}</li>}
        </For>
      </ol>
    ),
    host,
  )
  const rows = () => [...host.querySelectorAll('li')]
  const [a, b, c] = rows()
  try {
    for (const ids of [
      ['a', 'b', 'b'],
      ['c', 'a', 'b'],
      ['b', 'b', 'a'],
      ['b', 'a', 'c'],
    ]) {
      const prior = rows()
      keys.value = ids
      if (new Set(ids).size !== ids.length) {
        await expect(nextTick()).rejects.toThrow(/duplicate/)
        rows().forEach((el, i) => expect(el).toBe(prior[i]))
      } else {
        await nextTick()
        expect(rows()).toHaveLength(ids.length)
        rows().forEach((el, i) => {
          expect(el).toBe([a, b, c]['abc'.indexOf(ids[i])])
          expect(el.textContent).toBe(ids[i] + i)
        })
      }
    }
    keys.value = []
    await nextTick()
    expect(rows()).toHaveLength(0)
    keys.value = ['b', 'a', 'c']
    await nextTick()
    expect(rows().map((el) => el.textContent)).toEqual(['b0', 'a1', 'c2'])
    expect(rows().some((el) => [a, b, c].includes(el))).toBe(false)
  } finally {
    dispose()
  }
})

it.each([[], [1]].map((initial) => ({ initial })))(
  'disposes the current row if a ref unmounts a list starting with $initial',
  async ({ initial }) => {
    const host = document.createElement('main')
    const ids = signal(initial)
    const tick = signal(0)
    const observe = vi.fn()
    const cleaned: number[] = []
    const created: number[] = []
    let dispose: () => void
    function Item({ id }: { id: number }) {
      created.push(id)
      effect(() => observe(id, tick.value))
      onCleanup(() => cleaned.push(id))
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
    dispose = mount(
      () => (
        <ol>
          <For each={ids.value} by={(id) => id}>
            {(id) => <Item id={id()} />}
          </For>
        </ol>
      ),
      host,
    )
    ids.value = [1, 2, 3, 4]
    await nextTick()
    expect(host.innerHTML).toBe('')
    expect(created).toEqual([1, 2, 3])
    observe.mockClear()
    tick.value++
    await nextTick()
    expect(observe).not.toHaveBeenCalled()
    dispose()
    expect(cleaned.sort()).toEqual([1, 2, 3])
  },
)

it('abandons a pending move when an outgoing row unmounts its list', async () => {
  const host = document.createElement('main')
  const ids = signal([1, 2])
  const cleaned: number[] = []
  const dispose = mount(
    () => (
      <For each={ids.value} by={(id) => id}>
        {(item) => {
          const id = item()
          onCleanup(() => {
            cleaned.push(id)
            if (id === 1) dispose()
          })
          return <div>{id}</div>
        }}
      </For>
    ),
    host,
  )
  ids.value = [2, 3]
  await nextTick()
  expect(host.innerHTML).toBe('')
  expect(cleaned.sort()).toEqual([1, 2, 3])
})

it('keeps the focused editor attached across swaps, promotion and mixed moves', async () => {
  const host = document.body.appendChild(document.createElement('main'))
  const keys = signal([1, 2, 3, 4])
  const stop = mount(
    () => (
      <form>
        <For each={keys.value} by={(id) => id}>
          {(item) => (
            <label>
              {item()}
              <input name="contains" />
            </label>
          )}
        </For>
      </form>
    ),
    host,
  )
  const field = host.querySelector('input')!
  const form = host.querySelector('form')!
  // Named form controls can shadow DOM methods in browsers.
  Object.defineProperty(form, 'contains', { value: field })
  const blur = vi.fn()
  field.addEventListener('blur', blur)
  try {
    field.focus()
    field.value = 'draft'
    field.setSelectionRange(1, 4, 'backward')
    for (const ids of [
      [4, 2, 3, 1],
      [3, 1, 2, 4],
      [5, 2, 1, 4],
      [1, 4, 2, 5],
    ]) {
      keys.value = ids
      await nextTick()
      expect(host.textContent).toBe(ids.join(''))
      expect(form.children[ids.indexOf(1)].firstElementChild).toBe(field)
      expect(document.activeElement).toBe(field)
      expect(field.value).toBe('draft')
      expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([
        1,
        4,
        'backward',
      ])
    }
    expect(blur).not.toHaveBeenCalled()
    keys.value = [2, 4]
    await nextTick()
    expect(field.isConnected).toBe(false)
    expect(document.activeElement).not.toBe(field)
  } finally {
    stop()
    host.remove()
  }
})

it('moves fragment siblings around the active node without touching adjacent controls', async () => {
  const host = document.body.appendChild(document.createElement('main'))
  const keys = signal(['a', 'b', 'c', 'd'])
  const stop = mount(
    () => (
      <section>
        <input />
        <For each={keys.value} by={(id) => id}>
          {(item) => (
            <>
              <b>{item()}</b>
              <input />
              <em>{item()}</em>
            </>
          )}
        </For>
        <input />
      </section>
    ),
    host,
  )
  const [start, a, b, c, d, end] = host.querySelectorAll('input')
  const fields = { a, b, c, d }
  try {
    for (const [target, order] of [
      [a, 'dbca'],
      [d, 'bcad'],
      [start, 'abcd'],
      [end, 'dbca'],
    ] as const) {
      target.focus()
      keys.value = [...order]
      await nextTick()
      expect(document.activeElement).toBe(target)
      expect(host.textContent).toBe([...order].map((x) => x + x).join(''))
      const expected = [start, ...keys.value.map((x) => fields[x as keyof typeof fields]), end]
      host.querySelectorAll('input').forEach((node, i) => expect(node).toBe(expected[i]))
    }
  } finally {
    stop()
    host.remove()
  }
})
