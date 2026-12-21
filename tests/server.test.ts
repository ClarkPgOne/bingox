// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { compile } from '@bingox/compiler'
import { effect, flushSync, For, onCleanup, type ForProps } from 'bingox'
import {
  component,
  computed,
  element,
  fragment,
  listBlock,
  renderToString,
  renderToStream,
  signal,
} from 'bingox/server'
import bingo from '@bingox/vite-plugin'

describe('server snapshots', () => {
  it('escapes untrusted text and attributes exactly once across nested components', () => {
    const text = `<a title="it's">&`
    const escaped = '&lt;a title=&quot;it&#39;s&quot;&gt;&amp;'
    const label = (props: { text: string }) =>
      element('b', { title: () => props.text }, () => props.text)
    const output = renderToString(() =>
      fragment([
        null,
        true,
        false,
        undefined,
        [0, 42n, () => component(label, { text })],
        element('br', null, []),
        element('pre', null, ['\nstart']),
      ]),
    )
    expect(output).toBe(`042<b title="${escaped}">${escaped}</b><br><pre>\n\nstart</pre>`)
  })

  it('serializes style, boolean attributes and aliases without running handlers or refs', () => {
    const handler = vi.fn()
    const output = renderToString(() =>
      element(
        'label',
        {
          className: 'field',
          htmlFor: 'qty',
          hidden: true,
          inert: false,
          title: null,
          'data-valid': false,
          'aria-required': true,
          draggable: false,
          style: () => ({ fontSize: '12px', '--accentColor': 'a&b', color: null }),
          onClick: handler,
          ref: handler,
        },
        ['Quantity'],
      ),
    )
    expect(output).toBe(
      '<label class="field" for="qty" hidden data-valid="false" aria-required="true" draggable="false" style="font-size:12px;--accentColor:a&amp;b">Quantity</label>',
    )
    expect(handler).not.toHaveBeenCalled()
  })

  it('reads direct cells and getter/setter pairs without writing to a binding', () => {
    const write = vi.fn()
    const output = renderToString(() => {
      const count = signal(4)
      return [
        element(
          'output',
          computed(() => count.value * 2),
          null,
        ),
        element('input', { 'bind:value': count, disabled: true }, []),
        element('input', { type: 'checkbox', 'bind:checked': [() => true, write] }, []),
        element('input', { type: 'checkbox', 'bind:checked': signal(false) }, []),
        element('textarea', { 'bind:value': [() => '\n</textarea>', write] }, ['fallback']),
        element('select', null, [
          element('option', { selected: false }, ['A']),
          element('option', { selected: true }, ['B']),
        ]),
      ]
    })
    expect(output).toBe(
      '<output>8</output><input value="4" disabled><input type="checkbox" checked><input type="checkbox">' +
        '<textarea>\n\n&lt;/textarea&gt;</textarea><select><option>A</option><option selected>B</option></select>',
    )
    expect(write).not.toHaveBeenCalled()
  })

  it('renders keyed rows through For, accessor rows and projected rows in source order', () => {
    const rows: ForProps<string> = {
      each: ['B', '<A>'],
      by: (item) => item,
      children: (item, index) => () => index() + ':' + item(),
    }
    expect(renderToString(() => component(For<string>, rows))).toBe('0:B1:&lt;A&gt;')
    const expected = '<li class="row">0:B</li><li class="row">1:&lt;A&gt;</li>'
    const attrs = { class: 'row' }
    expect(
      renderToString(() =>
        listBlock({
          ...rows,
          children: (item, index) => element('li', attrs, [rows.children(item, index)]),
        }),
      ),
    ).toBe(expected)
    expect(
      renderToString(() =>
        listBlock(
          {
            ...rows,
            children: (item, index) => index + ':' + item,
          },
          'li',
          attrs,
          true,
        ),
      ),
    ).toBe(expected)
    expect(renderToString(() => listBlock({ ...rows, each: [] }))).toBe('')
  })

  it('rejects duplicate keys before executing any row', () => {
    const children = vi.fn()
    expect(() =>
      renderToString(() =>
        listBlock({
          each: [1, 3],
          by: (n) => n % 2,
          children,
        }),
      ),
    ).toThrow(/duplicate key/)
    expect(children).not.toHaveBeenCalled()
  })

  it.each([false, true])('disposes effects and cleanups exactly once (failure = %s)', (fail) => {
    const source = signal(1)
    const observe = vi.fn()
    const cleanup = vi.fn()
    const render = () =>
      renderToString(() => {
        onCleanup(cleanup)
        effect(() => {
          observe(source.value)
        })
        return () => {
          if (fail) throw new Error('failed child')
          return source.value
        }
      })
    if (fail) expect(render).toThrow('failed child')
    else expect(render()).toBe('1')
    source.value++
    flushSync()
    expect(observe).toHaveBeenCalledExactlyOnceWith(1)
    expect(cleanup).toHaveBeenCalledOnce()
    expect(renderToString(() => source.value)).toBe('2')
  })

  it.each(['script', 'sTyLe', 'iframe', 'svg', 'math', 'template', 'div bad'])(
    'rejects unsupported or malformed tag %s',
    (tag) => {
      expect(() => renderToString(() => element(tag, null, []))).toThrow(/unsafe server tag/)
    },
  )

  it.each([
    ['href', ' \tJaVa\nScRiPt:alert(1)'],
    ['SRC', 'data:text/html,hello'],
    ['formAction', 'vbscript:foo'],
  ])('blocks unsafe schemes in %s', (name, value) => {
    expect(() => renderToString(() => element('a', { [name]: () => value }, []))).toThrow(
      /unsafe server URL/,
    )
  })

  it('rejects invalid markup, unsupported bindings, forged HTML and async values', () => {
    expect(() => element('div', { 'a" b': '' }, [])).toThrow(/unsafe server attribute/)
    expect(() => element('div', { srcDoc: 'x' }, [])).toThrow(/unsafe server attribute/)
    expect(() => element('div', { style: { 'a;b': 'x' } }, [])).toThrow(/invalid CSS/)
    expect(() => element('br', null, ['x'])).toThrow(/void elements/)
    expect(() => element('select', { multiple: true, 'bind:value': signal('A') }, [])).toThrow(
      /selected/,
    )
    expect(() => renderToString(() => ({ html: '<b>unsafe</b>' }))).toThrow(TypeError)
    expect(() => renderToString(async () => 'pending')).toThrow(/synchronous/)
  })

  it('selects one escaped option through groups, fragments and keyed lists without replaying getters', () => {
    const value = 'A&"B'
    const read = vi.fn(() => value)
    const write = vi.fn()
    const output = renderToString(
      () =>
        element('select', { 'bind:value': [read, write] }, [
          element('option', { selected: true }, ['Other']),
          element('optgroup', { label: 'Group' }, [
            fragment([
              listBlock({
                each: [value, 'C'],
                by: (v) => v,
                children: (v) => element('option', { value: v }, [v]),
              }),
            ]),
          ]),
          element('option', { value }, ['Duplicate']),
        ]),
      { keyed: true },
    )
    expect(output.replace(/<!--[^>]*-->/g, '')).toBe(
      '<select><option>Other</option><optgroup label="Group">' +
        '<option value="A&amp;&quot;B" selected>A&amp;&quot;B</option><option value="C">C</option>' +
        '</optgroup><option value="A&amp;&quot;B">Duplicate</option></select>',
    )
    expect(read).toHaveBeenCalledOnce()
    expect(write).not.toHaveBeenCalled()
  })

  it('matches implicit option labels, empty strings and numeric values', () => {
    const options = [
      element('option', null, [' \tFirst\n &  last ']),
      element('option', { value: '' }, ['None']),
      element('option', { value: 0 }, ['Zero']),
    ]
    const select = (value: string | number) =>
      renderToString(() => element('select', { value }, options))
    expect(select('First & last')).toContain('<option selected>')
    expect(select('')).toContain('<option value="" selected>None</option>')
    expect(select(0)).toContain('<option value="0" selected>Zero</option>')
    expect(select('absent')).not.toContain(' selected')
  })

  it('normalizes textarea newlines before compensating for the parser and rejects nested elements', () => {
    expect(renderToString(() => element('textarea', null, ['\r\nA\rB</textarea>']))).toBe(
      '<textarea>\n\nA\nB&lt;/textarea&gt;</textarea>',
    )
    for (const tag of ['textarea', 'option']) {
      expect(() => element(tag, null, [element('i', null, ['unparsed'])])).toThrow(/must be text/)
    }
  })
})

describe('server compilation', () => {
  const source = `
    import { mount } from 'bingox'
    function App() {
      let count = 2
      const twice = count * 2
      return <article class="row"><h1>Cart</h1><span>{twice}</span></article>
    }
    mount(App, '#app')`

  it('keeps reactive reads and avoids DOM template cloning and hot boundaries', () => {
    const options = { automatic: true, hot: true }
    const client = compile(source, options).code
    expect(client).toContain('template as')
    expect(client).toContain('import.meta.hot')
    const server = compile(source, { ...options, server: true }).code
    expect(server).toContain('bingox/server')
    expect(server).toContain('computed as')
    expect(server).toContain('signal as')
    expect(server).toContain('element as')
    expect(server).not.toMatch(/template as|firstChild|childNodes|cloneNode|import\.meta\.hot/)
    const custom = compile(source, { server: true, runtime: 'custom/server' }).code
    expect(custom).toContain('custom/server')
    expect(custom).not.toContain('bingox/server')
  })

  it('uses the server list helper for projected rows without dropping index reads', () => {
    const code = compile(
      `
      import { For } from 'bingox'
      function List() {
        return <ul><For each={items} by={item => item.id}>
          {(item,index) => <li class="row">{index() + item().label}</li>}
        </For></ul>
      }`,
      { server: true },
    ).code
    expect(code).toContain('bingox/server')
    expect(code).toContain('listBlock as')
    expect(code).toContain('index + item.label')
  })

  it('selects server helpers only for opted-in SSR transforms, excluding source inspection', () => {
    function transform(enabled: boolean, ssr: boolean, id = '/app.tsx') {
      const run = bingo({ server: enabled }).transform as (
        source: string,
        id: string,
        context: { ssr: boolean },
      ) => { code: string }
      return run(source, id, { ssr }).code
    }
    expect(transform(true, true)).toContain('bingox/server')
    expect(transform(false, true)).not.toContain('bingox/server')
    expect(transform(true, false)).not.toContain('bingox/server')
    expect(transform(true, true, '/app.tsx?compiled')).not.toContain('bingox/server')
  })
})

describe('opt-in row markers', () => {
  it('leaves the default response unchanged and encodes hostile keys without collisions', () => {
    const by = vi.fn((key: PropertyKey) => key)
    const keys = [
      '--><script>bad()</script>\u0000',
      '\ud800',
      '\udfff',
      1,
      '1',
      '',
      Symbol('secret'),
    ]
    const view = () => listBlock({ each: keys, by, children: () => 'row' })
    expect(renderToString(view)).toBe('row'.repeat(keys.length))
    const marked = renderToString(view, { keyed: true })
    expect(marked.replace(/<!--[^>]*-->/g, '')).toBe('row'.repeat(keys.length))
    expect(marked).not.toMatch(/script|bad|secret|\u0000|[\ud800-\udfff]/)
    const ids = Array.from(marked.matchAll(/<!--b:row:([a-z0-9]+)-->/g), (m) => m[1])
    expect(new Set(ids).size).toBe(keys.length)
    expect(by).toHaveBeenCalledTimes(2 * keys.length)
  })

  it('restores render options after nested snapshots, errors, and independent streamed sections', async () => {
    const view = () => listBlock({ each: [1], by: (n) => n, children: () => 'row' }, 'li')
    const plain = '<li>row</li>'
    const marked = renderToString(view, { keyed: true })
    expect(marked).toContain('<!--b:list-->')
    expect(
      renderToString(
        () => {
          expect(renderToString(view)).toBe(plain)
          return view()
        },
        { keyed: true },
      ),
    ).toBe(marked)
    expect(() =>
      renderToString(
        () => {
          throw Error('broken')
        },
        { keyed: true },
      ),
    ).toThrow('broken')
    const streamed = renderToStream([view, view], undefined, { keyed: true })
    expect((await streamed.next()).value).toBe(marked)
    expect(renderToString(view)).toBe(plain)
    expect((await streamed.next()).value).toBe(marked)
    await streamed.return()
    expect(renderToString(view)).toBe(plain)
  })
})
it('omits password values regardless of attribute order, binding kind or input type casing', () => {
  for (const key of ['value', 'bind:value', 'bind:committed']) {
    const value = key === 'value' ? () => 'test-only' : signal('test-only')
    const type = vi.fn(() => 'Password')
    const html = renderToString(() => element('input', { [key]: value, type }, []))
    expect(html).toBe('<input type="Password">')
    expect(type).toHaveBeenCalledTimes(1)
  }
})

it('preserves the primary render failure and reports cleanup alone on success', () => {
  const primary = new Error('render')
  const cleanup = vi.fn(() => {
    throw new Error('cleanup')
  })
  expect(() =>
    renderToString(() => {
      onCleanup(cleanup)
      throw primary
    }),
  ).toThrow(primary)
  expect(cleanup).toHaveBeenCalledTimes(1)
  expect(() =>
    renderToString(() => {
      onCleanup(cleanup)
      return 'ok'
    }),
  ).toThrow('cleanup')
  expect(cleanup).toHaveBeenCalledTimes(2)
})

it.each([1, 2, 3])(
  'preserves the render error if cleanup registers cleanup at depth %s',
  (depth) => {
    const primary = new Error('render failed')
    function nested(n: number) {
      onCleanup(() => {
        if (n === 1) throw new Error('cleanup failed')
        nested(n - 1)
      })
    }
    let thrown: unknown
    try {
      renderToString(() => {
        nested(depth)
        throw primary
      })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBe(primary)
  },
)

it('reports structured server render and cleanup contexts without changing failures', () => {
  const events: Array<{ phase: string; kind: string; error?: unknown }> = []
  const primary = new Error('render context')
  expect(() =>
    renderToString(
      () => {
        throw primary
      },
      { onError: (context) => events.push(context) },
    ),
  ).toThrow(primary)
  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({ phase: 'server', kind: 'render', error: primary })

  const cleanup = new Error('cleanup context')
  expect(() =>
    renderToString(
      () => {
        onCleanup(() => {
          throw cleanup
        })
        return 'ok'
      },
      { onError: (context) => events.push(context) },
    ),
  ).toThrow(cleanup)
  expect(events[1]).toMatchObject({ phase: 'server', kind: 'cleanup', error: cleanup })
})
