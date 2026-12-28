import { afterEach, expect, it, vi } from 'vitest'
import { mount, nextTick, signal } from 'bingox'
import { createForm, defineBinding, queryParam, smartInput } from 'bingox/forms'
import { element as claim, hydrate } from 'bingox/hydrate'
import { element as server, renderToString } from 'bingox/server'
import { compile } from '@bingox/compiler'

function input(node: HTMLInputElement, text: string) {
  node.value = text
  node.dispatchEvent(new Event('input', { bubbles: true }))
}
afterEach(() => {
  document.body.replaceChildren()
  history.replaceState(null, '', '/')
  vi.useRealTimers()
})

it('keeps partial input, checks ranges, formats integer cents and accepts a local codec', async () => {
  const percent = defineBinding({
    format: (value: number) => String(value * 100) + '%',
    parse: (text: string) => parseFloat(text) / 100,
  })
  function App() {
    let amount = 1205
    let quantity = 1
    let rate = 0.5
    return (
      <section>
        <input bind:money={amount} currency="USD" />
        <input bind:number={quantity} min="1" max="8" />
        <input bind:percent={rate} />
        <output>
          {amount}/{quantity}/{rate}
        </output>
      </section>
    )
  }
  const host = document.createElement('div')
  document.body.append(host)
  const stop = mount(App, host)
  const [money, qty, pct] = host.querySelectorAll('input')
  const output = host.querySelector('output')!
  expect(money.value).toBe('$12.05')
  expect(money.hasAttribute('currency')).toBe(false)
  money.focus()
  expect(money.value).toBe('12.05')
  input(money, '15.')
  input(qty, '9')
  await nextTick()
  expect(money.value).toBe('15.')
  expect(qty.validity.customError).toBe(true)
  expect(output.textContent).toBe('1205/1/0.5')
  input(money, '19.99')
  input(qty, '3')
  input(pct, '85')
  await nextTick()
  expect(output.textContent).toBe('1999/3/0.85')
  money.blur()
  expect(money.value).toBe('$19.99')
  expect(qty.validity.valid).toBe(true)
  pct.dispatchEvent(new Event('blur'))
  expect(pct.value).toBe('85%')
  stop()
})

it('debounces committed text, cancels stale timers on teardown and respects IME composition', async () => {
  vi.useFakeTimers()
  const changed = vi.fn()
  function Search() {
    let term = ''
    return (
      <div>
        <input bind:value={term} debounce={300} />
        <output>{changed(term)}</output>
      </div>
    )
  }
  const host = document.createElement('div')
  const stop = mount(Search, host)
  const field = host.querySelector('input')!
  field.dispatchEvent(new Event('compositionstart'))
  input(field, 'a')
  vi.advanceTimersByTime(350)
  await nextTick()
  expect(changed).toHaveBeenCalledTimes(1)
  field.dispatchEvent(new Event('compositionend'))
  input(field, 'ab')
  vi.advanceTimersByTime(299)
  await nextTick()
  expect(changed).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1)
  await nextTick()
  expect(changed).toHaveBeenLastCalledWith('ab')
  input(field, 'abc')
  stop()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['/list?x=1&p=3#anchor', '/app#/list?x=1&p=3'])(
  'synchronizes URL fields for %s',
  async (url) => {
    history.replaceState({ app: 'ok' }, '', url)
    function Filters() {
      let page = queryParam('p', 1)
      let other = queryParam('p', 1)
      return (
        <button onClick={() => page++}>
          {page}/{other}
        </button>
      )
    }
    const host = document.createElement('div')
    const stop = mount(Filters, host)
    expect(host.textContent).toBe('3/3')
    host.querySelector('button')!.click()
    await nextTick()
    expect(host.textContent).toBe('4/4')
    expect(location.href).toContain(url.replace('p=3', 'p=4'))
    expect(history.state).toEqual({ app: 'ok' })
    history.replaceState(null, '', url.replace('p=3', 'p=bad'))
    window.dispatchEvent(new Event('popstate'))
    await nextTick()
    expect(host.textContent).toBe('1/1')
    stop()
  },
)

it('rejects ambiguous models, unsupported controls and unknown codecs', () => {
  for (const tag of [
    'input bind:money={n} bind:value={n}',
    'input type="file" bind:number={n}',
    'input bind:missing={n}',
    'div bind:money={n}',
  ])
    expect(() => compile('function App(){let n=0;return <' + tag + '/>}')).toThrow()
})
it('drops delayed edits after changing records, including equal values and synchronous blur', async () => {
  vi.useFakeTimers()
  function Editor() {
    'use bingox'
    let index = 0
    let rows = [{ text: 'same' }, { text: 'same' }]
    return (
      <section>
        <input bind:value={rows[index].text} debounce={50} />
        <button onClick={() => (index = 1 - index)}>Switch</button>
        <output>
          {rows[0].text}/{rows[1].text}
        </output>
      </section>
    )
  }
  const host = document.createElement('div')
  const stop = mount(Editor, host)
  const field = host.querySelector('input')!
  for (const blur of [true, false]) {
    input(field, 'draft')
    host.querySelector('button')!.click()
    if (blur) field.dispatchEvent(new Event('blur'))
    await nextTick()
    vi.advanceTimersByTime(100)
    await nextTick()
    expect(host.querySelector('output')!.textContent).toBe('same/same')
    expect(field.value).toBe('same')
  }
  stop()
})

it('does not commit a URL field to a different record after navigation', async () => {
  history.replaceState(null, '', '/first?q=same')
  function Editor() {
    let term = queryParam('q', '')
    return <input bind:committed={term} />
  }
  const host = document.createElement('div')
  const stop = mount(Editor, host)
  try {
    const field = host.querySelector('input')!
    field.dispatchEvent(new CompositionEvent('compositionstart'))
    field.value = 'draft'
    history.replaceState(null, '', '/second?q=same')
    window.dispatchEvent(new Event('popstate'))
    field.dispatchEvent(new CompositionEvent('compositionend'))
    input(field, 'draft')
    await nextTick()
    expect(field.value).toBe('same')
    expect(location.search).toBe('?q=same')
  } finally {
    stop()
  }
})

it('round-trips exact minor units at the safe integer boundary', async () => {
  function Price() {
    let cents = 9007199254740990
    return (
      <section>
        <input bind:money={cents} />
        <output>{cents}</output>
      </section>
    )
  }
  const host = document.createElement('div')
  document.body.append(host)
  const stop = mount(Price, host)
  const field = host.querySelector('input')!
  expect(field.value).toBe('$90,071,992,547,409.90')
  field.focus()
  expect(field.value).toBe('90071992547409.90')
  input(field, '-90071992547409.90')
  field.blur()
  await nextTick()
  expect(field.value).toBe('-$90,071,992,547,409.90')
  expect(host.querySelector('output')!.textContent).toBe('-9007199254740990')
  stop()
})

it('rejects password binding to explicit storage or query state at compile time', () => {
  for (const code of [
    "import {remember} from 'bingox/memory'; function Login(){ let secret=remember('');return <input type='password' bind:value={secret}/>}",
    "import {queryParam as param} from 'bingox/forms'; function Login(){ let secret=param('p','');return <input type='PASSWORD' bind:value={secret}/>}",
    "import {remember} from 'bingox/memory'; function Login(){ let form=remember({p:''});return <input type={'password'} bind:value={form.p}/>}",
  ])
    expect(() => compile(code)).toThrow(/password/i)
})
it('handles throwing codecs and rejects unsafe integers without changing the last valid data', async () => {
  const json = defineBinding({
    format: (n: number) => String(n),
    parse: (text: string): number => JSON.parse(text),
  })
  function Editor() {
    let n = 2
    let other = 3
    return (
      <section>
        <input bind:json={n} />
        <input bind:number={other} />
        <output>
          {n}/{other}
        </output>
      </section>
    )
  }
  const host = document.createElement('div')
  const stop = mount(Editor, host)
  const [a, b] = host.querySelectorAll('input')
  input(a, '{')
  input(b, '9007199254740993')
  await nextTick()
  expect(a.validity.customError && b.validity.customError).toBe(true)
  expect(host.querySelector('output')!.textContent).toBe('2/3')
  input(a, '4')
  input(b, '5')
  await nextTick()
  expect(a.validity.valid && b.validity.valid).toBe(true)
  expect(host.querySelector('output')!.textContent).toBe('4/5')
  stop()
})

it('clears an invalid parameter when assigning the default and preserves unrelated URL data', () => {
  history.replaceState(null, '', '/?p=bad&other=kept#test')
  function Page() {
    let page = queryParam('p', 1)
    return <button onClick={() => (page = 1)}>{page}</button>
  }
  const host = document.createElement('div')
  const stop = mount(Page, host)
  host.querySelector('button')!.click()
  expect(location.search + location.hash).toBe('?other=kept#test')
  stop()
})

it('excludes a directly bound password from debug tracing and hot restoration', () => {
  const source =
    'export default function Login(){let secret="";return <input type="password" bind:value={secret}/>}'
  const { code } = compile(source, { debug: true, hot: true })
  expect(code).toContain('_bg_signal("")')
  expect(code).not.toContain('Login:secret')
  expect(code).not.toContain('restore(')
})
it('creates a routable root hash when a hash field is edited before the first navigation', () => {
  history.replaceState(null, '', '/app')
  function Filters() {
    let term = queryParam('q', '', { mode: 'hash' })
    return <button onClick={() => (term = 'a+b')}>Apply</button>
  }
  const host = document.createElement('div')
  const stop = mount(Filters, host)
  host.querySelector('button')!.click()
  expect(location.hash).toBe('#/?q=a%2Bb')
  stop()
})

it('validates drafts immediately and flushes only the submitting form before handlers', async () => {
  vi.useFakeTimers()
  const saved = vi.fn()
  function Editor() {
    let units = 2
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault()
          saved(units)
        }}
      >
        <input bind:number={units} min="1" max="3" step="0.25" debounce={200} />
        <output>{units}</output>
      </form>
    )
  }
  const host = document.createElement('section')
  const stop = mount(
    () => (
      <div>
        <Editor />
        <Editor />
      </div>
    ),
    host,
  )
  const [first, second] = host.querySelectorAll('input')
  const [a, b] = host.querySelectorAll('form')
  for (const invalid of ['2.', '1.1', '0', '3.25', 'abc']) {
    input(first, invalid)
    expect(first.validity.customError).toBe(true)
    expect(a.checkValidity()).toBe(false)
  }
  input(first, '1.25')
  input(second, '2.75')
  expect(a.checkValidity()).toBe(true)
  await nextTick()
  expect(a.querySelector('output')!.textContent).toBe('2')
  a.requestSubmit()
  expect(saved).toHaveBeenCalledWith(1.25)
  await nextTick()
  expect(a.querySelector('output')!.textContent).toBe('1.25')
  expect(b.querySelector('output')!.textContent).toBe('2')
  expect(vi.getTimerCount()).toBe(1)
  stop()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['explicit', 'implicit'])(
  'blocks submit handlers during %s composition and flushes the next valid submit',
  (mode) => {
    vi.useFakeTimers()
    const saved = vi.fn()
    const note = signal('original')
    const host = document.createElement('div')
    const stop = mount(
      () => (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            saved(note.value)
          }}
        >
          <input bind:value={note.value} debounce={100} />
        </form>
      ),
      host,
    )
    const field = host.querySelector('input')!
    const form = field.form!
    if (mode === 'explicit') field.dispatchEvent(new CompositionEvent('compositionstart'))
    field.value = 'caf'
    field.dispatchEvent(new InputEvent('input', { isComposing: true }))
    const attempt = new SubmitEvent('submit', { bubbles: true, cancelable: true })
    expect(form.dispatchEvent(attempt)).toBe(false)
    expect(saved).not.toHaveBeenCalled()
    expect(note.value).toBe('original')
    expect(field.value).toBe('caf')

    field.value = 'café'
    if (mode === 'explicit') field.dispatchEvent(new CompositionEvent('compositionend'))
    field.dispatchEvent(new InputEvent('input'))
    form.requestSubmit()
    expect(saved.mock.calls).toEqual([['café']])
    expect(vi.getTimerCount()).toBe(0)
    stop()
  },
)

it('commits a mobile composition when compositionend has no trailing input event', async () => {
  const note = signal('saved')
  const host = document.createElement('div')
  const stop = mount(() => <input bind:value={note.value} debounce={0} />, host)
  const field = host.querySelector('input')!
  field.focus()
  field.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
  field.value = 'kana'
  field.dispatchEvent(new InputEvent('input', { isComposing: true, data: 'kana' }))
  expect(note.value).toBe('saved')
  field.dispatchEvent(new CompositionEvent('compositionend', { data: 'kana' }))
  await nextTick()
  expect(note.value).toBe('kana')
  expect(field.value).toBe('kana')
  stop()
})

it.each(['explicit', 'pre-hydration'])(
  'keeps the original deadline when composition ends twice (%s)',
  (mode) => {
    vi.useFakeTimers()
    const first = { name: 'old' }
    const row = signal(first)
    const host = document.createElement('div')
    document.body.append(host)
    const props = (ssr: boolean) =>
      smartInput(
        { 'bind:value': () => [row.value, 'name'], debounce: () => 50 },
        'value',
        null,
        ssr,
      )
    host.innerHTML = renderToString(() => server('input', props(true), []))
    const field = host.querySelector('input')!
    field.focus()
    const start = () => field.dispatchEvent(new CompositionEvent('compositionstart'))
    const data = '\u6f22'
    const end = () => field.dispatchEvent(new CompositionEvent('compositionend', { data }))
    if (mode === 'pre-hydration') start()
    const stop = hydrate(() => claim('input', props(false), []), host)
    try {
      expect(document.activeElement).toBe(field)
      if (mode === 'explicit') start()
      field.value = 'kan'
      field.dispatchEvent(new InputEvent('input', { isComposing: true }))
      field.value = data
      if (mode === 'explicit') end()
      else
        field.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition', data }))
      vi.advanceTimersByTime(30)
      end()
      vi.advanceTimersByTime(19)
      expect([field.value, first.name]).toEqual([data, 'old'])
      vi.advanceTimersByTime(1)
      expect([field.value, first.name]).toEqual([data, data])
      start()
      field.value = 'stale'
      end()
      row.value = { name: data }
      end()
      vi.advanceTimersByTime(50)
      expect([field.value, first.name, row.value.name]).toEqual([data, data, data])
    } finally {
      stop()
    }
  },
)

it.each([
  ['move', false],
  ['move', true],
  ['return', false],
  ['return', true],
] as const)(
  'preserves a currency edit across a focus %s during capture (beforeinput=%s)',
  (action, prepare) => {
    vi.useFakeTimers()
    const host = document.body.appendChild(document.createElement('div'))
    const cents = signal(1205)
    const stop = mount(() => <input bind:money={cents.value} debounce={80} />, host)
    try {
      const field = host.querySelector('input')!
      field.focus()
      const edit = { bubbles: true, inputType: 'deleteContentBackward' }
      if (prepare) field.dispatchEvent(new InputEvent('beforeinput', edit))
      window.addEventListener(
        'input',
        () => {
          field.blur()
          if (action === 'return') field.focus()
        },
        { capture: true, once: true },
      )
      field.setRangeText('', 0, 1)
      field.dispatchEvent(new InputEvent('input', edit))
      vi.advanceTimersByTime(100)
      expect([field.value, cents.value]).toEqual([action === 'return' ? '2.05' : '$2.05', 205])
    } finally {
      stop()
    }
  },
)

it.each(['form', 'window'])(
  'keeps same-digit money edits valid on %s capture blur after a missing echo',
  (where) => {
    vi.useFakeTimers()
    const host = document.body.appendChild(document.createElement('div'))
    const cents = signal(1205)
    const stop = mount(
      () => (
        <form>
          <input name="price" bind:money={cents.value} debounce={80} />
        </form>
      ),
      host,
    )
    try {
      const field = host.querySelector('input')!
      const form = field.form!
      const submitted = vi.fn()
      form.addEventListener('submit', (event) => {
        event.preventDefault()
        submitted(cents.value, new FormData(form).get('price'))
      })
      field.focus()
      field.dispatchEvent(new CompositionEvent('compositionstart'))
      field.value = '23.45'
      field.dispatchEvent(new InputEvent('input', { isComposing: true }))
      field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
      vi.advanceTimersByTime(80)
      expect(cents.value).toBe(2345)
      const outer = where === 'window' ? window : form
      outer.addEventListener('input', () => field.blur(), { capture: true, once: true })
      field.setRangeText('2', 0, 1)
      field.dispatchEvent(
        new InputEvent('input', { inputType: 'insertText', bubbles: true, data: '2' }),
      )
      vi.advanceTimersByTime(80)
      form.requestSubmit()
      expect(submitted.mock.calls).toEqual([[2345, '$23.45']])
      expect(field.validity.customError).toBe(false)
    } finally {
      stop()
    }
  },
)

it.each([true, false])(
  'accepts a money edit without beforeinput immediately after refocus (composition=%s)',
  async (compose) => {
    vi.useFakeTimers()
    const host = document.body.appendChild(document.createElement('div'))
    const first = { price: 2345 }
    const second = { price: 3456 }
    const row = signal(first)
    const stop = mount(() => <input bind:money={row.value.price} debounce={80} />, host)
    try {
      const field = host.querySelector('input')!
      field.focus()
      if (compose) {
        field.dispatchEvent(new CompositionEvent('compositionstart'))
        field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
        vi.advanceTimersByTime(80)
      }
      field.blur()
      row.value = second
      field.focus()
      expect(field.value).toBe('34.56')
      field.setRangeText('56.78')
      field.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: '56.78' }))
      await nextTick()
      expect([first.price, second.price, field.value]).toEqual([2345, 3456, '56.78'])
      vi.advanceTimersByTime(80)
      expect([first.price, second.price, field.value]).toEqual([2345, 5678, '56.78'])
    } finally {
      stop()
    }
  },
)

it('keeps formatted money valid when compositionend triggers blur before the input echo', () => {
  vi.useFakeTimers()
  const cents = signal(250)
  const host = document.createElement('div')
  document.body.append(host)
  const stop = mount(() => <input bind:money={cents.value} debounce={100} />, host)
  const field = host.querySelector('input')!
  field.addEventListener('compositionend', () => field.blur(), { once: true })
  field.focus()
  field.dispatchEvent(new CompositionEvent('compositionstart'))
  field.value = '3.75'
  field.dispatchEvent(new InputEvent('input', { isComposing: true }))
  field.dispatchEvent(new CompositionEvent('compositionend'))
  expect(cents.value).toBe(375)
  expect(field.value).toBe('$3.75')
  field.dispatchEvent(new InputEvent('input'))
  expect(field.validity.customError).toBe(false)
  expect(field.value).toBe('$3.75')
  vi.advanceTimersByTime(1)
  expect(vi.getTimerCount()).toBe(0)
  field.focus()
  input(field, '4.25')
  field.blur()
  expect(cents.value).toBe(425)
  expect(field.value).toBe('$4.25')
  stop()
})

it('flushes money when composition ends after blur and ignores the trailing input echo', async () => {
  vi.useFakeTimers()
  function Invoice() {
    let cents = 250
    return (
      <section>
        <input bind:money={cents} debounce={100} />
        <output>{cents}</output>
      </section>
    )
  }
  const host = document.createElement('section')
  document.body.append(host)
  const stop = mount(Invoice, host)
  const field = host.querySelector('input')!
  field.focus()
  field.dispatchEvent(new CompositionEvent('compositionstart'))
  input(field, '3.')
  field.blur()
  expect(field.value).toBe('3.')
  field.value = '3.75'
  field.dispatchEvent(new CompositionEvent('compositionend'))
  field.dispatchEvent(new InputEvent('input'))
  await nextTick()
  expect(host.textContent).toBe('375')
  expect(field.value).toBe('$3.75')
  expect(field.validity.customError).toBe(false)
  // Let the DOM dispatch queued selection events without advancing the debounce.
  vi.advanceTimersByTime(1)
  expect(vi.getTimerCount()).toBe(0)
  stop()
})

it('cancels a pending write when compositionstart was missed and a different key becomes active', async () => {
  vi.useFakeTimers()
  function Editor() {
    'use bingox'
    let key = 'one'
    let record: Record<string, string> = { one: 'same', two: 'same' }
    return (
      <section>
        <input bind:value={record[key]} debounce={50} />
        <button onClick={() => (key = 'two')}>Switch</button>
        <output>
          {record.one}/{record.two}
        </output>
      </section>
    )
  }
  const host = document.createElement('div')
  const stop = mount(Editor, host)
  const field = host.querySelector('input')!
  input(field, 'before IME')
  field.value = 'unfinished'
  field.dispatchEvent(new InputEvent('input', { isComposing: true }))
  vi.advanceTimersByTime(100)
  await nextTick()
  expect(host.querySelector('output')!.textContent).toBe('same/same')
  host.querySelector('button')!.click()
  await nextTick()
  expect(field.value).toBe('unfinished')
  field.dispatchEvent(new CompositionEvent('compositionend'))
  expect(field.value).toBe('same')
  expect(vi.getTimerCount()).toBe(0)
  stop()
})

it.each(['same', 'different'])(
  'drops a trailing IME echo after switching to %s text',
  async (value) => {
    vi.useFakeTimers()
    const host = document.createElement('div')
    const a = { text: 'same' }
    const b = { text: value }
    const row = signal(a)
    const stop = mount(() => <input bind:value={row.value.text} debounce={30} />, host)
    try {
      const field = host.querySelector('input')!
      field.dispatchEvent(new CompositionEvent('compositionstart'))
      field.value = 'draft'
      field.dispatchEvent(new InputEvent('input', { isComposing: true }))
      row.value = b
      await nextTick()
      field.dispatchEvent(new CompositionEvent('compositionend'))
      expect(field.value).toBe(value)
      field.value = value === 'same' ? 'draft' : '\u6f22'
      field.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition' }))
      vi.advanceTimersByTime(60)
      expect(field.value).toBe(value)
      expect([a.text, b.text]).toEqual(['same', value])
      input(field, 'fresh')
      vi.advanceTimersByTime(60)
      expect(b.text).toBe('fresh')
    } finally {
      stop()
    }
  },
)

it('keeps an edited draft on focus and parses a debounced custom value only once', async () => {
  vi.useFakeTimers()
  const parse = vi.fn((text: string) => {
    if (!/^\d+$/.test(text)) throw new Error('Not a quantity')
    return Number(text)
  })
  const length = defineBinding({
    format: (value: number) => value + ' cm',
    edit: String,
    parse,
  })
  function App() {
    let width = 3
    return (
      <section>
        <input bind:length={width} debounce={20} />
        <output>{width}</output>
      </section>
    )
  }
  const host = document.createElement('div')
  document.body.append(host)
  const stop = mount(App, host)
  const node = host.querySelector('input')!
  input(node, 'bad')
  expect(node.validity.customError).toBe(true)
  input(node, '41')
  node.focus()
  expect(node.value).toBe('41')
  node.blur()
  vi.advanceTimersByTime(100)
  await nextTick()
  expect(parse.mock.calls).toEqual([['bad'], ['41']])
  expect(node.value).toBe('41 cm')
  expect(host.textContent).toBe('41')
  stop()
})

it.each([
  ['JPY', 123, '123', '123.1', '124', 124],
  ['KWD', -5, '-0.005', '0.0125', '0.012', 12],
] as const)(
  'honors %s minor unit precision and retains invalid drafts on blur',
  async (currency, initial, decimal, invalid, valid, result) => {
    const host = document.createElement('div')
    document.body.append(host)
    const amount = signal<number>(initial)
    const stop = mount(() => <input bind:money={amount.value} currency={currency} />, host)
    const field = host.querySelector('input')!
    field.focus()
    expect(field.value).toBe(decimal)
    input(field, invalid)
    field.blur()
    expect(field.value).toBe(invalid)
    expect(field.validity.customError).toBe(true)
    expect(amount.value).toBe(initial)
    field.focus()
    expect(field.value).toBe(invalid)
    input(field, valid)
    field.blur()
    await nextTick()
    expect(field.value).toBe(
      new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(Number(valid)),
    )
    expect(amount.value).toBe(result)
    stop()
  },
)

it.each([
  ['19.', 105, true],
  ['19.75', 1975, false],
] as const)(
  'adopts the pre-hydration money draft %s on the original input',
  async (draft, value, invalid) => {
    const cents = signal(105)
    const props = (ssr: boolean) =>
      smartInput({ 'bind:money': cents, debounce: () => 150 }, 'money', null, ssr)
    const host = document.createElement('div')
    host.innerHTML = renderToString(() => server('input', props(true), []))
    const original = host.querySelector('input')!
    expect(original.value).toBe('$1.05')
    original.value = draft
    const stop = hydrate(() => claim('input', props(false), []), host)
    expect(host.firstChild).toBe(original)
    expect(cents.value).toBe(value)
    expect(original.value).toBe(draft)
    expect(original.validity.customError).toBe(invalid)
    cents.value = 312
    await nextTick()
    expect(original.value).toBe('$3.12')
    expect(original.validity.customError).toBe(false)
    stop()
  },
)

it('validates initial and external values against reactive limits in model units', async () => {
  const value = signal(9)
  const min = signal(1)
  const max = signal(5)
  const step = signal(1)
  const host = document.createElement('div')
  const stop = mount(
    () => (
      <form>
        <input bind:number={value.value} min={min.value} max={max.value} step={step.value} />
        <input bind:money={value.value} min={min.value} max={max.value} step={step.value} />
      </form>
    ),
    host,
  )
  const fields = host.querySelectorAll('input')
  const valid = (expected: boolean) =>
    expect(Array.from(fields, (node) => node.checkValidity())).toEqual([expected, expected])
  valid(false)
  value.value = 3
  await nextTick()
  valid(true)
  min.value = 4
  await nextTick()
  valid(false)
  min.value = 2
  await nextTick()
  valid(true)
  step.value = 2
  await nextTick()
  valid(false)
  min.value = 1
  await nextTick()
  valid(true)
  value.value = 9
  await nextTick()
  valid(false)
  max.value = 9
  await nextTick()
  valid(true)
  expect(fields[1].value).toBe('$0.09')
  stop()
})

it('revalidates a pre-hydration draft and flushes a newly allowed amount on submit', async () => {
  vi.useFakeTimers()
  const cents = signal(3)
  const max = signal(5)
  const props = (ssr: boolean) =>
    smartInput(
      { 'bind:money': cents, max: () => max.value, debounce: () => 50 },
      'money',
      null,
      ssr,
    )
  const form = document.createElement('form')
  document.body.append(form)
  form.innerHTML = renderToString(() => server('input', props(true), []))
  const field = form.querySelector('input')!
  field.focus()
  field.value = '0.09'
  const stop = hydrate(() => claim('input', props(false), []), form)
  expect(form.checkValidity()).toBe(false)
  expect(cents.value).toBe(3)
  max.value = 10
  await nextTick()
  expect(form.checkValidity()).toBe(true)
  expect(cents.value).toBe(3)
  const saved: number[] = []
  form.onsubmit = (event) => {
    event.preventDefault()
    saved.push(cents.value)
  }
  form.requestSubmit()
  expect(saved).toEqual([9])
  input(field, '0.')
  max.value = 20
  await nextTick()
  vi.advanceTimersByTime(50)
  expect(field.value).toBe('0.')
  expect(form.checkValidity()).toBe(false)
  expect(cents.value).toBe(9)
  stop()
})

it('drops a debounced write if the range or model changed before flush', async () => {
  vi.useFakeTimers()
  const units = signal(3)
  const max = signal(10)
  const host = document.createElement('div')
  const stop = mount(() => <input bind:number={units.value} max={max.value} debounce={50} />, host)
  const node = host.querySelector('input')!
  input(node, '9')
  max.value = 5
  await nextTick()
  expect(node.checkValidity()).toBe(false)
  vi.advanceTimersByTime(50)
  expect(units.value).toBe(3)
  expect(node.validity.customError).toBe(true)
  input(node, '4')
  units.value = 1
  node.dispatchEvent(new Event('blur'))
  vi.advanceTimersByTime(50)
  await nextTick()
  expect(units.value).toBe(1)
  expect(node.value).toBe('1')
  expect(node.validity.customError).toBe(false)
  stop()
})

it.each([0, 50])('does not write after a codec unmounts its owner with a delay of %i', (delay) => {
  vi.useFakeTimers()
  const value = signal(4)
  const host = document.createElement('div')
  const measure = defineBinding({
    format: String,
    parse(text: string) {
      stop()
      return Number(text)
    },
  })
  const stop = mount(() => <input bind:measure={value.value} debounce={delay} />, host)
  input(host.querySelector('input')!, '6')
  expect(vi.getTimerCount()).toBe(0)
  expect(value.value).toBe(4)
})

it('recovers on refocus after an interrupted composition with no end event', () => {
  vi.useFakeTimers()
  const draft = signal('saved')
  const saved = vi.fn()
  const host = document.createElement('div')
  document.body.append(host)
  const stop = mount(
    () => (
      <form
        onSubmit={(event) => {
          event.preventDefault()
          saved(draft.value)
        }}
      >
        <input bind:value={draft.value} debounce={100} />
      </form>
    ),
    host,
  )
  const field = host.querySelector('input')!
  field.focus()
  field.dispatchEvent(new CompositionEvent('compositionstart'))
  input(field, 'unfinished')
  field.blur()
  field.form!.requestSubmit()
  expect(saved).not.toHaveBeenCalled()
  expect(draft.value).toBe('saved')
  field.focus()
  expect(field.value).toBe('saved')
  input(field, 'fresh')
  field.form!.requestSubmit()
  expect(saved.mock.calls).toEqual([['fresh']])
  stop()
})

it('follows a focused smart input when its form owner changes during composition or debounce', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const save = vi.fn()
  const target = signal('first')
  const text = signal('old')
  const submit = (e: SubmitEvent) => {
    e.preventDefault()
    save((e.target as Element).id, text.value)
  }
  const stop = mount(
    () => (
      <section>
        <form id="first" onSubmit={submit} />
        <form id="second" onSubmit={submit} />
        <input form={target.value} bind:value={text.value} debounce={60000} />
      </section>
    ),
    host,
  )
  try {
    const input = host.querySelector('input')!
    const first = host.querySelector('form')!
    input.focus()
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    input.value = 'draft'
    input.dispatchEvent(new InputEvent('input', { isComposing: true }))
    target.value = 'second'
    await nextTick()
    expect(input.form?.id).toBe('second')
    input.form!.requestSubmit()
    expect(save).not.toHaveBeenCalled()
    first.requestSubmit()
    expect(save.mock.calls).toEqual([['first', 'old']])
    input.value = 'ready'
    input.dispatchEvent(new CompositionEvent('compositionend'))
    target.value = 'first'
    await nextTick()
    first.requestSubmit()
    expect(save.mock.calls).toEqual([
      ['first', 'old'],
      ['first', 'ready'],
    ])
  } finally {
    stop()
  }
})

it.each([true, false])(
  'settles a delayed maximum before saving dependent amounts (limit first %s)',
  (first) => {
    vi.useFakeTimers()
    const cap = signal(10)
    const units = signal(9)
    const saved = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    function Editor() {
      const limit = <input name="limit" bind:number={cap.value} debounce={60000} />
      const quantity = <input name="quantity" bind:number={units.value} max={cap.value} />
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            saved(units.value, cap.value)
          }}
        >
          {first ? limit : quantity}
          {first ? quantity : limit}
          <input name="price" bind:money={units.value} max={cap.value} />
        </form>
      )
    }
    const stop = mount(Editor, host)
    try {
      const form = host.querySelector('form')!
      input(form.querySelector('[name=limit]')!, '5')
      form.requestSubmit()
      expect(saved).not.toHaveBeenCalled()
      expect(form.querySelector<HTMLInputElement>('[name=quantity]')!.checkValidity()).toBe(false)
      expect(form.querySelector<HTMLInputElement>('[name=price]')!.checkValidity()).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      stop()
    }
  },
)

it.each([1, -1])(
  'checks safe integers consistently on mount, assignment and input (%i)',
  async (sign) => {
    const safe = sign * Number.MAX_SAFE_INTEGER
    const unsafe = sign * (Number.MAX_SAFE_INTEGER + 1)
    const units = signal(unsafe)
    const host = document.createElement('div')
    const stop = mount(() => <input bind:number={units.value} />, host)
    try {
      const node = host.querySelector('input')!
      expect(node.checkValidity()).toBe(false)
      units.value = safe
      await nextTick()
      expect(node.checkValidity()).toBe(true)
      units.value = unsafe
      await nextTick()
      expect(node.checkValidity()).toBe(false)
      input(node, '1.5')
      expect(units.value).toBe(1.5)
      expect(node.checkValidity()).toBe(true)
      input(node, String(unsafe))
      expect(node.checkValidity()).toBe(false)
      expect(units.value).toBe(1.5)
    } finally {
      stop()
    }
  },
)

it('keeps pending draft submissions working with native validation opt-outs', () => {
  const save = vi.fn()
  const note = signal('base')
  const host = document.createElement('div')
  document.body.append(host)
  const stop = mount(
    () => (
      <form
        novalidate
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
    form.requestSubmit()
    input(field, 'first')
    form.requestSubmit()
    form.noValidate = false
    input(field, 'second')
    // jsdom checks validity before consulting a submitter. The browser smoke
    // test also exercises requestSubmit(button) with a real draft button.
    form.dispatchEvent(
      new SubmitEvent('submit', {
        bubbles: true,
        cancelable: true,
        submitter: host.querySelector('button')!,
      }),
    )
    expect(save.mock.calls).toEqual([['base'], ['first'], ['second']])
  } finally {
    stop()
  }
})

it.each(['receiver', 'property', 'query'])(
  'keeps delayed composition with its original %s through a listener and a flush',
  async (target) => {
    vi.useFakeTimers()
    for (const echo of ['plain', 'marked', 'converted']) {
      history.replaceState(null, '', '/first?q=same')
      const first = { a: 'same', b: 'same' }
      const second = { ...first }
      const row = signal(first)
      const key = signal<keyof typeof first>('a')
      function switchOwner() {
        if (target === 'receiver') row.value = second
        else if (target === 'property') key.value = 'b'
        else {
          history.replaceState(null, '', '/second?q=same')
          window.dispatchEvent(new Event('popstate'))
        }
      }
      function Editor() {
        let term = queryParam('q', '')
        if (target === 'query')
          return <input bind:value={term} debounce={20} onCompositionEnd={switchOwner} />
        return (
          <input bind:value={row.value[key.value]} debounce={20} onCompositionEnd={switchOwner} />
        )
      }
      const host = document.createElement('div')
      const stop = mount(Editor, host)
      const read = () =>
        target === 'query' ? location.pathname + location.search : row.value[key.value]
      try {
        const node = host.querySelector('input')!
        node.dispatchEvent(new CompositionEvent('compositionstart'))
        node.value = 'kan'
        node.dispatchEvent(new InputEvent('input', { isComposing: true }))
        const data = echo === 'plain' ? 'kan' : '\u6f22'
        node.dispatchEvent(new CompositionEvent('compositionend', { data }))
        await nextTick()
        expect(node.value).toBe('same')
        node.value = data
        const inputType = echo === 'marked' ? 'insertFromComposition' : ''
        node.dispatchEvent(new InputEvent('input', { data, inputType }))
        vi.advanceTimersByTime(30)
        expect(read()).toBe(target === 'query' ? '/second?q=same' : 'same')
        expect(node.value).toBe('same')
        input(node, 'fresh')
        vi.advanceTimersByTime(30)
        expect(read()).toBe(target === 'query' ? '/second?q=fresh' : 'fresh')
        expect(first.a).toBe('same')
      } finally {
        stop()
      }
    }
  },
)

it.each(['committed', 'delayed'])(
  'protects a replacement on refocus and accepts a real %s edit before the flush',
  async (kind) => {
    vi.useFakeTimers()
    const row = signal({ name: 'old' })
    const host = document.createElement('div')
    document.body.append(host)
    const stop = mount(
      () =>
        kind === 'committed' ? (
          <input bind:committed={row.value.name} />
        ) : (
          <input bind:value={row.value.name} debounce={20} />
        ),
      host,
    )
    try {
      const field = host.querySelector('input')!
      field.focus()
      field.addEventListener('compositionend', () => {
        field.blur()
        row.value = { name: 'other' }
        field.focus()
      })
      for (const inputType of ['insertFromComposition', '', 'insertText']) {
        const data = 'kan'
        field.dispatchEvent(new CompositionEvent('compositionstart'))
        field.value = data
        field.dispatchEvent(new CompositionEvent('compositionend', { data }))
        const fresh = inputType === 'insertText'
        if (fresh) field.dispatchEvent(new InputEvent('beforeinput', { inputType, data }))
        else await nextTick()
        field.value = data
        field.dispatchEvent(new InputEvent('input', { inputType, data }))
        vi.advanceTimersByTime(20)
        expect([field.value, row.value.name]).toEqual(fresh ? [data, data] : ['other', 'other'])
      }
    } finally {
      stop()
    }
  },
)

it.each(['committed', 'delayed'])('accepts final conversions and fresh %s edits', async (kind) => {
  vi.useFakeTimers()
  const row = signal({ name: '' })
  const host = document.createElement('div')
  document.body.append(host)
  const stop = mount(
    () =>
      kind === 'committed' ? (
        <input bind:committed={row.value.name} />
      ) : (
        <input bind:value={row.value.name} debounce={20} />
      ),
    host,
  )
  try {
    const node = host.querySelector('input')!
    node.focus()
    function compose(data: string) {
      node.dispatchEvent(new CompositionEvent('compositionstart'))
      node.value = 'kan'
      node.dispatchEvent(new InputEvent('input', { isComposing: true }))
      node.dispatchEvent(new CompositionEvent('compositionend', { data }))
    }
    compose('\u6f22')
    await nextTick()
    node.value = '\u6f22'
    node.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition' }))
    vi.advanceTimersByTime(30)
    expect([node.value, row.value.name]).toEqual(['\u6f22', '\u6f22'])
    for (const refocus of [true, false]) {
      compose('kan')
      vi.advanceTimersByTime(30)
      if (refocus) node.blur()
      row.value = { name: '' }
      await nextTick()
      if (refocus) node.focus()
      node.value = 'kan'
      node.dispatchEvent(new InputEvent('input', { inputType: refocus ? '' : 'insertText' }))
      vi.advanceTimersByTime(30)
      expect([node.value, row.value.name]).toEqual(['kan', 'kan'])
    }
  } finally {
    stop()
  }
})

it.each(['committed', 'delayed'])(
  'recognizes either untyped %s echo after a repeated end reports the conversion',
  async (kind) => {
    vi.useFakeTimers()
    for (const echo of ['kan', '\u6f22']) {
      const row = signal({ name: 'old' })
      const host = document.createElement('div')
      const stop = mount(
        () =>
          kind === 'committed' ? (
            <input bind:committed={row.value.name} />
          ) : (
            <input bind:value={row.value.name} debounce={20} />
          ),
        host,
      )
      try {
        const field = host.querySelector('input')!
        field.dispatchEvent(new CompositionEvent('compositionstart'))
        field.value = 'kan'
        field.dispatchEvent(new CompositionEvent('compositionend', { data: 'kan' }))
        row.value = { name: 'replacement' }
        await nextTick()
        field.value = '\u6f22'
        field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
        field.value = echo
        field.dispatchEvent(new InputEvent('input', { data: echo }))
        vi.advanceTimersByTime(20)
        expect([field.value, row.value.name]).toEqual(['replacement', 'replacement'])
        field.value = echo
        field.dispatchEvent(new InputEvent('input', { data: echo, inputType: 'insertText' }))
        vi.advanceTimersByTime(20)
        expect(row.value.name).toBe(echo)
      } finally {
        stop()
      }
    }
  },
)

it.each(['committed', 'delayed'])(
  'accepts a new implicit %s session after reset and refocus but rejects a lone conversion',
  (kind) => {
    vi.useFakeTimers()
    const note = signal('saved')
    const state = createForm(
      () => ({ note: note.value }),
      (saved) => {
        note.value = saved.note
      },
    )
    const host = document.createElement('div')
    document.body.append(host)
    const stop = mount(
      () => (
        <form ref={state.ref}>
          {kind === 'committed' ? (
            <input name="note" bind:committed={note.value} />
          ) : (
            <input name="note" bind:value={note.value} debounce={20} />
          )}
        </form>
      ),
      host,
    )
    try {
      const field = host.querySelector('input')!
      field.focus()
      for (const fresh of [false, true]) {
        field.dispatchEvent(new CompositionEvent('compositionstart'))
        field.value = 'unfinished'
        field.blur()
        state.reset()
        field.focus()
        const inputType = 'insertCompositionText'
        if (fresh) {
          field.value = 'fr'
          field.dispatchEvent(new InputEvent('input', { inputType, isComposing: true }))
          expect(state.pending).toBe(true)
          expect(field.value).toBe('fr')
        }
        field.value = fresh ? 'fresh' : 'stale'
        field.dispatchEvent(new InputEvent('input', { inputType, data: field.value }))
        vi.advanceTimersByTime(20)
        const expected = fresh ? 'fresh' : 'saved'
        expect([note.value, field.value, state.pending]).toEqual([expected, expected, false])
      }
    } finally {
      stop()
    }
  },
)

it.each(['insertFromPaste', 'insertReplacementText', 'deleteContentBackward'])(
  'applies %s to a selected replacement before the delayed binding renders',
  (inputType) => {
    vi.useFakeTimers()
    const first = { name: 'old' }
    const row = signal(first)
    const host = document.createElement('div')
    const stop = mount(() => <input bind:value={row.value.name} debounce={20} />, host)
    try {
      const field = host.querySelector('input')!
      field.dispatchEvent(new CompositionEvent('compositionstart'))
      field.value = 'kan'
      field.dispatchEvent(new CompositionEvent('compositionend', { data: 'kan' }))
      row.value = { name: 'replacement' }
      field.select()
      field.dispatchEvent(new InputEvent('beforeinput', { inputType }))
      const expected = inputType === 'deleteContentBackward' ? '' : 'pasted'
      field.setRangeText(expected)
      field.dispatchEvent(new InputEvent('input', { inputType }))
      vi.advanceTimersByTime(19)
      expect(row.value.name).toBe('replacement')
      vi.advanceTimersByTime(1)
      expect([first.name, row.value.name, field.value]).toEqual(['old', expected, expected])
    } finally {
      stop()
    }
  },
)

it.each(['committed', 'delayed'])(
  'starts another %s composition on the new record before a render',
  (kind) => {
    vi.useFakeTimers()
    const row = signal({ name: 'old' })
    const host = document.createElement('div')
    const stop = mount(
      () =>
        kind === 'committed' ? (
          <input bind:committed={row.value.name} />
        ) : (
          <input bind:value={row.value.name} debounce={20} />
        ),
      host,
    )
    try {
      const field = host.querySelector('input')!
      for (const implicit of [false, true]) {
        field.dispatchEvent(new CompositionEvent('compositionstart'))
        field.value = 'previous draft'
        field.dispatchEvent(new CompositionEvent('compositionend', { data: field.value }))
        row.value = { name: 'replacement' }
        if (implicit) {
          field.value = 'new'
          field.dispatchEvent(new InputEvent('input', { isComposing: true }))
          field.dispatchEvent(new InputEvent('input'))
        } else {
          field.dispatchEvent(new CompositionEvent('compositionstart'))
          // Cancel without changing the field.
          field.dispatchEvent(new CompositionEvent('compositionend'))
        }
        vi.advanceTimersByTime(20)
        const expected = implicit ? 'new' : 'replacement'
        expect([row.value.name, field.value]).toEqual([expected, expected])
      }
    } finally {
      stop()
    }
  },
)

it.each(['receiver', 'property', 'query'])(
  'keeps the %s from beforeinput on an implicit delayed restart with no echo',
  async (target) => {
    vi.useFakeTimers()
    history.replaceState(null, '', '/first?q=old')
    const a = { left: 'old', right: 'other' }
    const row = signal(a)
    const key = signal<keyof typeof a>('left')
    const host = document.createElement('div')
    function Editor() {
      let term = queryParam('q', '')
      return target === 'query' ? (
        <input bind:value={term} debounce={20} />
      ) : (
        <input bind:value={row.value[key.value]} debounce={20} />
      )
    }
    const stop = mount(Editor, host)
    try {
      const field = host.querySelector('input')!
      field.dispatchEvent(new CompositionEvent('compositionstart'))
      field.value = 'kan'
      field.dispatchEvent(new CompositionEvent('compositionend', { data: 'kan' }))
      await nextTick()
      const edit = {
        bubbles: true,
        isComposing: true,
        inputType: 'insertCompositionText',
        data: 'X',
      }
      host.addEventListener(
        'input',
        () => {
          if (target === 'property') key.value = 'right'
          else if (target === 'receiver') row.value = { left: 'other', right: '' }
          else {
            history.replaceState(null, '', '/second?q=other')
            window.dispatchEvent(new Event('popstate'))
          }
        },
        { capture: true, once: true },
      )
      field.setSelectionRange(0, 1)
      field.dispatchEvent(new InputEvent('beforeinput', edit))
      field.setRangeText('X')
      expect(field.value).toBe('Xan')
      field.dispatchEvent(new InputEvent('input', edit))
      await nextTick()
      field.dispatchEvent(new InputEvent('input', { ...edit, isComposing: false }))
      vi.advanceTimersByTime(30)
      const read = () =>
        target === 'query' ? new URLSearchParams(location.search).get('q') : row.value[key.value]
      expect([a.left, read(), field.value]).toEqual(['old', 'other', 'other'])
      input(field, 'fresh')
      vi.advanceTimersByTime(20)
      expect(read()).toBe('fresh')
    } finally {
      stop()
    }
  },
)

it.each(['committed', 'delayed'])(
  'uses the new %s text and selection when the row switches in beforeinput capture',
  async (kind) => {
    vi.useFakeTimers()
    const first = { name: 'old' }
    const row = signal(first)
    const host = document.createElement('div')
    const stop = mount(
      () =>
        kind === 'committed' ? (
          <input bind:committed={row.value.name} />
        ) : (
          <input bind:value={row.value.name} debounce={20} />
        ),
      host,
    )
    try {
      const field = host.querySelector('input')!
      for (const composing of [false, true]) {
        const next = { name: 'other' }
        host.addEventListener('beforeinput', () => (row.value = next), {
          capture: true,
          once: true,
        })
        field.setSelectionRange(0, 1)
        const edit = {
          bubbles: true,
          data: 'X',
          inputType: composing ? 'insertCompositionText' : 'insertText',
          isComposing: composing,
        }
        field.dispatchEvent(new InputEvent('beforeinput', edit))
        field.setRangeText('X')
        field.dispatchEvent(new InputEvent('input', edit))
        await nextTick()
        if (composing) field.dispatchEvent(new InputEvent('input', { ...edit, isComposing: false }))
        vi.advanceTimersByTime(20)
        expect([first.name, next.name, field.value]).toEqual(['old', 'Xther', 'Xther'])
      }
    } finally {
      stop()
    }
  },
)
