import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, derived, For, nextTick, onCleanup, signal, type Child } from 'bingox'
import { createRouter } from '@bingox/router'

let host: HTMLDivElement
let dispose: (() => void) | undefined
const find = <T extends HTMLElement = HTMLElement>(q: string) => host.querySelector<T>(q)!
const render = (view: () => Child) => {
  dispose = mount(view, host)
}
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  dispose?.()
  dispose = undefined
  host.remove()
  history.replaceState(null, '', '/')
})

it('executes setup once, patches only the existing text and batches writes', async () => {
  const setup = vi.fn(),
    updates = vi.fn()
  function Counter() {
    let count = 0
    setup()
    return (
      <div>
        <button
          onClick={() => {
            count++
            count += 2
          }}
        >
          +
        </button>
        <p>{(updates(), count)}</p>
        <span>fixed</span>
      </div>
    )
  }
  render(Counter)
  const button = find('button'),
    fixed = find('span'),
    text = find('p').firstChild!
  button.click()
  expect(host.textContent).toBe('+0fixed')
  await nextTick()
  expect(setup).toHaveBeenCalledOnce()
  expect(updates).toHaveBeenCalledTimes(2)
  expect(find('button')).toBe(button)
  expect(find('span')).toBe(fixed)
  expect(find('p').firstChild!).toBe(text)
  expect(text.textContent).toBe('3')
  dispose?.()
  button.click()
  await nextTick()
  expect(host.childNodes).toHaveLength(0)
  expect(updates).toHaveBeenCalledTimes(2)
})

it('handles two-way numeric, text, select and checkbox bindings', async () => {
  function Form() {
    let name = 'Ada',
      n = 1,
      enabled = false,
      mode = 'b'
    const total = derived(() => n + 2)
    return (
      <>
        <input id="name" bind:value={name} />
        <input id="qty" type="number" bind:value={n} />
        <input id="check" type="checkbox" bind:checked={enabled} />
        <select bind:value={mode}>
          <option value="a">A</option>
          <option value="b">B</option>
        </select>
        <p
          aria-hidden={!enabled}
          class={enabled ? 'on' : null}
          style={{ color: enabled ? 'red' : 'blue' }}
        >
          {name}-{total}-{mode}
        </p>
        <button
          onClick={() => {
            n = 0
            name = ''
            enabled = false
          }}
        >
          reset
        </button>
      </>
    )
  }
  render(Form)
  const n = find<HTMLInputElement>('#qty'),
    name = find<HTMLInputElement>('#name'),
    check = find<HTMLInputElement>('#check')
  const select = find<HTMLSelectElement>('select')
  expect(n.value).toBe('1')
  expect(select.value).toBe('b')
  name.value = 'BingoX'
  name.dispatchEvent(new Event('input'))
  n.value = '10'
  n.dispatchEvent(new Event('input'))
  check.click()
  select.value = 'a'
  select.dispatchEvent(new Event('change'))
  await nextTick()
  expect(find('p').textContent).toBe('BingoX-12-a')
  expect(find('p').getAttribute('aria-hidden')).toBe('false')
  expect(find('p').style.color).toBe('red')
  find('button').click()
  await nextTick()
  expect(find('p').hasAttribute('class')).toBe(false)
  expect(n.value).toBe('0')
  expect(name.value).toBe('')
  expect(check.checked).toBe(false)
})

it('skips the typing control’s own echo while composition, validation and peers stay live', async () => {
  const validate = vi.fn((value: string) => (value.length >= 4 ? 'valid' : 'short'))
  let set!: (value: string) => void
  let read!: () => string
  function Editor() {
    let text = ''
    set = (value) => {
      text = value
    }
    read = () => text
    return (
      <section>
        <input id="entry" bind:value={text} />
        <input id="mirror" bind:value={text} />
        <span>{validate(text)}</span>
      </section>
    )
  }
  render(Editor)
  const input = find<HTMLInputElement>('#entry')
  const mirror = find<HTMLInputElement>('#mirror')
  const reads = vi.spyOn(input, 'value', 'get')
  input.focus()
  input.dispatchEvent(new CompositionEvent('compositionstart'))
  input.value = 'caf'
  input.setSelectionRange(1, 2)
  input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
  await nextTick()
  // Reading the event value is sufficient. There is no second DOM read during the flush.
  expect(reads).toHaveBeenCalledOnce()
  expect([input.selectionStart, input.selectionEnd]).toEqual([1, 2])
  expect(mirror.value).toBe('caf')
  expect(find('span').textContent).toBe('short')
  input.value = 'café'
  input.dispatchEvent(new CompositionEvent('compositionend', { data: 'é' }))
  input.dispatchEvent(new InputEvent('input', { bubbles: true, data: 'é' }))
  await nextTick()
  expect(reads).toHaveBeenCalledTimes(2)
  reads.mockRestore()
  expect(mirror.value).toBe('café')
  expect(find('span').textContent).toBe('valid')
  expect(validate.mock.calls).toEqual([[''], ['caf'], ['café']])

  set('pending')
  input.value = 'local'
  input.dispatchEvent(new Event('input'))
  set('external')
  await nextTick()
  expect([input.value, mirror.value]).toEqual(['external', 'external'])
  mirror.value = 'other'
  mirror.dispatchEvent(new Event('input'))
  await nextTick()
  expect(input.value).toBe('other')
  dispose?.()
  input.value = 'stale'
  input.dispatchEvent(new Event('input'))
  expect(read()).toBe('other')
  set('detached')
  await nextTick()
  expect(mirror.value).toBe('other')
})

it('still reflects normalized numbers and custom setters into the editing control', async () => {
  const name = signal('')
  const normalized = {
    get value() {
      return name.value
    },
    set value(text: string) {
      name.value = text.trim().toUpperCase()
    },
  }
  function Editor() {
    let amount = 0
    return (
      <section>
        <input id="qty" type="number" bind:value={amount} />
        <input id="name" bind:value={normalized.value} />
        <span>
          {amount + 1} {name.value}
        </span>
      </section>
    )
  }
  render(Editor)
  const qty = find<HTMLInputElement>('#qty')
  const text = find<HTMLInputElement>('#name')
  qty.value = '004'
  qty.dispatchEvent(new Event('input'))
  text.value = '  ada '
  text.dispatchEvent(new Event('input'))
  await nextTick()
  expect(qty.value).toBe('4')
  expect(text.value).toBe('ADA')
  expect(find('span').textContent).toBe('5 ADA')
})

it('passes live props, honors shadowing, object shorthand and closure writes', async () => {
  const ChildView = (props: { value: number; children: Child }) => (
    <span>
      {props.value} {props.children}
    </span>
  )
  const Parent = () => {
    const handler = () => {
      value = ((value: number) => value + 1)(value)
    }
    let value = 5
    const snapshot = () => ({ value })
    return (
      <button onClick={handler}>
        <ChildView value={snapshot().value}>{value * 2}</ChildView>
      </button>
    )
  }
  render(Parent)
  expect(find('span').textContent).toBe('5 10')
  find('button').click()
  await nextTick()
  expect(find('span').textContent).toBe('6 12')
})

it('cleans conditional components and handles text/fragment/empty changes', async () => {
  const released = vi.fn()
  const source = signal('start')
  function Panel() {
    onCleanup(released)
    return (
      <>
        <b>{source.value}</b>
        <i>!</i>
      </>
    )
  }
  function View() {
    let stage = 0
    return (
      <section>
        <button onClick={() => stage++}>next</button>
        {stage === 0 ? 'zero' : stage === 1 ? <Panel /> : null}
      </section>
    )
  }
  render(View)
  find('button').click()
  await nextTick()
  expect(find('section').textContent).toBe('nextstart!')
  source.value = 'changed'
  await nextTick()
  expect(find('b').textContent).toBe('changed')
  find('button').click()
  await nextTick()
  expect(released).toHaveBeenCalledOnce()
  expect(find('section').textContent).toBe('next')
})

it('keeps keyed row identity across reorders, replacement and removal', async () => {
  const rows = signal([
    { id: 1, name: 'A' },
    { id: 2, name: 'B' },
    { id: 3, name: 'C' },
  ])
  const disposed = vi.fn()
  function Table() {
    return (
      <ul>
        <For each={rows.value} by={(item) => item.id}>
          {(row, index) => {
            const id = row().id
            onCleanup(() => disposed(id))
            return (
              <>
                <li>
                  {index()}:{row().name}
                </li>
                <hr />
              </>
            )
          }}
        </For>
      </ul>
    )
  }
  render(Table)
  const [one, two, three] = host.querySelectorAll('li')
  rows.value = [
    { id: 3, name: 'c' },
    { id: 1, name: 'A' },
    { id: 4, name: 'D' },
  ]
  await nextTick()
  const nodes = host.querySelectorAll('li')
  expect(nodes[0]).toBe(three)
  expect(nodes[1]).toBe(one)
  expect(two.isConnected).toBe(false)
  expect(host.textContent).toBe('0:c1:A2:D')
  expect(host.querySelectorAll('hr')).toHaveLength(3)
  expect(disposed.mock.calls).toEqual([[2]])
  dispose?.()
  expect(disposed).toHaveBeenCalledTimes(4)
})

it('rejects duplicate list keys', () => {
  expect(() =>
    render(() => (
      <For each={[0, 0]} by={(n) => n}>
        {(item) => <span>{item()}</span>}
      </For>
    )),
  ).toThrow(/duplicate/)
})

it('handles SVG, static whitespace, ref callbacks, event replacement and unmount', async () => {
  const first = vi.fn(),
    second = vi.fn(),
    ref = vi.fn()
  const handler = signal(first)
  render(() => (
    <button ref={ref} onClick={handler.value}>
      <svg>
        <path d="M 1 1" />
      </svg>
      Go &amp; play
    </button>
  ))
  expect(find('path').namespaceURI).toBe('http://www.w3.org/2000/svg')
  expect(ref).toHaveBeenCalledWith(find('button'))
  expect(find('button').textContent).toBe('Go & play')
  find('button').click()
  handler.value = second
  find('button').click()
  expect(first).toHaveBeenCalledOnce()
  expect(second).toHaveBeenCalledOnce()
})

it('remount disposes the old root; stale disposer cannot unmount the new root', () => {
  const cleanup = vi.fn()
  const old = mount(() => {
    onCleanup(cleanup)
    return <p>A</p>
  }, host)
  render(() => <p>B</p>)
  old()
  expect(cleanup).toHaveBeenCalledOnce()
  expect(host.textContent).toBe('B')
  expect(() => mount(() => <i />, '#not-present')).toThrow(/target/)
})

it('hash router resolves params, query, static precedence and fallback', async () => {
  let router!: ReturnType<typeof createRouter>
  function App() {
    const routes = createRouter({
      '/': () => <div>home</div>,
      '/user/:id': ({ params, query }) => (
        <span>
          {params.id}/{query.get('lang')}
        </span>
      ),
      '/user/add': () => <div>add</div>,
      '*': () => <p>missing</p>,
    })
    router = routes
    return <routes.View />
  }
  render(App)
  expect(host.textContent).toBe('home')
  router.navigate('/user/a%20b?lang=en', true)
  await nextTick()
  expect(host.textContent).toBe('a b/en')
  router.navigate('/user/add', true)
  await nextTick()
  expect(host.textContent).toBe('add')
  router.navigate('/no-such-page', true)
  await nextTick()
  expect(host.textContent).toBe('missing')
})

it('keeps a direct string subscription through edits and releases it on transition or unmount', async () => {
  const source = signal<Child>('a')
  const host = document.createElement('main')
  const dispose = mount(() => <span>{source.value}</span>, host)
  const text = host.querySelector('span')!.firstChild!
  source.value = ''
  await nextTick()
  expect(text.textContent).toBe('')
  source.value = 'b'
  await nextTick()
  expect(text.textContent).toBe('b')
  expect(host.querySelector('span')!.firstChild).toBe(text)
  const nested = signal('nested')
  source.value = () => nested.value
  await nextTick()
  expect(host.textContent).toBe('nested')
  source.value = 'after'
  await nextTick()
  nested.value = 'stale'
  await nextTick()
  expect(host.textContent).toBe('after')
  const last = host.querySelector('span')!
  source.value = 'queued'
  dispose()
  await nextTick()
  expect(last.textContent).toBe('after')
  expect(host.childNodes).toHaveLength(0)
})

it('continues a shared text batch after one DOM write fails and retries on the next change', async () => {
  const source = signal('aa')
  render(() => (
    <section>
      <span>{source.value}</span>
      <strong>{source.value}</strong>
      <em>{source.value}</em>
    </section>
  ))
  const text = ['span', 'strong', 'em'].map((tag) => find(tag).firstChild as Text)
  const write = vi.spyOn(text[0], 'data', 'set').mockImplementationOnce(() => {
    throw new Error('intercepted write')
  })
  try {
    source.value = 'ab'
    await expect(nextTick()).rejects.toThrow('intercepted write')
    expect(text.map((node) => node.data)).toEqual(['aa', 'ab', 'ab'])
    // The live DOM can differ from the last successful write in the batch.
    text[1].data = 'ac'
    const alreadyCurrent = vi.spyOn(text[1], 'data', 'set')
    try {
      source.value = 'ac'
      await nextTick()
      expect(text.map((node) => node.data)).toEqual(['ac', 'ac', 'ac'])
      expect(alreadyCurrent).not.toHaveBeenCalled()
      expect(write).toHaveBeenCalledTimes(2)
    } finally {
      alreadyCurrent.mockRestore()
    }
    source.value = 'ad'
    dispose!()
    await nextTick()
    expect(text.map((node) => node.data)).toEqual(['ac', 'ac', 'ac'])
  } finally {
    write.mockRestore()
  }
})

it('unlinks a projected row before a getter changes the same signal it is about to read', async () => {
  const source = signal('aa')
  const read = vi.fn(() => source)
  const row = {
    get title() {
      return read()
    },
  }
  render(() => (
    <ol>
      <For each={[row]} by={() => 1}>
        {(item) => <li>{item().title.value}</li>}
      </For>
    </ol>
  ))
  const text = find('li').firstChild!
  read.mockClear()
  read.mockImplementationOnce(() => {
    source.value = 'ac'
    return source
  })
  source.value = 'ab'
  await nextTick()
  expect(text.textContent).toBe('ac')
  expect(read).toHaveBeenCalledOnce()
  source.value = 'ad'
  await nextTick()
  expect(read).toHaveBeenCalledTimes(2)
  expect(find('li').firstChild).toBe(text)
  expect(text.textContent).toBe('ad')
})

it('reads intercepted scalar expressions through the signal receiver', async () => {
  const source = signal('original')
  const proxy = new Proxy(signal('hidden'), {
    get(target, key, receiver) {
      return key === 'value' ? source.value : Reflect.get(target, key, receiver)
    },
  })
  const named = signal('hidden')
  Object.defineProperty(named, 'value', {
    get() {
      expect(this).toBe(named)
      return source.value
    },
  })
  render(() => (
    <section>
      <span>{proxy.value}</span>
      <em>{named.value}</em>
    </section>
  ))
  expect(host.textContent).toBe('originaloriginal')
  source.value = 'visible'
  await nextTick()
  expect(host.textContent).toBe('visiblevisible')
})

it('tracks a forwarding signal proxy alongside the direct reader and releases both', async () => {
  const source = signal('aa')
  let reads = 0
  const proxy = new Proxy(source, {
    get(target, key, receiver) {
      if (key === 'value') reads++
      return Reflect.get(target, key, receiver)
    },
  })
  render(() => (
    <section>
      <span>{proxy.value}</span>
      <em>{source.value}</em>
    </section>
  ))
  expect(reads).toBe(1)
  expect(host.textContent).toBe('aaaa')
  source.value = 'ab'
  await nextTick()
  expect(reads).toBe(2)
  expect(host.textContent).toBe('abab')
  proxy.value = 'ac'
  await nextTick()
  expect(reads).toBe(3)
  expect(host.textContent).toBe('acac')
  const text = find('span').firstChild!
  source.value = 'ad'
  dispose!()
  await nextTick()
  expect(reads).toBe(3)
  expect(text.textContent).toBe('ac')
})

it('rechecks direct accessors on invalidation and releases the previous source', async () => {
  const original = signal('first')
  const alternate = signal('second')
  const source = new Proxy(original, {
    getPrototypeOf() {
      throw Error('The text reader only needs the value')
    },
  })
  render(() => <span>{source.value}</span>)
  const text = find('span').firstChild!
  const getter = vi.fn(() => alternate.value)
  original.value = 'queued'
  Object.defineProperty(original, 'value', { configurable: true, get: getter })
  await nextTick()
  expect(text.textContent).toBe('second')
  expect(getter).toHaveBeenCalledOnce()

  delete (original as { value?: string }).value
  original.value = 'new'
  await nextTick()
  expect(text.textContent).toBe('second')
  alternate.value = 'notify'
  await nextTick()
  expect(text.textContent).toBe('new')
  expect(find('span').firstChild).toBe(text)
})

it('stops a dynamic write when a ref unmounts the root while rendering', async () => {
  const visible = signal(false)
  const cleanup = vi.fn()
  function Panel() {
    onCleanup(cleanup)
    return <div ref={() => dispose!()}>Panel</div>
  }
  render(() => () => (visible.value ? <Panel /> : null))
  visible.value = true
  await nextTick()
  expect(host.innerHTML).toBe('')
  expect(cleanup).toHaveBeenCalledTimes(1)
})

it('keeps one live text node per direct read and projected row across scalar formats', async () => {
  const label = signal<string | number | bigint>('')
  const items = [{ id: 1, label }]
  render(() => (
    <section>
      <b>{label.value}</b>
      <For each={items} by={(item) => item.id}>
        {(row) => <i>{row().label.value}</i>}
      </For>
    </section>
  ))
  const nodes = [find('b'), find('i')]
  const text = nodes.map((node) => node.firstChild)
  for (const value of [-0, Number.NaN, Infinity, -Infinity, 9007199254740993n, 'A', 'B', '']) {
    label.value = value
    await nextTick()
    nodes.forEach((node, index) => {
      expect(node.childNodes).toHaveLength(1)
      expect(node.firstChild).toBe(text[index])
      expect(node.textContent).toBe(String(value))
    })
  }
})
