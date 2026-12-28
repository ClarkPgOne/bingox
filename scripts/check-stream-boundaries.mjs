import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { compile } from '@bingox/compiler'
import { build } from 'esbuild'
import { defer, element, renderToStream, streamBoundary } from 'bingox/server'

const client = compile(
  `
  import { flushSync, mount, signal } from 'bingox'
  import { hydrateStream } from 'bingox/hydrate'
  const count = signal(0)
  const draft = signal('start')
  const state = window.state = { mounts: 0, attempts: 0, errors: [] }
  state.stream = hydrateStream(document.querySelector('main'), {
    counter() {
      state.mounts++
      return <button type="button" onClick={() => count.value++}>{count.value}</button>
    },
    fields() {
      return <form><input name="matches" /><input name="querySelectorAll" /><input name="children" /><input name="parentElement" /></form>
    },
    editor() {
      if (++state.attempts === 1) throw new Error('Editor unavailable')
      return <><input name="draft" bind:value={draft.value} /><output>{draft.value}</output></>
    },
  }, { onError: event => state.errors.push(event.boundary) })
  state.formRoot = (finish) => {
    const root = document.createElement('form')
    document.body.append(root)
    root.innerHTML = '<div data-bingox-boundary="a"><input name="children"><input name="childNodes"><input name="addEventListener"><input name="removeEventListener"></div><!--bx:ready-->'
    const field = root.querySelector('input')
    field.value = 'edited'
    const model = signal('start')
    const stream = hydrateStream(root, {
      a: () => <>
        <input name="children" bind:value={model.value} />
        <input name="childNodes" />
        <input name="addEventListener" />
        <input name="removeEventListener" />
      </>,
    })
    try {
      const pending = finish ? stream.finish() : []
      const same = root.querySelector('input') === field
      stream.dispose()
      field.value = 'after disposal'
      field.dispatchEvent(new Event('input'))
      hydrateStream(root, {}).dispose()
      return [pending, model.value, same]
    } finally {
      stream.dispose()
      root.remove()
    }
  }
  state.transfer = async (mode) => {
    const root = document.querySelector('main')
    const start = '<div data-bingox-boundary="a"><span>old</span></div><!--bx:ready-->'
    const markup = '<div data-bingox-boundary="b"><input></div><!--bx:ready-->'
    const model = signal('start')
    const sibling = mode === 'sibling'
    const fallback = mode === 'fallback'
    const moved = mode === 'moved' || mode === 'observed'
    root.innerHTML = sibling ? start + markup : moved ? start : ''
    const original = root.firstElementChild
    const field = sibling ? root.querySelector('input') : document.createElement('input')
    field.value = 'draft'
    let waiting = sibling
    const stream = hydrateStream(root, {
      a() {
        if (sibling) throw Error('loading a')
        if (moved) return <span>old</span>
        return <span>new</span>
      },
      ...(moved ? {
        x() {
          original.setAttribute('data-bingox-boundary', 'b')
          original.replaceChildren(field)
          field.focus()
          return null
        },
      } : {}),
      b() {
        if (waiting) throw Error('loading b')
        return <input bind:committed={model.value} />
      },
    }, {
      onError(context) {
        if (sibling && !waiting && context.boundary === 'a') stream.retry('b')
      },
      onMismatch() {
        if (moved) throw Error('Unexpected mismatch in the moved host')
        const host = root.firstElementChild
        if (fallback) stream.dispose()
        else host.setAttribute('data-bingox-boundary', 'b')
        host.replaceChildren(field)
        field.focus()
      },
    })
    try {
      if (sibling) {
        waiting = false
        field.focus()
        stream.retry('a')
      } else if (moved) {
        root.insertAdjacentHTML('beforeend', '<div data-bingox-boundary="x"></div><!--bx:ready-->')
        root.append(original, original.nextSibling)
        if (mode === 'observed') await new Promise(resolve => setTimeout(resolve, 0))
      } else root.innerHTML = start
      const pending = stream.finish()
      const active = stream.retry('b')
      const before = model.value
      field.value = 'edited'
      field.dispatchEvent(new Event('input', { bubbles: true }))
      return [pending, active, field.isConnected, document.activeElement === field, before, model.value]
    } finally {
      stream.dispose()
    }
  }
  state.replaceTwice = async (fromError) => {
    const root = document.querySelector('main')
    root.replaceChildren()
    const model = signal('start')
    let calls = 0
    let field
    let pending
    const stream = hydrateStream(root, {
      ...(fromError ? { x() { throw Error('Waiting for data') } } : {}),
      a() {
        if (++calls <= 2) {
          const host = root.lastElementChild
          const replacement = host.cloneNode()
          field = document.createElement('input')
          field.value = 'draft ' + calls
          replacement.append(field)
          host.replaceWith(replacement)
          field.focus()
        }
        return <input bind:value={model.value} />
      },
    }, {
      onError({ boundary, kind }) {
        if (boundary === 'x' && kind === 'render') pending = stream.finish()
      },
    })
    try {
      root.innerHTML = (fromError ? '<div data-bingox-boundary="x"></div><!--bx:ready-->' : '') +
        '<div data-bingox-boundary="a"></div><!--bx:ready-->'
      if (fromError) await Promise.resolve()
      else pending = stream.finish()
      const before = model.value
      field.value = 'edited'
      field.dispatchEvent(new Event('input', { bubbles: true }))
      return [pending, calls, field === document.activeElement, before, model.value]
    } finally {
      stream.dispose()
    }
  }
  state.lateField = (committed) => {
    const root = document.querySelector('main')
    root.innerHTML = '<div data-bingox-boundary="a"><section></section></div><!--bx:ready-->' +
      '<div data-bingox-boundary="b"><section></section></div><!--bx:ready-->'
    const place = root.lastElementChild.firstElementChild
    const show = signal(false)
    const a = signal('account A')
    const b = signal('account B')
    const editor = (model) => committed
      ? <input name="record" bind:committed={model.value} />
      : <input name="record" bind:value={model.value} />
    let waiting = true
    let field
    const stream = hydrateStream(root, {
      a: () => <section>{show.value && editor(a)}</section>,
      b() {
        if (waiting) throw Error('Waiting for data')
        place.append(field)
        return <section>{editor(b)}</section>
      },
    })
    const pending = stream.finish()
    show.value = true
    flushSync()
    field = root.querySelector('input')
    field.select()
    state.claimLateField = () => {
      waiting = false
      const active = stream.retry('b')
      const current = place.querySelector('input')
      current.select()
      return [active, stream.finish(), current === field, a.value, b.value, current.value]
    }
    state.closeLateField = () => {
      stream.dispose()
      return [a.value, b.value]
    }
    return pending
  }
  state.retainedField = async (mode) => {
    const root = document.querySelector('main')
    root.innerHTML = ['a', 'b', 'c']
      .map(id => '<div data-bingox-boundary="' + id + '"></div><!--bx:ready-->')
      .join('')
    const [a, b, c] = root.children
    const model = signal('account B')
    const field = document.createElement('input')
    field.name = 'record'
    const edit = () => {
      a.append(field)
      field.value = 'private A'
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const release = host => mount(() => null, host)()
    let park = false
    const stream = hydrateStream(root, {
      a() {
        if (mode === 'finish') throw Error('Waiting for A')
        return null
      },
      b: () => <input name="record" bind:committed={model.value} />,
      c() {
        if (mode === 'remove' || mode === 'rename') throw Error('Waiting for C')
        if (park) {
          edit()
          field.remove()
        }
        return null
      },
    })
    try {
      stream.finish()
      if (mode === 'finish') {
        edit()
        a.remove()
        stream.finish()
      } else if (mode === 'last retry') {
        release(c)
        park = true
        if (!stream.retry('c')) throw Error('C did not activate')
      } else {
        if (mode === 'remove') c.remove()
        if (mode === 'rename') c.setAttribute('data-bingox-boundary', 'other')
        await Promise.resolve()
        edit()
        await Promise.resolve()
        release(a)
      }
      release(b)
      b.append(field)
      const active = stream.retry('b')
      return [active, b.firstChild === field, model.value, b.firstChild.value]
    } finally {
      stream.dispose()
    }
  }
  state.retryMove = (committed) => {
    const root = document.querySelector('main')
    root.innerHTML = '<div data-bingox-boundary="a"><input name="record"></div>' +
      '<div data-bingox-boundary="b"><span>old</span><section></section></div><!--bx:ready-->'
    const field = root.querySelector('input')
    field.value = 'draft A'
    const place = root.querySelector('section')
    const model = signal('account B')
    let waiting = true
    const stream = hydrateStream(root, {
      b() {
        if (waiting) throw Error('Waiting for data')
        const input = committed
          ? <input name="record" bind:committed={model.value} />
          : <input name="record" bind:value={model.value} />
        return <><span>new</span><section>{input}</section></>
      },
    }, {
      onMismatch({ kind }) {
        if (kind === 'text') place.append(field)
      },
    })
    try {
      waiting = false
      const active = stream.retry('b')
      const current = place.querySelector('input')
      return [active, stream.finish(), model.value, current.value, current === field]
    } finally {
      stream.dispose()
    }
  }
  state.renameInRetry = (committed) => {
    const root = document.querySelector('main')
    root.innerHTML = '<div data-bingox-boundary="a"><span>old</span><section><input name="record"></section></div><!--bx:ready-->'
    const host = root.firstElementChild
    const field = document.createElement('input')
    field.name = 'record'
    field.value = 'draft B'
    const a = signal('account A')
    const b = signal('account B')
    let waiting = true
    const view = (model) => {
      const input = committed
        ? <input name="record" bind:committed={model.value} />
        : <input name="record" bind:value={model.value} />
      return <><span>new</span><section>{input}</section></>
    }
    const stream = hydrateStream(root, {
      a() {
        if (waiting) throw Error('Waiting for data')
        return view(a)
      },
      b: () => view(b),
    }, {
      onMismatch({ kind }) {
        if (kind !== 'text' || host.getAttribute('data-bingox-boundary') !== 'a') return
        host.setAttribute('data-bingox-boundary', 'b')
        host.querySelector('section').replaceChildren(field)
        field.focus()
        field.setSelectionRange(1, 4)
      },
    })
    try {
      waiting = false
      const active = stream.retry('a')
      const pending = stream.finish()
      return [active, pending, a.value, b.value, field === host.querySelector('input'),
        document.activeElement === field, field.selectionStart, field.selectionEnd]
    } finally {
      stream.dispose()
    }
  }
  state.move = () => {
    const root = document.querySelector('main')
    root.innerHTML = '<aside><input name="record"></aside><div data-bingox-boundary="a"></div>'
    const host = root.lastElementChild
    const field = root.querySelector('input')
    const b = signal('account B')
    const stream = hydrateStream(root, {
      a: () => null,
      b: () => <input name="record" bind:value={b.value} />,
    })
    host.append(field)
    state.complete = () => {
      host.setAttribute('data-bingox-boundary', 'b')
      root.append(document.createComment('bx:ready'))
      try {
        const pending = stream.finish()
        const current = host.querySelector('input')
        return [pending, field.value, b.value, current.value, current === field]
      } finally {
        stream.dispose()
      }
    }
  }
  state.rename = async (markup, sync) => {
    const root = document.querySelector('main')
    root.innerHTML = markup
    const host = root.firstElementChild
    const show = signal(false)
    const a = signal('account A')
    const b = signal('account B')
    const stream = hydrateStream(root, {
      a: () => <section>{show.value && <input name="record" bind:committed={a.value} />}</section>,
      b: () => <section><input name="record" bind:committed={b.value} /></section>,
    })
    try {
      show.value = true
      if (sync) flushSync()
      else await Promise.resolve()
      const old = host.querySelector('input')
      host.setAttribute('data-bingox-boundary', 'b')
      if (!sync) await Promise.resolve()
      const pending = stream.finish()
      const current = host.querySelector('input')
      return [pending, old.value, b.value, current.value, current === old]
    } finally {
      stream.dispose()
    }
  }
  `,
  { hydrate: true },
).code
const bundle = await build({
  stdin: { contents: client, resolveDir: process.cwd() },
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  minify: true,
  write: false,
})

export async function checkStreamBoundaries(browser) {
  const gate = Promise.withResolvers()
  const stream = renderToStream([
    streamBoundary('counter', () => element('button', { type: 'button' }, ['0'])),
    streamBoundary('editor', () =>
      defer(
        () => gate.promise,
        (value) => [
          element('input', { name: 'draft', value }, []),
          element('output', null, [value]),
        ],
      ),
    ),
    streamBoundary('fields', () =>
      element(
        'form',
        null,
        ['matches', 'querySelectorAll', 'children', 'parentElement'].map((name) =>
          element('input', { name }, []),
        ),
      ),
    ),
  ])
  const first = await stream.next()
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  let response
  const server = createServer((req, res) => {
    if (req.url !== '/') return res.writeHead(404).end()
    response = res
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.write(
      '<!doctype html><main><script>' + bundle.outputFiles[0].text + '</script>' + first.value,
    )
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    await page.goto('http://127.0.0.1:' + server.address().port, { waitUntil: 'commit' })
    const pending = stream.next()
    // The first region must be interactive while the response is still open.
    await page.waitForFunction(() => window.state?.mounts === 1)
    const button = page.locator('button')
    const original = await button.elementHandle()
    // WebKit may defer the actionability check's animation frames while the
    // parser awaits the next chunk. Exercise hit testing with a real pointer.
    const box = await button.boundingBox()
    assert.ok(box && box.width > 0 && box.height > 0)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await page.waitForFunction(() => document.querySelector('button')?.textContent === '1')

    gate.resolve('start')
    const { value } = await pending
    const fields = await stream.next()
    assert.equal((await stream.next()).done, true)
    // Deliberately split a completion marker across two HTTP writes.
    const marker = value.lastIndexOf('<!--')
    assert.ok(marker > 0)
    response.write(value.slice(0, marker + 4))
    await page.locator('input').fill('Edited')
    await page.evaluate(() => {
      window.field = document.querySelector('input')
      window.field.setSelectionRange(1, 4)
    })
    assert.equal(await page.evaluate(() => window.state.attempts), 0)
    // The parser delivers each form element as a separate mutation. Named
    // controls override methods and properties on HTMLFormElement instances.
    response.end(value.slice(marker + 4) + fields.value + '</main>')
    await page.waitForLoadState('load')
    assert.deepEqual(await page.evaluate(() => window.state.errors), ['editor'])
    assert.equal(await page.evaluate(() => window.state.stream.retry('editor')), true)
    assert.deepEqual(await page.evaluate(() => window.state.stream.finish()), [])
    assert.deepEqual(
      await page.evaluate(() => [
        window.state.attempts,
        window.state.mounts,
        window.field === document.querySelector('input'),
        window.field === document.activeElement,
        window.field.selectionStart,
        window.field.selectionEnd,
        document.querySelector('output').textContent,
      ]),
      [2, 1, true, true, 1, 4, 'Edited'],
    )
    assert.ok(await original.evaluate((node) => node === document.querySelector('button')))
    await button.click()
    assert.equal(await button.textContent(), '2')
    await page.evaluate(() => window.state.stream.dispose())
    for (const mode of ['sibling', 'fallback', 'finish', 'moved', 'observed']) {
      assert.deepEqual(
        await page.evaluate((name) => window.state.transfer(name), mode),
        mode === 'fallback'
          ? [[], false, true, true, 'start', 'start']
          : [['a'], true, true, true, 'draft', 'edited'],
      )
    }
    for (const fromError of [false, true]) {
      assert.deepEqual(await page.evaluate((flag) => window.state.replaceTwice(flag), fromError), [
        fromError ? ['x'] : [],
        3,
        true,
        'draft 2',
        'edited',
      ])
    }
    // Rename between the conditional render and its mutation delivery.
    const [markup] = await Array.fromAsync(
      renderToStream([streamBoundary('a', () => element('section', null, []))]),
    )
    for (const sync of [true, false]) {
      const values = await page.evaluate(
        ([html, sync]) => window.state.rename(html, sync),
        [markup, sync],
      )
      assert.deepEqual(values, [['a'], 'account A', 'account B', 'account B', false])
    }
    for (const committed of [false, true]) {
      assert.deepEqual(await page.evaluate((flag) => window.state.lateField(flag), committed), [
        'b',
      ])
      await page.keyboard.type('private A')
      assert.deepEqual(await page.evaluate(() => window.state.claimLateField()), [
        true,
        [],
        false,
        'private A',
        'account B',
        'account B',
      ])
      await page.keyboard.type('edited B')
      assert.deepEqual(await page.evaluate(() => window.state.closeLateField()), [
        'private A',
        'edited B',
      ])
      assert.deepEqual(await page.evaluate((flag) => window.state.renameInRetry(flag), committed), [
        false,
        ['a'],
        'account A',
        'draft B',
        true,
        true,
        1,
        4,
      ])
      assert.deepEqual(await page.evaluate((flag) => window.state.retryMove(flag), committed), [
        true,
        [],
        'account B',
        'account B',
        false,
      ])
    }
    for (const mode of ['remove', 'rename', 'all active', 'finish', 'last retry']) {
      assert.deepEqual(
        await page.evaluate((name) => window.state.retainedField(name), mode),
        [true, false, 'account B', 'account B'],
        mode,
      )
    }
    for (const finish of [false, true]) {
      assert.deepEqual(await page.evaluate((flag) => window.state.formRoot(flag), finish), [
        [],
        'edited',
        true,
      ])
    }
    // The same element first arrives in an incomplete host from a static sibling.
    await page.evaluate(() => window.state.move())
    await page.locator('input').focus()
    await page.keyboard.type('account A')
    assert.deepEqual(await page.evaluate(() => window.state.complete()), [
      ['a'],
      'account A',
      'account B',
      'account B',
      false,
    ])
    assert.deepEqual(errors, [])
  } finally {
    gate.resolve('start')
    await stream.return()
    server.close()
    server.closeAllConnections()
    await page.close()
  }
}
