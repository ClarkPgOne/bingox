import { describe, expect, it, vi } from 'vitest'
import { createContext } from 'bingox/components'
import { createRoot, flushSync, mount, onCleanup, signal } from 'bingox'
import { element as h, hydrateStream, type StreamHydration } from 'bingox/hydrate'
import {
  defer,
  element,
  renderToStream,
  streamBoundary,
  type RenderErrorContext,
  type StreamSection,
} from 'bingox/server'

async function render(...sections: StreamSection[]) {
  const html: string[] = []
  for await (const chunk of renderToStream(sections)) html.push(chunk)
  return html.join('')
}

describe('ordered stream boundaries', () => {
  it.each(['observer', 'manual retry'])(
    'isolates sibling context when an error handler finishes during %s',
    async (mode) => {
      const root = document.createElement('main')
      const account = createContext('guest')
      const version = signal(0)
      const x = '<div data-bingox-boundary="x"></div><!--bx:ready-->'
      if (mode === 'manual retry') root.innerHTML = x
      let pending: string[] | undefined
      let restored: string | undefined
      let captured: string | undefined
      let stream: StreamHydration | undefined
      stream = hydrateStream(
        root,
        {
          x() {
            account.provide('private X')
            throw Error('Waiting for X')
          },
          a() {
            captured = account.use()
            return h('input', { value: () => account.use() + ' ' + version.value }, [])
          },
        },
        {
          onError({ boundary, kind }) {
            if (!stream || boundary !== 'x' || kind !== 'render') return
            pending = stream.finish()
            restored = account.use()
          },
        },
      )
      try {
        root.insertAdjacentHTML(
          'beforeend',
          (mode === 'observer' ? x : '') +
            '<div data-bingox-boundary="a"><input></div><!--bx:ready-->',
        )
        if (mode === 'manual retry') expect(stream.retry('x')).toBe(false)
        await Promise.resolve()
        expect(pending).toEqual(['x'])
        expect(restored).toBe('private X')
        expect(captured).toBe('guest')
        const input = root.querySelector('input')!
        expect(input.value).toBe('guest 0')
        version.value++
        flushSync()
        expect(input.value).toBe('guest 1')
      } finally {
        stream.dispose()
      }
    },
  )

  it('keeps the stream provider for observer activation and direct sibling retries', async () => {
    const root = document.createElement('main')
    const account = createContext('guest')
    let waiting = true
    const { stream, stop } = createRoot((stop) => {
      account.provide('shared')
      const stream: StreamHydration = hydrateStream(root, {
        a() {
          if (waiting) throw Error('Waiting for A')
          account.provide('private A')
          stream.retry('b')
          return account.use()
        },
        b() {
          if (waiting) throw Error('Waiting for B')
          return account.use()
        },
        c: () => account.use(),
      })
      return { stream, stop }
    })
    try {
      root.innerHTML = ['a', 'b', 'c']
        .map((id) => '<div data-bingox-boundary="' + id + '"></div><!--bx:ready-->')
        .join('')
      await Promise.resolve()
      expect(root.lastElementChild!.textContent).toBe('shared')
      waiting = false
      expect(stream.retry('a')).toBe(true)
      expect(Array.from(root.children, (host) => host.textContent)).toEqual([
        'private A',
        'shared',
        'shared',
      ])
      expect(stream.finish()).toEqual([])
    } finally {
      stream.dispose()
      stop()
    }
  })

  it.each(['observer', 'synchronous finish'])(
    'reports a provisional snapshot inside a nested finish during %s',
    async (mode) => {
      const root = document.createElement('main')
      const snapshots: Record<string, string[]> = {}
      const ready = vi.fn(() => h('span', null, ['ready']))
      function waiting() {
        throw Error('Still loading')
      }
      const stream = hydrateStream(
        root,
        { x: waiting, y: waiting, z: ready },
        {
          onError({ boundary, kind }) {
            if (boundary && kind === 'render') snapshots[boundary] = stream.finish()
          },
        },
      )
      try {
        root.innerHTML = ['x', 'y', 'z']
          .map((id) => '<div data-bingox-boundary="' + id + '"></div><!--bx:ready-->')
          .join('')
        if (mode === 'synchronous finish') expect(stream.finish()).toEqual(['x', 'y'])
        await Promise.resolve()
        const interim = ['x', 'y', 'z']
        // In observer mode X starts the drain and returns after Y and Z have run.
        expect(snapshots.y).toEqual(interim)
        expect(snapshots.x).toEqual(mode === 'observer' ? ['x', 'y'] : interim)
        expect(stream.finish()).toEqual(['x', 'y'])
        expect(root.textContent).toBe('ready')
        expect(ready).toHaveBeenCalledOnce()
      } finally {
        stream.dispose()
      }
    },
  )

  it('leaves plain chunks intact and starts a named loader only on pull', async () => {
    const load = vi.fn(async () => '</div><!--bx:ready--><script>')
    const section = streamBoundary('orders.1', () =>
      defer(load, (data) => element('p', null, [data])),
    )
    const stream = renderToStream([() => '<start>', section, () => 'end'])
    expect((await stream.next()).value).toBe('&lt;start&gt;')
    expect(load).not.toHaveBeenCalled()
    expect((await stream.next()).value).toBe(
      '<div data-bingox-boundary="orders.1"><p>&lt;/div&gt;&lt;!--bx:ready--&gt;&lt;script&gt;</p></div><!--bx:ready-->',
    )
    expect(load).toHaveBeenCalledOnce()
    expect((await stream.next()).value).toBe('end')
    expect((await stream.next()).done).toBe(true)
  })

  it('rejects unsafe and duplicate IDs without running a duplicate view', async () => {
    for (const id of ['', 'order" onclick="x', 'bad name', '<script>', 'a'.repeat(129)])
      expect(() => streamBoundary(id, () => '')).toThrow(/invalid stream boundary/)
    const view = vi.fn(() => 'a')
    const section = streamBoundary('orders', view)
    await expect(render(section, section)).rejects.toThrow(/duplicate stream boundary/)
    expect(view).toHaveBeenCalledOnce()
    await expect(render(section)).resolves.toContain('orders')
  })

  it('isolates a failed render with an escaped fallback and reports its ID exactly once', async () => {
    const failure = new Error('private data')
    const onError = vi.fn(() => {
      throw Error('observer failed')
    })
    const stream = renderToStream(
      [
        streamBoundary(
          'notice',
          () =>
            defer(
              async () => {
                throw failure
              },
              () => 'unreachable',
            ),
          () => '<retry>',
        ),
        () => 'later',
      ],
      undefined,
      { onError },
    )
    expect((await stream.next()).value).toBe(
      '<div data-bingox-boundary="notice">&lt;retry&gt;</div><!--bx:ready-->',
    )
    expect((await stream.next()).value).toBe('later')
    expect(onError).toHaveBeenCalledExactlyOnceWith({
      phase: 'server',
      boundary: 'notice',
      kind: 'render',
      error: failure,
    })
  })

  it('locks marker names and stops after a failed view also fails cleanup', async () => {
    const failed = new Error('failed view')
    const fallback = vi.fn(() => 'unused')
    const section = streamBoundary(
      'safe',
      () => {
        onCleanup(() => {
          throw new Error('cleanup failed')
        })
        throw failed
      },
      fallback,
    )
    expect(Reflect.set(section, 'id', 'bad" id="other')).toBe(false)
    const onError = vi.fn(async () => {
      throw new Error('observer failure')
    })
    const stream = renderToStream([section, () => 'later'], undefined, { onError })
    await expect(stream.next()).rejects.toBe(failed)
    expect(onError).toHaveBeenCalledExactlyOnceWith({
      phase: 'server',
      boundary: 'safe',
      kind: 'render',
      error: failed,
    })
    expect(fallback).not.toHaveBeenCalled()
    expect((await stream.next()).done).toBe(true)
  })

  it('keeps failures fatal without a fallback and never masks failed cleanup or cancellation', async () => {
    const error = Error('failed')
    const fail = () => {
      throw error
    }
    const fallback = vi.fn(() => 'unused')
    await expect(render(streamBoundary('one', fail))).rejects.toBe(error)
    await expect(
      render(
        streamBoundary(
          'two',
          () => {
            onCleanup(fail)
            return 'two'
          },
          fallback,
        ),
      ),
    ).rejects.toBe(error)
    const request = new AbortController()
    const pending = renderToStream(
      [
        streamBoundary(
          'three',
          () =>
            defer(
              async () => {
                request.abort(error)
                return 'late'
              },
              (data) => data,
            ),
          fallback,
        ),
      ],
      request.signal,
    )
    await expect(pending.next()).rejects.toBe(error)
    expect(fallback).not.toHaveBeenCalled()
  })
})

describe('progressive hydration', () => {
  it('hydrates complete direct children only and drains the final delivery synchronously', async () => {
    const root = document.createElement('main')
    const view = vi.fn(() => 'ready')
    const stream = hydrateStream(root, { orders: view, missing: view })
    const markup = await render(streamBoundary('orders', () => 'ready'))
    const nested = document.createElement('aside')
    nested.innerHTML = markup
    root.append(nested)
    root.insertAdjacentHTML('beforeend', markup.split('<!--')[0]!)
    await Promise.resolve()
    expect(stream.retry('orders')).toBe(false)
    expect(view).not.toHaveBeenCalled()
    root.append(document.createComment('bx:ready'))
    expect(stream.finish()).toEqual(['missing'])
    expect(stream.retry('orders')).toBe(true)
    root.insertAdjacentHTML('beforeend', await render(streamBoundary('missing', () => 'late')))
    await Promise.resolve()
    expect(stream.finish()).toEqual(['missing'])
    expect(view).toHaveBeenCalledOnce()
    stream.dispose()
    expect(nested.textContent).toBe('ready')
    expect(root.lastElementChild?.textContent).toBe('late')
  })

  it('keeps incomplete and unregistered markup inert even after finish', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<div data-bingox-boundary="toString">ignore</div><!--bx:ready--><div data-bingox-boundary="open">partial</div>'
    const before = root.innerHTML
    const view = vi.fn()
    const stream = hydrateStream(root, { open: view })
    expect(stream.finish()).toEqual(['open'])
    expect(stream.retry('open')).toBe(false)
    expect(view).not.toHaveBeenCalled()
    stream.dispose()
    expect(root.innerHTML).toBe(before)
  })

  it('retains successful siblings, reports mismatches by ID and retries after finish', async () => {
    const root = document.createElement('main')
    root.innerHTML = await render(
      streamBoundary('editor', () => 'loading'),
      streamBoundary('count', () => element('b', null, ['0'])),
    )
    const count = signal(0)
    const before = root.querySelector('b')
    const error = Error('not ready')
    const errors: RenderErrorContext[] = []
    let ready = false
    const view = vi.fn(() => h('b', null, [() => count.value]))
    const stream = hydrateStream(
      root,
      {
        editor() {
          if (!ready) throw error
          return 'ready'
        },
        count: view,
      },
      {
        onError(e) {
          errors.push(e)
          throw new Error('logging')
        },
      },
    )
    expect(stream.finish()).toEqual(['editor'])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ phase: 'hydrate', kind: 'render', boundary: 'editor', error })
    ready = true
    expect(stream.retry('editor')).toBe(true)
    expect(stream.retry('unknown')).toBe(false)
    expect(stream.finish()).toEqual([])
    expect(errors[1]).toMatchObject({ kind: 'mismatch', boundary: 'editor' })
    count.value++
    flushSync()
    expect(root.textContent).toBe('ready1')
    expect(root.querySelector('b')).toBe(before)
    expect(view).toHaveBeenCalledOnce()
    stream.dispose()
    stream.dispose()
    expect(stream.retry('count')).toBe(false)
    expect(root.textContent).toBe('')
  })

  it('ignores duplicate hosts and refuses concurrent ownership', async () => {
    const root = document.createElement('main')
    const html = await render(streamBoundary('same', () => 'old'))
    root.innerHTML = html + html
    const onError = vi.fn()
    const stream = hydrateStream(root, { same: () => 'new' }, { onError })
    expect(root.textContent).toBe('newold')
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'render', boundary: 'same' }),
    )
    expect(() => hydrateStream(root, {})).toThrow(/already attached/)
    stream.dispose()
    expect(root.textContent).toBe('old')
    hydrateStream(root, {}).dispose()
  })

  it('releases replaced hosts but preserves a same-root move and new sibling ownership', async () => {
    const root = document.createElement('main')
    const html = await render(streamBoundary('editor', () => 'one'))
    root.innerHTML = html
    const original = root.firstElementChild!
    const stop = vi.fn()
    const value = signal('one')
    const view = vi.fn(() => {
      onCleanup(stop)
      return () => value.value
    })
    const stream = hydrateStream(root, { editor: view })
    root.append(original, original.nextSibling!)
    await Promise.resolve()
    expect(stop).not.toHaveBeenCalled()
    expect(view).toHaveBeenCalledOnce()
    root.innerHTML = html
    await Promise.resolve()
    expect(stop).toHaveBeenCalledOnce()
    expect(view).toHaveBeenCalledTimes(2)
    value.value = 'changed'
    flushSync()
    expect(root.textContent).toBe('changed')
    expect(original.textContent).toBe('')
    root.firstElementChild!.removeAttribute('data-bingox-boundary')
    expect(stream.finish()).toEqual(['editor'])
    expect(stream.retry('editor')).toBe(false)
    expect(stop).toHaveBeenCalledTimes(2)
    stream.dispose()
    expect(stop).toHaveBeenCalledTimes(2)
  })

  it('reclaims a replacement beside a retained marker and releases a renamed host', async () => {
    const root = document.createElement('main')
    root.innerHTML = await render(streamBoundary('editor', () => 'one'))
    const old = root.firstElementChild!
    const cleanup = vi.fn()
    const value = signal('one')
    const view = vi.fn(() => {
      onCleanup(cleanup)
      return () => value.value
    })
    const stream = hydrateStream(root, { editor: view, summary: () => 'summary' })
    const replacement = old.cloneNode(true) as Element
    old.replaceWith(replacement)
    await Promise.resolve()
    expect(cleanup).toHaveBeenCalledOnce()
    expect(view).toHaveBeenCalledTimes(2)
    expect(stream.retry('editor')).toBe(true)
    value.value = 'two'
    flushSync()
    expect(old.textContent).toBe('')
    expect(replacement.textContent).toBe('two')
    replacement.setAttribute('data-bingox-boundary', 'summary')
    await Promise.resolve()
    expect(cleanup).toHaveBeenCalledTimes(2)
    expect(stream.retry('editor')).toBe(false)
    value.value = 'stale'
    flushSync()
    expect(replacement.textContent).toBe('summary')
    expect(stream.finish()).toEqual(['editor'])
    stream.dispose()
  })

  it.each(['delivery', 'finish'])(
    'claims a boundary when only a gap is removed (%s)',
    async (mode) => {
      const root = document.createElement('main')
      root.innerHTML = await render(streamBoundary('editor', () => 'saved'))
      const original = root.firstElementChild!
      const view = vi.fn(() => 'saved')
      const stream = hydrateStream(root, { editor: view })
      const gap = document.createElement('aside')
      original.replaceWith(original.cloneNode(true), gap)
      await Promise.resolve()
      expect(stream.retry('editor')).toBe(false)
      gap.remove()
      if (mode === 'delivery') {
        await Promise.resolve()
        expect(stream.retry('editor')).toBe(true)
      }
      expect(stream.finish()).toEqual([])
      expect(view).toHaveBeenCalledTimes(2)
      stream.dispose()
    },
  )

  it('checks duplicate IDs when removing a gap exposes another complete host', async () => {
    const root = document.createElement('main')
    root.innerHTML = await render(streamBoundary('editor', () => 'saved'))
    root.insertAdjacentHTML(
      'beforeend',
      '<div data-bingox-boundary="editor">other</div><i></i><!--bx:ready-->',
    )
    const view = vi.fn(() => 'saved')
    const onError = vi.fn()
    const stream = hydrateStream(root, { editor: view }, { onError })
    root.querySelector('i')!.remove()
    expect(stream.finish()).toEqual([])
    expect(view).toHaveBeenCalledOnce()
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: 'render', boundary: 'editor' }),
    )
    stream.dispose()
    expect(root.textContent).toBe('other')
  })

  describe.each(['bind:value', 'bind:committed'])('%s boundary ownership', (binding) => {
    const markup = '<input name="customer" value="server">'
    function editor(waiting: boolean) {
      const root = document.createElement('main')
      root.innerHTML = '<div data-bingox-boundary="a">' + markup + '</div><!--bx:ready-->'
      const host = root.firstElementChild!
      const old = host.querySelector('input')!
      const a = signal('server')
      const b = signal('server')
      const write = vi.fn((next: unknown) => {
        b.value = String(next)
      })
      const cleanup = vi.fn()
      const stream = hydrateStream(root, {
        a() {
          if (waiting) throw Error('Waiting for data')
          onCleanup(cleanup)
          return h('input', { name: 'customer', [binding]: a }, [])
        },
        b: () => h('input', { name: 'customer', [binding]: [() => b.value, write] }, []),
      })
      old.value = 'draft A'
      old.dispatchEvent(new Event('input', { bubbles: true }))
      return {
        root,
        host,
        old,
        a,
        b,
        write,
        cleanup,
        stream,
        ready() {
          waiting = false
        },
      }
    }

    it.each([true, false])(
      'does not transfer edits on rename (unavailable = %s)',
      async (waiting) => {
        const { host, a, b, write, stream } = editor(waiting)
        host.setAttribute('data-bingox-boundary', 'b')
        await Promise.resolve()
        expect(stream.retry('b')).toBe(true)
        expect(write).not.toHaveBeenCalled()
        expect(a.value).toBe(waiting ? 'server' : 'draft A')
        expect(b.value).toBe('server')
        expect(host.querySelector('input')!.value).toBe('server')
        stream.dispose()
      },
    )

    function successor(write: (next: unknown) => void) {
      return h('input', { name: 'customer', [binding]: [() => 'account B', write] }, [])
    }

    const release = (host: Element) => mount(() => null, host)()
    const waiting = () => {
      throw Error('Waiting for data')
    }

    function retainedEditor(views: Record<string, () => unknown>) {
      const root = document.createElement('main')
      root.innerHTML = ['a', 'b', 'c', 'd']
        .map((id) => '<div data-bingox-boundary="' + id + '"></div><!--bx:ready-->')
        .join('')
      const [a, b, c] = root.children
      const field = document.createElement('input')
      field.name = 'customer'
      field.value = 'private A'
      const write = vi.fn()
      const stream = hydrateStream(root, {
        a: () => null,
        b: () => successor(write),
        c: () => null,
        d: () => null,
        ...views,
      })
      function checkTransfer() {
        b.append(field)
        expect(stream.retry('b')).toBe(true)
        expect(write).not.toHaveBeenCalled()
        expect(b.firstChild).not.toBe(field)
        expect(b.querySelector('input')!.value).toBe('account B')
      }
      return { a, b, c, field, stream, write, checkTransfer }
    }

    it('allows the original region to reclaim its retained field after a takeover', () => {
      const { b, field, stream, write } = retainedEditor({})
      try {
        expect(stream.finish()).toEqual([])
        field.value = 'draft B'
        b.append(field)
        release(b)
        b.append(field)
        expect(stream.retry('b')).toBe(true)
        expect(b.firstChild).toBe(field)
        expect(write).toHaveBeenCalledWith('draft B')
      } finally {
        stream.dispose()
      }
    })

    it.each(['pending', 'remove', 'rename', 'all active', 'all active B first', 'nested'])(
      'remembers a raw field when both live regions lose their mounts (%s)',
      async (mode) => {
        const active = mode.startsWith('all active') || mode === 'nested'
        const { a, b, c, field, stream, checkTransfer } = retainedEditor(
          active ? {} : { c: waiting },
        )
        try {
          expect(stream.finish()).toEqual(active ? [] : ['c'])
          if (mode === 'remove') c.remove()
          if (mode === 'rename') c.setAttribute('data-bingox-boundary', 'other')
          await Promise.resolve()
          const parent = mode === 'nested' ? a.appendChild(document.createElement('section')) : a
          parent.append(field)
          await Promise.resolve()
          if (mode === 'all active B first') {
            release(b)
            release(a)
          } else {
            release(a)
            release(b)
          }
          checkTransfer()
        } finally {
          stream.dispose()
        }
      },
    )

    it.each(['observer', 'finish', 'finish after observer'])(
      'keeps queued field ownership when the last pending host detaches (%s)',
      async (mode) => {
        const { a, b, field, stream, checkTransfer } = retainedEditor({ a: waiting })
        try {
          expect(stream.finish()).toEqual(['a'])
          a.append(field)
          a.remove()
          if (mode !== 'finish') await Promise.resolve()
          if (mode !== 'observer') expect(stream.finish()).toEqual(['a'])
          release(b)
          checkTransfer()
        } finally {
          stream.dispose()
        }
      },
    )

    it.each(['sibling pending', 'last retry'])(
      'keeps ownership of a raw field inserted and removed during a retry (%s)',
      (mode) => {
        let park = false
        const { a, b, c, field, stream, checkTransfer } = retainedEditor({
          c() {
            if (park) {
              a.append(field)
              field.remove()
            }
            return null
          },
          d: mode === 'sibling pending' ? waiting : () => null,
        })
        try {
          expect(stream.finish()).toEqual(mode === 'sibling pending' ? ['d'] : [])
          release(c)
          park = true
          expect(stream.retry('c')).toBe(true)
          release(b)
          checkTransfer()
        } finally {
          stream.dispose()
        }
      },
    )

    it.each(['delivery', 'finish'])(
      'isolates a conditional field inserted before a rename in one batch (%s)',
      async (mode) => {
        const root = document.createElement('main')
        root.innerHTML = '<div data-bingox-boundary="a"><section></section></div><!--bx:ready-->'
        const host = root.firstElementChild!
        const show = signal(false)
        const a = signal('account A')
        const write = vi.fn()
        const stream = hydrateStream(root, {
          a: () =>
            h('section', null, [
              () => show.value && h('input', { name: 'customer', [binding]: a }, []),
            ]),
          b: () => h('section', null, [successor(write)]),
        })
        show.value = true
        if (mode === 'finish') flushSync()
        else await Promise.resolve()
        const old = host.querySelector('input')!
        expect(old.value).toBe('account A')
        expect(old.defaultValue).toBe('')
        host.setAttribute('data-bingox-boundary', 'b')
        if (mode === 'delivery') await Promise.resolve()
        expect(stream.finish()).toEqual(['a'])
        expect(stream.retry('b')).toBe(true)
        expect(write).not.toHaveBeenCalled()
        expect(host.querySelector('input')).not.toBe(old)
        expect(host.querySelector('input')!.value).toBe('account B')
        stream.dispose()
      },
    )

    it.each([false, true])(
      'keeps the insertion ID when moving a nested field after rename (fresh = %s)',
      (fresh) => {
        const root = document.createElement('main')
        root.innerHTML = '<div data-bingox-boundary="a"></div>'
        const host = root.firstElementChild!
        const write = vi.fn()
        const stream = hydrateStream(root, { a: () => null, b: () => successor(write) })
        const wrapper = document.createElement('section')
        wrapper.innerHTML = markup
        wrapper.querySelector('input')!.value = 'draft A'
        host.append(wrapper)
        host.setAttribute('data-bingox-boundary', 'b')
        if (fresh) {
          wrapper.innerHTML = markup
          wrapper.querySelector('input')!.value = 'draft B'
        }
        const field = wrapper.querySelector('input')!
        host.replaceChildren(field)
        root.append(document.createComment('bx:ready'))
        expect(stream.finish()).toEqual(['a'])
        expect(write.mock.calls).toEqual(fresh ? [['draft B']] : [])
        expect(host.querySelector('input') === field).toBe(fresh)
        stream.dispose()
      },
    )

    it('tracks a field when its detached ancestors exchange places', () => {
      const root = document.createElement('main')
      root.innerHTML = '<div data-bingox-boundary="a"><section><div></div></section></div>'
      const host = root.firstElementChild!
      const outer = host.firstElementChild!
      const inner = outer.firstElementChild!
      const write = vi.fn()
      const stream = hydrateStream(root, {
        a: () => null,
        b: () => h('div', null, [h('section', null, [successor(write)])]),
      })
      outer.insertAdjacentHTML('beforeend', markup)
      outer.querySelector('input')!.value = 'draft A'
      outer.remove()
      inner.remove()
      inner.append(outer)
      host.setAttribute('data-bingox-boundary', 'b')
      host.append(inner)
      root.append(document.createComment('bx:ready'))
      expect(stream.finish()).toEqual(['a'])
      expect(write).not.toHaveBeenCalled()
      expect(host.querySelector('input')!.value).toBe('account B')
      stream.dispose()
    })

    it.each(['static', 'parked field', 'parked wrapper', 'parked host'])(
      'remembers the first named region across deliveries (%s)',
      async (mode) => {
        const root = document.createElement('main')
        root.innerHTML = '<aside></aside><div data-bingox-boundary="a"></div>'
        const host = root.lastElementChild!
        const field = document.createElement('input')
        field.name = 'customer'
        if (mode === 'static') root.firstElementChild!.append(field)
        const write = vi.fn()
        const stream = hydrateStream(root, { a: () => null, b: () => successor(write) })
        if (mode === 'parked wrapper') {
          const wrapper = document.createElement('section')
          wrapper.append(field)
          host.append(wrapper)
          wrapper.remove()
        } else {
          host.append(field)
          if (mode === 'parked field') field.remove()
          if (mode === 'parked host') host.remove()
        }
        await Promise.resolve()
        field.value = 'draft A'
        host.setAttribute('data-bingox-boundary', 'b')
        if (!host.parentNode) root.append(host)
        if (field.parentNode !== host) host.append(field)
        root.append(document.createComment('bx:ready'))
        expect(stream.finish()).toEqual(['a'])
        expect(write).not.toHaveBeenCalled()
        expect(host.querySelector('input')!.value).toBe('account B')
        stream.dispose()
      },
    )

    it.each(['view', 'mismatch', 'error', 'empty', 'retry'])(
      'abandons a stale claim when the host changes ID during %s',
      async (mode) => {
        const root = document.createElement('main')
        root.innerHTML =
          '<div data-bingox-boundary="a"><span>old</span><section><input name="note"></section></div><!--bx:ready-->'
        const host = root.firstElementChild!
        const field = document.createElement('input')
        field.name = 'note'
        field.value = mode === 'empty' ? '' : 'draft B'
        const a = signal('account A')
        const b = signal('account B')
        const cleanup = vi.fn()
        const errors: string[] = []
        let waiting = mode === 'retry'
        function rename() {
          if (host.getAttribute('data-bingox-boundary') !== 'a') return
          host.setAttribute('data-bingox-boundary', 'b')
          host.querySelector('section')!.replaceChildren(field)
        }
        const render = (value: typeof a) => [
          h('span', null, ['new']),
          h('section', null, [h('input', { name: 'note', [binding]: value }, [])]),
        ]
        const stream = hydrateStream(
          root,
          {
            a() {
              if (waiting) throw Error('Waiting for data')
              onCleanup(cleanup)
              if (mode === 'view') rename()
              return render(a)
            },
            b: () => render(b),
          },
          {
            onMismatch() {
              if (mode !== 'error') rename()
            },
            onError(event) {
              if (event.kind !== 'mismatch') errors.push(event.kind)
              else if (mode === 'error') rename()
            },
          },
        )
        if (waiting) {
          waiting = false
          expect(stream.retry('a')).toBe(false)
        }
        await Promise.resolve()
        expect(stream.finish()).toEqual(['a'])
        expect(host.querySelector('input')).toBe(field)
        expect(a.value).toBe('account A')
        expect(b.value).toBe(mode === 'empty' ? 'account B' : 'draft B')
        expect(field.value).toBe(b.value)
        expect(cleanup).toHaveBeenCalledOnce()
        expect(errors).toEqual(mode === 'retry' ? ['render'] : [])
        a.value = 'stale'
        flushSync()
        expect(field.value).toBe(b.value)
        stream.dispose()
      },
    )

    it.each(['view', 'onMismatch', 'onError', 'pending', 'after finish', 'fresh', 'same ID'])(
      'checks a field moved during the destination retry (%s)',
      (mode) => {
        const root = document.createElement('main')
        root.innerHTML =
          '<div data-bingox-boundary="a"></div>' +
          '<div data-bingox-boundary="b"><span>old</span><section></section></div><!--bx:ready-->'
        const source = root.firstElementChild!
        const place = root.querySelector('section')!
        const field = document.createElement('input')
        field.name = 'customer'
        const local = mode === 'fresh' || mode === 'same ID'
        field.value = local ? 'draft B' : 'draft A'
        if (mode === 'same ID') place.after(field)
        else if (!local && mode !== 'pending') source.append(field)
        const model = signal('account B')
        const write = vi.fn((value: unknown) => {
          model.value = String(value)
        })
        let waiting = true
        const stream = hydrateStream(
          root,
          {
            b() {
              if (waiting) throw Error('Waiting for data')
              if (mode === 'view') place.append(field)
              return [
                h('span', null, ['new']),
                h('section', null, [
                  h('input', { name: 'customer', [binding]: [() => model.value, write] }, []),
                ]),
              ]
            },
          },
          {
            onError({ kind }) {
              if (kind === 'mismatch' && mode === 'onError') place.append(field)
            },
            onMismatch({ kind }) {
              if (kind !== 'text' || mode === 'onError' || mode === 'view') return
              if (mode === 'pending') source.append(field)
              place.append(field)
            },
          },
        )
        try {
          if (mode === 'after finish') expect(stream.finish()).toEqual(['b'])
          waiting = false
          expect(stream.retry('b')).toBe(true)
          expect(stream.finish()).toEqual([])
          expect(write.mock.calls).toEqual(local ? [['draft B']] : [])
          const current = place.querySelector('input')!
          expect(current === field).toBe(local)
          expect(current.value).toBe(local ? 'draft B' : 'account B')
          current.value = 'edited'
          current.dispatchEvent(new Event('input', { bubbles: true }))
          expect(model.value).toBe('edited')
        } finally {
          stream.dispose()
        }
      },
    )

    it.each(['before', 'during', 'fresh'])(
      'isolates a live conditional field created after finish (%s retry)',
      (move) => {
        const root = document.createElement('main')
        root.innerHTML =
          '<div data-bingox-boundary="a"></div><!--bx:ready-->' +
          '<div data-bingox-boundary="b"><section></section></div><!--bx:ready-->'
        const place = root.querySelector('section')!
        const visible = signal(false)
        const a = signal('account A')
        const b = signal('account B')
        let waiting = true
        let field: HTMLInputElement
        const stream = hydrateStream(root, {
          a: () => () => visible.value && h('input', { name: 'customer', [binding]: a }, []),
          b() {
            if (waiting) throw Error('Waiting for data')
            if (move === 'during') place.append(field)
            return h('section', null, [h('input', { name: 'customer', [binding]: b }, [])])
          },
        })
        try {
          expect(stream.finish()).toEqual(['b'])
          visible.value = true
          flushSync()
          field = root.querySelector('input')!
          field.value = 'private A'
          field.dispatchEvent(new Event('input', { bubbles: true }))
          expect(a.value).toBe('private A')
          if (move === 'before') place.append(field)
          if (move === 'fresh') {
            const local = document.createElement('input')
            local.name = 'customer'
            local.value = 'draft B'
            place.append(local)
          }
          waiting = false
          expect(stream.retry('b')).toBe(true)
          const current = place.querySelector('input')!
          expect(current).not.toBe(field)
          expect(b.value).toBe(move === 'fresh' ? 'draft B' : 'account B')
          expect(current.value).toBe(b.value)
          current.value = 'edited B'
          current.dispatchEvent(new Event('input', { bubbles: true }))
          expect([a.value, b.value]).toEqual(['private A', 'edited B'])
          expect(stream.finish()).toEqual([])
        } finally {
          stream.dispose()
        }
        field.value = 'disposed'
        field.dispatchEvent(new Event('input'))
        expect(a.value).toBe('private A')
      },
    )

    it('owns a repaired control before its ref retries another region after finish', () => {
      const root = document.createElement('main')
      root.innerHTML =
        '<div data-bingox-boundary="a"></div><!--bx:ready-->' +
        '<div data-bingox-boundary="b"></div><!--bx:ready-->'
      const a = signal('account A')
      const b = signal('account B')
      let waiting = true
      let active = false
      function move(field: HTMLInputElement) {
        root.lastElementChild!.append(field)
        active = stream.retry('b')
      }
      const stream = hydrateStream(root, {
        a() {
          if (waiting) throw Error('Waiting for A')
          return h('input', { [binding]: a, ref: () => move }, [])
        },
        b() {
          if (waiting) throw Error('Waiting for B')
          return h('input', { [binding]: b }, [])
        },
      })
      try {
        expect(stream.finish()).toEqual(['a', 'b'])
        waiting = false
        expect(stream.retry('a')).toBe(true)
        expect(active).toBe(true)
        expect(b.value).toBe('account B')
        const current = root.querySelector('input')!
        current.value = 'edited B'
        current.dispatchEvent(new Event('input'))
        expect([a.value, b.value]).toEqual(['account A', 'edited B'])
      } finally {
        stream.dispose()
      }
    })

    it('checks pending moves on retry without activating other pending regions early', async () => {
      const root = document.createElement('main')
      root.innerHTML =
        '<div data-bingox-boundary="a"></div><div data-bingox-boundary="b"></div><!--bx:ready-->'
      const host = root.lastElementChild!
      const write = vi.fn()
      const sibling = vi.fn(() => 'ready')
      let waiting = true
      const stream = hydrateStream(root, {
        a: () => null,
        b() {
          if (waiting) throw Error('Waiting for data')
          return successor(write)
        },
        c: sibling,
      })
      const field = document.createElement('input')
      field.name = 'customer'
      field.value = 'draft A'
      root.firstElementChild!.append(field)
      host.append(field)
      root.insertAdjacentHTML(
        'beforeend',
        '<div data-bingox-boundary="c">ready</div><!--bx:ready-->',
      )
      waiting = false
      expect(stream.retry('b')).toBe(true)
      expect(write).not.toHaveBeenCalled()
      expect(host.querySelector('input')!.value).toBe('account B')
      expect(sibling).not.toHaveBeenCalled()
      await Promise.resolve()
      expect(sibling).toHaveBeenCalledOnce()
      expect(stream.finish()).toEqual(['a'])
      stream.dispose()
    })

    it.each(['initial', 'delivery', 'finish'])(
      'checks a sibling inserted and renamed by an earlier diagnostic (%s)',
      async (mode) => {
        const root = document.createElement('main')
        const html =
          '<div data-bingox-boundary="x"></div><!--bx:ready--><div data-bingox-boundary="a"></div><!--bx:ready-->'
        if (mode === 'initial') root.innerHTML = html
        const write = vi.fn()
        const stream = hydrateStream(
          root,
          {
            x() {
              throw Error('Waiting for data')
            },
            a: () => null,
            b: () => successor(write),
          },
          {
            onError({ kind, boundary }) {
              if (kind !== 'render' || boundary !== 'x') return
              const host = root.lastElementChild!
              host.innerHTML = markup
              host.querySelector('input')!.value = 'draft A'
              host.setAttribute('data-bingox-boundary', 'b')
            },
          },
        )
        if (mode !== 'initial') root.innerHTML = html
        if (mode === 'delivery') await Promise.resolve()
        expect(stream.finish()).toEqual(['x', 'a'])
        expect(write).not.toHaveBeenCalled()
        expect(root.querySelector('input')!.value).toBe('account B')
        stream.dispose()
      },
    )

    it('protects parsed fields before invoking the first error handler', () => {
      const root = document.createElement('main')
      root.innerHTML = '<div data-bingox-boundary="a">' + markup + '</div><!--bx:ready-->'
      const host = root.firstElementChild!
      host.querySelector('input')!.value = 'draft A'
      const write = vi.fn()
      const stream = hydrateStream(
        root,
        {
          a() {
            throw Error('Waiting for data')
          },
          b: () => successor(write),
        },
        {
          onError({ boundary, kind }) {
            if (boundary === 'a' && kind === 'render')
              host.setAttribute('data-bingox-boundary', 'b')
          },
        },
      )
      expect(stream.finish()).toEqual(['a'])
      expect(write).not.toHaveBeenCalled()
      expect(host.querySelector('input')!.value).toBe('account B')
      stream.dispose()
    })

    it.each(['same ID', 'rename', 'late host'])(
      'keeps a draft with its original ID while waiting for the marker (%s)',
      (mode) => {
        const root = document.createElement('main')
        const html = '<div data-bingox-boundary="a">' + markup + '</div>'
        if (mode !== 'late host') root.innerHTML = html
        const a = signal('server')
        const first = vi.fn(() => h('input', { name: 'customer', [binding]: a }, []))
        const write = vi.fn()
        const stream = hydrateStream(root, {
          a: first,
          b: () => successor(write),
        })
        if (mode === 'late host') root.innerHTML = html
        const host = root.firstElementChild!
        const old = host.querySelector('input')!
        old.value = 'draft A'
        old.dispatchEvent(new Event('input', { bubbles: true }))
        expect(first).not.toHaveBeenCalled()
        const same = mode === 'same ID'
        if (!same) host.setAttribute('data-bingox-boundary', 'b')
        root.append(document.createComment('bx:ready'))
        expect(stream.finish()).toEqual([same ? 'b' : 'a'])
        expect(write).not.toHaveBeenCalled()
        expect(first).toHaveBeenCalledTimes(same ? 1 : 0)
        expect(a.value).toBe(same ? 'draft A' : 'server')
        expect(host.querySelector('input') === old).toBe(same)
        expect(host.querySelector('input')!.value).toBe(same ? 'draft A' : 'account B')
        stream.dispose()
      },
    )

    it('protects a field inserted while the original view is waiting', async () => {
      const { host, write, stream } = editor(true)
      host.innerHTML = markup
      await Promise.resolve()
      host.querySelector('input')!.value = 'another edit'
      host.setAttribute('data-bingox-boundary', 'b')
      expect(stream.finish()).toEqual(['a'])
      expect(write).not.toHaveBeenCalled()
      stream.dispose()
    })

    it('recovers an edit on same-ID retry', () => {
      const { host, old, a, ready, write, stream } = editor(true)
      expect(stream.finish()).toEqual(['a', 'b'])
      ready()
      expect(stream.retry('a')).toBe(true)
      expect(host.querySelector('input')).toBe(old)
      expect(a.value).toBe('draft A')
      expect(write).not.toHaveBeenCalled()
      stream.dispose()
    })

    it.each([false, true])(
      'preserves a moved host renamed by an earlier sibling (wait = %s)',
      async (wait) => {
        const root = document.createElement('main')
        document.body.append(root)
        root.innerHTML = '<div data-bingox-boundary="a">old</div><!--bx:ready-->'
        const host = root.firstElementChild!
        const marker = host.nextSibling!
        const field = document.createElement('input')
        field.value = 'draft B'
        const model = signal('model B')
        const cleanup = vi.fn()
        const onError = vi.fn()
        const stream = hydrateStream(
          root,
          {
            a() {
              onCleanup(cleanup)
              return 'old'
            },
            x() {
              host.setAttribute('data-bingox-boundary', 'b')
              host.replaceChildren(field)
              field.focus()
              field.setSelectionRange(1, 4)
              return null
            },
            b: () => h('input', { [binding]: model }, []),
          },
          { onError },
        )
        try {
          root.insertAdjacentHTML(
            'beforeend',
            '<div data-bingox-boundary="x"></div><!--bx:ready-->',
          )
          root.append(host, marker)
          if (wait) await Promise.resolve()
          expect(stream.finish()).toEqual(['a'])
          expect(stream.retry('b')).toBe(true)
          expect(cleanup).toHaveBeenCalledOnce()
          expect(onError).not.toHaveBeenCalled()
          expect(host.firstChild).toBe(field)
          expect(document.activeElement).toBe(field)
          expect([field.selectionStart, field.selectionEnd]).toEqual([1, 4])
          expect(model.value).toBe('draft B')
          field.value = 'edited'
          field.dispatchEvent(new Event('input', { bubbles: true }))
          expect(model.value).toBe('edited')
          stream.dispose()
          expect(host.firstChild).toBeNull()
          expect(cleanup).toHaveBeenCalledOnce()
        } finally {
          stream.dispose()
          root.remove()
        }
      },
    )

    it.each(['b', 'unknown'])(
      'keeps the new control connected when renamed to %s',
      async (next) => {
        const { root, host, old, a, b, cleanup, stream } = editor(false)
        document.body.append(root)
        try {
          host.setAttribute('data-bingox-boundary', next)
          host.innerHTML = markup
          const field = host.querySelector('input')!
          field.value = 'draft B'
          field.focus()
          field.setSelectionRange(1, 4)
          await Promise.resolve()
          expect(cleanup).toHaveBeenCalledOnce()
          old.value = 'stale'
          old.dispatchEvent(new Event('input'))
          expect(a.value).toBe('draft A')
          expect(b.value).toBe(next === 'b' ? 'draft B' : 'server')
          expect(host.querySelector('input')).toBe(field)
          expect(field.value).toBe('draft B')
          expect(document.activeElement).toBe(field)
          expect([field.selectionStart, field.selectionEnd]).toEqual([1, 4])
          stream.dispose()
          if (next === 'unknown') expect(host.querySelector('input')).toBe(field)
        } finally {
          stream.dispose()
          root.remove()
        }
      },
    )
  })

  it.each(['view', 'mismatch', 'error'])(
    'owns a sibling retried synchronously from a %s independently',
    (cause) => {
      const root = document.createElement('main')
      root.innerHTML =
        '<div data-bingox-boundary="a"><span>old</span></div><!--bx:ready-->' +
        '<div data-bingox-boundary="b"><input></div><!--bx:ready-->'
      const field = root.querySelector('input')!
      field.value = 'draft'
      const note = signal('model')
      const cleanup = vi.fn()
      let waiting = true
      let retried = false
      function activate() {
        retried = stream.retry('b')
      }
      const stream: StreamHydration = hydrateStream(
        root,
        {
          a() {
            if (waiting || cause === 'error') throw Error('unavailable')
            if (cause === 'view') activate()
            return h('span', null, ['new'])
          },
          b() {
            if (waiting) throw Error('loading')
            onCleanup(cleanup)
            return h('input', { 'bind:value': note }, [])
          },
        },
        {
          onMismatch() {
            if (cause === 'mismatch') activate()
          },
          onError(context) {
            if (!waiting && cause === 'error' && context.boundary === 'a') activate()
          },
        },
      )
      waiting = false
      expect(stream.retry('a')).toBe(cause !== 'error')
      expect(retried).toBe(true)
      root.firstElementChild!.remove()
      expect(stream.finish()).toEqual(['a'])
      expect(stream.retry('b')).toBe(true)
      expect(cleanup).not.toHaveBeenCalled()
      expect(root.querySelector('input')).toBe(field)
      expect(note.value).toBe('draft')
      field.value = 'edited'
      field.dispatchEvent(new Event('input', { bubbles: true }))
      expect(note.value).toBe('edited')
      stream.dispose()
      expect(cleanup).toHaveBeenCalledOnce()
    },
  )

  it.each(['view', 'mismatch'])(
    'keeps a focused fallback installed after disposal from a %s',
    (cause) => {
      const root = document.createElement('main')
      document.body.append(root)
      root.innerHTML = '<div data-bingox-boundary="a"><b>old</b></div><!--bx:ready-->'
      const host = root.firstElementChild!
      const fallback = document.createElement('input')
      fallback.value = 'local text'
      const cleanup = vi.fn()
      let waiting = true
      function replace() {
        stream.dispose()
        host.replaceChildren(fallback)
        fallback.focus()
      }
      const stream: StreamHydration = hydrateStream(
        root,
        {
          a() {
            if (waiting) throw Error('loading')
            onCleanup(cleanup)
            if (cause === 'view') replace()
            return h('span', null, ['new'])
          },
        },
        { onMismatch: replace },
      )
      try {
        waiting = false
        expect(stream.retry('a')).toBe(false)
        expect(cleanup).toHaveBeenCalledOnce()
        expect(host.firstChild).toBe(fallback)
        expect(document.activeElement).toBe(fallback)
        expect(fallback.value).toBe('local text')
      } finally {
        stream.dispose()
        root.remove()
      }
    },
  )

  it.each(['view', 'mismatch', 'error', 'ref'])(
    'finishes a successor delivered by the final %s in the same turn',
    (cause) => {
      const root = document.createElement('main')
      const field = document.createElement('input')
      field.value = 'draft'
      const note = signal('model')
      function rename() {
        const host = root.firstElementChild!
        host.setAttribute('data-bingox-boundary', 'b')
        host.replaceChildren(field)
      }
      const stream = hydrateStream(
        root,
        {
          a() {
            if (cause === 'view') rename()
            return h('span', cause === 'ref' ? { ref: () => rename } : null, ['new'])
          },
          b: () => h('input', { 'bind:committed': note }, []),
        },
        {
          onMismatch() {
            if (cause === 'mismatch') rename()
          },
          onError(context) {
            if (cause === 'error' && context.kind === 'mismatch') rename()
          },
        },
      )
      root.innerHTML = '<div data-bingox-boundary="a"><span>old</span></div><!--bx:ready-->'
      expect(stream.finish()).toEqual(['a'])
      expect(stream.retry('b')).toBe(true)
      expect(root.querySelector('input')).toBe(field)
      expect(note.value).toBe('draft')
      field.value = 'edited'
      field.dispatchEvent(new Event('input', { bubbles: true }))
      expect(note.value).toBe('edited')
      stream.dispose()
    },
  )

  it('keeps the replacement controller registered after a reentrant disposal', () => {
    const root = document.createElement('main')
    const note = signal('model')
    let replacement: StreamHydration | undefined
    const stream: StreamHydration = hydrateStream(root, {
      a() {
        stream.dispose()
        replacement = hydrateStream(root, {
          a: () => h('input', { 'bind:value': note }, []),
        })
        return 'old'
      },
    })
    root.innerHTML = '<div data-bingox-boundary="a"><input></div><!--bx:ready-->'
    const field = root.querySelector('input')!
    stream.finish()
    field.value = 'edited'
    field.dispatchEvent(new Event('input'))
    expect(note.value).toBe('edited')
    replacement!.dispose()
    expect(root.querySelector('input')).toBeNull()
    field.value = 'ignored'
    field.dispatchEvent(new Event('input'))
    expect(note.value).toBe('edited')
  })

  it('invalidates a disposed mount instead of reporting a dead activation', () => {
    const root = document.createElement('main')
    root.innerHTML = '<div data-bingox-boundary="a">old</div><!--bx:ready-->'
    const view = vi.fn(() => 'old')
    const stream = hydrateStream(root, { a: view })
    const stop = mount(() => 'new', root.firstElementChild!)
    expect(stream.finish()).toEqual(['a'])
    expect(stream.retry('a')).toBe(true)
    expect(view).toHaveBeenCalledTimes(2)
    expect(root.textContent).toBe('old')
    stop()
    stream.dispose()
  })

  it('rechecks completion when a stale owner removes its marker during cleanup', () => {
    const root = document.createElement('main')
    root.innerHTML = '<div data-bingox-boundary="a"></div><!--bx:ready-->'
    const host = root.firstElementChild!
    const marker = host.nextSibling!
    const view = vi.fn(() => 'incomplete')
    const stream = hydrateStream(root, {
      a() {
        onCleanup(() => marker.remove())
        return null
      },
      x() {
        host.setAttribute('data-bingox-boundary', 'b')
        return null
      },
      b: view,
    })
    root.insertAdjacentHTML('beforeend', '<div data-bingox-boundary="x"></div><!--bx:ready-->')
    root.append(host, marker)
    expect(stream.finish()).toEqual(['a', 'b'])
    expect(stream.retry('b')).toBe(false)
    expect(view).not.toHaveBeenCalled()
    stream.dispose()
  })

  it('finishes the rest of a delivery and follows a later replacement from an error handler', async () => {
    const root = document.createElement('main')
    const model = signal('model')
    const field = document.createElement('input')
    field.value = 'draft'
    const calls: string[] = []
    let pending: string[] | undefined
    const stream = hydrateStream(
      root,
      {
        x() {
          calls.push('x')
          throw Error('Waiting for data')
        },
        a() {
          calls.push('a')
          const host = root.lastElementChild!
          if (!host.contains(field)) {
            const next = host.cloneNode() as Element
            next.append(field)
            host.replaceWith(next)
          }
          return h('input', { 'bind:value': model }, [])
        },
      },
      {
        onError({ boundary, kind }) {
          if (boundary === 'x' && kind === 'render') pending = stream.finish()
        },
      },
    )
    try {
      root.innerHTML =
        '<div data-bingox-boundary="x"></div><!--bx:ready-->' +
        '<div data-bingox-boundary="a"></div><!--bx:ready-->'
      await Promise.resolve()
      expect(pending).toEqual(['x'])
      expect(stream.retry('a')).toBe(true)
      expect(calls).toEqual(['x', 'a', 'a'])
      expect(root.querySelector('input')).toBe(field)
      expect(model.value).toBe('draft')
      field.value = 'edited'
      field.dispatchEvent(new Event('input'))
      expect(model.value).toBe('edited')
    } finally {
      stream.dispose()
    }
  })

  it('keeps composition tracking for a later sibling when an earlier error finishes a delivery', async () => {
    const root = document.createElement('main')
    const write = vi.fn()
    const remove = vi.spyOn(Element.prototype, 'removeEventListener')
    const removed = () => remove.mock.contexts.filter((target) => target === root)
    let waiting = true
    const stream = hydrateStream(
      root,
      {
        x() {
          if (waiting) throw Error('Waiting for X')
          return null
        },
        a() {
          if (waiting) throw Error('Waiting for A')
          return h('input', { 'bind:committed': [() => 'model', write] }, [])
        },
      },
      {
        onError({ boundary, kind }) {
          if (boundary === 'x' && kind === 'render') stream.finish()
        },
      },
    )
    try {
      root.innerHTML =
        '<div data-bingox-boundary="x"></div><!--bx:ready-->' +
        '<div data-bingox-boundary="a"><input></div><!--bx:ready-->'
      await Promise.resolve()
      waiting = false
      expect(stream.retry('x')).toBe(true)
      expect(removed()).toHaveLength(0)
      const field = root.querySelector('input')!
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      field.value = 'preedit'
      field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
      expect(stream.retry('a')).toBe(true)
      expect(removed()).toHaveLength(4)
      expect(root.querySelector('input')).toBe(field)
      expect(field.value).toBe('preedit')
      expect(write).not.toHaveBeenCalled()
      field.value = 'confirmed'
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      expect(write.mock.calls).toEqual([['confirmed']])
      expect(stream.finish()).toEqual([])
    } finally {
      stream.dispose()
      remove.mockRestore()
    }
  })

  it.each(['observer', 'manual', 'outer'])(
    'activates a same-ID replacement after the failed view rolls back (%s)',
    async (trigger) => {
      const root = document.createElement('main')
      const html = '<div data-bingox-boundary="a">old</div><!--bx:ready-->'
      if (trigger === 'manual') root.innerHTML = html
      const account = createContext('guest')
      const events: string[] = []
      let pending: string[] | undefined
      let stream: StreamHydration | undefined
      stream = hydrateStream(
        root,
        {
          a() {
            if (!stream) throw Error('Wait for manual retry')
            if (root.firstElementChild!.textContent === 'old') {
              account.provide('private')
              onCleanup(() => events.push('rollback'))
              throw Error('Replace this host')
            }
            events.push(account.use())
            return 'ready'
          },
        },
        {
          onError({ kind, target }) {
            if (!stream || kind !== 'render') return
            target!.replaceWith(target!.cloneNode())
            pending = stream.finish()
            events.push(account.use())
          },
        },
      )
      try {
        if (trigger === 'manual') stream.retry('a')
        else root.innerHTML = html
        if (trigger === 'outer') expect(stream.finish()).toEqual([])
        if (trigger === 'observer') await Promise.resolve()
        expect(pending).toEqual(['a'])
        expect(root.textContent).toBe('ready')
        expect(stream.finish()).toEqual([])
        expect(stream.retry('a')).toBe(true)
        expect(events).toEqual(['private', 'rollback', 'guest'])
      } finally {
        stream.dispose()
      }
    },
  )

  it('keeps the first replacement when a failed host is replaced by duplicate IDs', async () => {
    const root = document.createElement('main')
    const errors: unknown[] = []
    const stream = hydrateStream(
      root,
      {
        a() {
          if (root.firstElementChild!.textContent === 'old') throw Error('Replace this host')
          return 'ready'
        },
      },
      {
        onError({ kind, target, error }) {
          if (kind !== 'render') return
          if (target!.textContent === 'old') {
            root.replaceChildren(
              target!.cloneNode(),
              document.createComment('bx:ready'),
              target!.cloneNode(),
              document.createComment('bx:ready'),
            )
            stream.finish()
          } else errors.push(error)
        },
      },
    )
    try {
      root.innerHTML = '<div data-bingox-boundary="a">old</div><!--bx:ready-->'
      await Promise.resolve()
      expect(stream.finish()).toEqual([])
      expect(root.firstElementChild!.textContent).toBe('ready')
      expect(root.lastElementChild!.textContent).toBe('')
      expect(errors).toEqual([Error('BingoX: duplicate stream boundary a')])
    } finally {
      stream.dispose()
    }
  })

  it('rechecks the replacement marker after rollback removes it', async () => {
    const root = document.createElement('main')
    const view = vi.fn(() => {
      const marker = root.lastChild!
      onCleanup(() => marker.remove())
      throw Error('Replace this host')
    })
    const stream = hydrateStream(
      root,
      { a: view },
      {
        onError({ kind, target }) {
          if (kind !== 'render') return
          target!.replaceWith(target!.cloneNode())
          stream.finish()
        },
      },
    )
    try {
      root.innerHTML = '<div data-bingox-boundary="a"></div><!--bx:ready-->'
      await Promise.resolve()
      expect(stream.finish()).toEqual(['a'])
      expect(view).toHaveBeenCalledOnce()
      expect(stream.retry('a')).toBe(false)
    } finally {
      stream.dispose()
    }
  })

  it('bounds repeated same-ID handoffs when the first failed host starts the drain', async () => {
    const root = document.createElement('main')
    const first = document.createElement('div')
    first.setAttribute('data-bingox-boundary', 'a')
    const second = first.cloneNode()
    let calls = 0
    const stream = hydrateStream(
      root,
      {
        a() {
          if (++calls < 10) throw Error('Replace this host')
          return 'unexpected'
        },
      },
      {
        onError({ kind, target }) {
          if (kind !== 'render') return
          target!.replaceWith(target === first ? second : first)
          stream.finish()
        },
      },
    )
    try {
      root.append(first, document.createComment('bx:ready'))
      await Promise.resolve()
      expect(stream.finish()).toEqual(['a'])
      expect(calls).toBeGreaterThan(1)
      expect(calls).toBeLessThan(10)
    } finally {
      stream.dispose()
    }
  })

  describe.each(['sibling pending', 'all active'])('lost mount after finish (%s)', (phase) => {
    function editor() {
      const root = document.createElement('main')
      root.innerHTML =
        '<div data-bingox-boundary="a"></div><!--bx:ready-->' +
        '<div data-bingox-boundary="b"></div><!--bx:ready-->' +
        '<div data-bingox-boundary="c"></div><!--bx:ready-->'
      const source = root.children[0]
      const host = root.children[1]
      const model = signal('account B')
      const late = vi.fn(() => 'late')
      let waiting = phase === 'sibling pending'
      const stream = hydrateStream(root, {
        a: () => null,
        b: () => h('input', { name: 'customer', 'bind:committed': model }, []),
        c() {
          if (waiting) throw Error('Waiting for C')
          return null
        },
        late,
      })
      expect(stream.finish()).toEqual(waiting ? ['c', 'late'] : ['late'])
      const retrySibling = () => {
        waiting = false
        expect(stream.retry('c')).toBe(true)
      }
      return { root, host, source, model, stream, retrySibling, late }
    }

    it.each(['before takeover', 'during retry window'])(
      'retains the original owner of an input inserted %s',
      async (when) => {
        const { source, host, stream, retrySibling, model } = editor()
        try {
          const field = document.createElement('input')
          field.name = 'customer'
          field.value = 'account A'
          if (when === 'before takeover') source.append(field)
          mount(() => null, host)()
          retrySibling()
          if (when === 'during retry window') source.append(field)
          await Promise.resolve()
          host.append(field)
          expect(stream.retry('b')).toBe(true)
          expect(host.firstChild).not.toBe(field)
          expect(model.value).toBe('account B')
          expect(stream.finish()).toEqual(['late'])
        } finally {
          stream.dispose()
        }
      },
    )

    it('keeps compositions pending without restarting marker discovery and releases each retry', async () => {
      const { root, host, stream, retrySibling, model, late } = editor()
      const remove = vi.spyOn(Element.prototype, 'removeEventListener')
      const removed = () => remove.mock.contexts.filter((target) => target === root).length
      const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
      try {
        for (let i = 0; i < 2; i++) {
          mount(() => null, host)()
          if (i === 0)
            root.insertAdjacentHTML(
              'beforeend',
              '<div data-bingox-boundary="late"></div><!--bx:ready-->',
            )
          retrySibling()
          expect(stream.finish()).toEqual(['b', 'late'])
          expect(removed()).toBe(i * 4)
          const field = document.createElement('input')
          field.name = 'customer'
          host.append(field)
          field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
          field.value = 'preedit'
          field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
          await Promise.resolve()
          const previous = model.value
          expect(stream.retry('b')).toBe(true)
          expect(host.firstChild).toBe(field)
          expect(model.value).toBe(previous)
          expect(field.value).toBe('preedit')
          expect(removed()).toBe((i + 1) * 4)
          expect(disconnect).toHaveBeenCalledTimes(i + 1)
          field.value = 'confirmed ' + i
          field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
          expect(model.value).toBe(field.value)
          expect(stream.finish()).toEqual(['late'])
          expect(late).not.toHaveBeenCalled()
        }
      } finally {
        stream.dispose()
        disconnect.mockRestore()
        remove.mockRestore()
      }
    })

    it.each(['remove', 'rename', 'dispose'])(
      'stops field tracking when a pending host becomes unavailable (%s)',
      async (mode) => {
        const { host, stream, retrySibling } = editor()
        const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
        try {
          mount(() => null, host)()
          retrySibling()
          expect(disconnect).not.toHaveBeenCalled()
          if (mode === 'remove') host.remove()
          if (mode === 'rename') host.setAttribute('data-bingox-boundary', 'other')
          if (mode === 'dispose') stream.dispose()
          await Promise.resolve()
          expect(disconnect).toHaveBeenCalledOnce()
          expect(stream.retry('b')).toBe(false)
          stream.dispose()
          expect(disconnect).toHaveBeenCalledOnce()
        } finally {
          disconnect.mockRestore()
          stream.dispose()
        }
      },
    )
  })

  it('stops discovering markers at finish and removes field tracking after the last retry', async () => {
    const root = document.createElement('main')
    root.innerHTML = '<div data-bingox-boundary="a"></div><!--bx:ready-->'
    let waiting = true
    const late = vi.fn(() => 'late')
    const stream = hydrateStream(root, {
      a() {
        if (waiting) throw Error('Waiting')
        return 'ready'
      },
      late,
    })
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
    try {
      expect(stream.finish()).toEqual(['a', 'late'])
      expect(disconnect).toHaveBeenCalledOnce()
      root.insertAdjacentHTML('beforeend', '<div data-bingox-boundary="late"></div><!--bx:ready-->')
      await Promise.resolve()
      waiting = false
      expect(stream.retry('a')).toBe(true)
      expect(disconnect).toHaveBeenCalledTimes(2)
      expect(stream.finish()).toEqual(['late'])
      expect(late).not.toHaveBeenCalled()
      expect(disconnect).toHaveBeenCalledTimes(2)
    } finally {
      disconnect.mockRestore()
      stream.dispose()
    }
  })

  it('drains a same-ID replacement on the last marker', () => {
    const root = document.createElement('main')
    const successor = document.createElement('div')
    successor.setAttribute('data-bingox-boundary', 'a')
    const stream = hydrateStream(root, {
      a() {
        if (root.firstElementChild !== successor) root.firstElementChild!.replaceWith(successor)
        return 'new'
      },
    })
    root.innerHTML = '<div data-bingox-boundary="a"></div><!--bx:ready-->'
    expect(stream.finish()).toEqual([])
    expect(successor.textContent).toBe('new')
    stream.dispose()
  })

  it.each([2, 8])('drains %i same-ID replacements on the last marker', (count) => {
    const root = document.createElement('main')
    const model = signal('model')
    let calls = 0
    let field: HTMLInputElement
    const stream = hydrateStream(root, {
      a() {
        if (++calls <= count) {
          const successor = document.createElement('div')
          successor.setAttribute('data-bingox-boundary', 'a')
          field = document.createElement('input')
          field.value = 'draft ' + calls
          successor.append(field)
          root.firstElementChild!.replaceWith(successor)
        }
        return h('input', { 'bind:value': model }, [])
      },
    })
    root.innerHTML = '<div data-bingox-boundary="a"></div><!--bx:ready-->'
    expect(stream.finish()).toEqual([])
    expect(stream.retry('a')).toBe(true)
    expect(calls).toBe(count + 1)
    expect(root.querySelector('input')).toBe(field!)
    expect(model.value).toBe('draft ' + count)
    field!.value = 'edited'
    field!.dispatchEvent(new Event('input'))
    expect(model.value).toBe('edited')
    stream.dispose()
  })

  it('keeps the last complete host retryable when a view keeps creating fresh hosts', () => {
    const root = document.createElement('main')
    let replacing = true
    let calls = 0
    const stream = hydrateStream(root, {
      a() {
        if (replacing && ++calls < 2048) {
          const host = root.firstElementChild!
          host.replaceWith(host.cloneNode())
        }
        return 'ready'
      },
    })
    root.innerHTML = '<div data-bingox-boundary="a"></div><!--bx:ready-->'
    expect(stream.finish()).toEqual(['a'])
    expect(calls).toBeGreaterThan(1)
    expect(calls).toBeLessThan(2048)
    replacing = false
    expect(stream.retry('a')).toBe(true)
    expect(root.textContent).toBe('ready')
    expect(stream.finish()).toEqual([])
    stream.dispose()
  })

  it('bounds cyclic ID changes during finalization and leaves no active host', () => {
    const root = document.createElement('main')
    let calls = 0
    function rename(id: string) {
      if (++calls < 10) root.firstElementChild!.setAttribute('data-bingox-boundary', id)
      return 'stale'
    }
    const stream = hydrateStream(root, { a: () => rename('b'), b: () => rename('a') })
    root.innerHTML = '<div data-bingox-boundary="a"></div><!--bx:ready-->'
    expect(stream.finish()).toEqual(['a', 'b'])
    expect(calls).toBeGreaterThan(1)
    expect(calls).toBeLessThan(10)
    expect(stream.retry('a')).toBe(false)
    expect(stream.retry('b')).toBe(false)
    stream.dispose()
  })

  it('drains a late host before an existing marker exactly once at finish', () => {
    const root = document.createElement('main')
    root.innerHTML = '<!--bx:ready-->'
    const view = vi.fn(() => 'value')
    const stream = hydrateStream(root, { editor: view })
    root.insertAdjacentHTML('afterbegin', '<div data-bingox-boundary="editor">value</div>')
    expect(stream.finish()).toEqual([])
    expect(view).toHaveBeenCalledOnce()
    stream.dispose()
  })

  it('reports throwing reentrant disposal as cleanup and retains its host', async () => {
    const root = document.createElement('main')
    const failure = Error('cleanup')
    const errors: RenderErrorContext[] = []
    const stream: StreamHydration = hydrateStream(
      root,
      {
        editor() {
          onCleanup(() => {
            throw failure
          })
          stream.dispose()
          return 'value'
        },
      },
      {
        onError(error) {
          errors.push(error)
        },
      },
    )
    root.innerHTML = await render(streamBoundary('editor', () => 'value'))
    const host = root.firstElementChild
    await Promise.resolve()
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      phase: 'hydrate',
      kind: 'cleanup',
      boundary: 'editor',
      target: host,
    })
    expect((errors[0]!.error as AggregateError).errors[0]).toBe(failure)
    expect(stream.retry('editor')).toBe(false)
  })

  it.each(['marker', 'field'])(
    'ignores late markers and retries a failed %s disconnect on disposal',
    async (mode) => {
      const root = document.createElement('main')
      const late = vi.fn(() => 'active')
      const onError = vi.fn()
      const stream = hydrateStream(root, { late }, { onError })
      const failure = Error('Disconnect failed')
      const original = MutationObserver.prototype.disconnect
      const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
      if (mode === 'field') disconnect.mockImplementationOnce(original)
      disconnect.mockImplementationOnce(() => {
        throw failure
      })
      try {
        expect(stream.finish()).toEqual(['late'])
        expect(disconnect).toHaveBeenCalledTimes(2)
        const failed = disconnect.mock.contexts[mode === 'field' ? 1 : 0]
        root.innerHTML = '<div data-bingox-boundary="late">fallback</div><!--bx:ready-->'
        await Promise.resolve()
        expect(late).not.toHaveBeenCalled()
        expect(root.textContent).toBe('fallback')
        expect(stream.finish()).toEqual(['late'])
        stream.dispose()
        stream.dispose()
        expect(disconnect).toHaveBeenCalledTimes(3)
        expect(disconnect.mock.contexts[2]).toBe(failed)
        expect(onError).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            phase: 'hydrate',
            kind: 'cleanup',
            target: root,
            error: failure,
          }),
        )
      } finally {
        disconnect.mockRestore()
        stream.dispose()
      }
    },
  )

  it.each(['preedit', 'observer'])(
    'releases subscriptions and the root even if %s cleanup fails',
    (mode) => {
      const root = document.createElement('form')
      root.innerHTML = '<div data-bingox-boundary="a"><input></div><!--bx:ready-->'
      const field = root.querySelector('input')!
      const model = signal('start')
      const cleanup = vi.fn()
      const onError = vi.fn()
      const stream = hydrateStream(
        root,
        {
          a() {
            onCleanup(cleanup)
            return h('input', { 'bind:value': model }, [])
          },
        },
        { onError },
      )
      const error = Error('stream cleanup')
      const remove = vi.spyOn(Element.prototype, 'removeEventListener')
      const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')
      const fail = () => {
        throw error
      }
      if (mode === 'preedit') remove.mockImplementationOnce(fail)
      else disconnect.mockImplementationOnce(fail)
      try {
        stream.dispose()
        stream.dispose()
        expect(onError).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ phase: 'hydrate', kind: 'cleanup', target: root, error }),
        )
        expect(disconnect).toHaveBeenCalledTimes(2)
        expect(remove.mock.contexts.filter((target) => target === root)).toHaveLength(4)
        expect(cleanup).toHaveBeenCalledOnce()
        field.value = 'after disposal'
        field.dispatchEvent(new Event('input'))
        expect(model.value).toBe('start')
        hydrateStream(root, {}).dispose()
      } finally {
        remove.mockRestore()
        disconnect.mockRestore()
      }
    },
  )

  it('cleans up all siblings when a boundary disposer throws', async () => {
    const root = document.createElement('main')
    root.innerHTML = await render(
      streamBoundary('a', () => ''),
      streamBoundary('b', () => ''),
    )
    const cleanup = vi.fn()
    const onError = vi.fn()
    const stream = hydrateStream(
      root,
      {
        a() {
          onCleanup(() => {
            throw new Error('dispose')
          })
        },
        b() {
          onCleanup(cleanup)
        },
      },
      { onError },
    )
    stream.dispose()
    expect(cleanup).toHaveBeenCalledOnce()
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'cleanup', boundary: 'a' }),
    )
    expect(root.textContent).toBe('')
  })

  it('cancels queued activation and permits reentrant disposal during a view', async () => {
    const root = document.createElement('main')
    const html = await render(streamBoundary('key', () => 'SSR'))
    const view = vi.fn()
    const first = hydrateStream(root, { key: view })
    root.innerHTML = html
    first.dispose()
    await Promise.resolve()
    expect(view).not.toHaveBeenCalled()
    expect(root.textContent).toBe('SSR')
    root.replaceChildren()
    const cleanup = vi.fn()
    const stream: StreamHydration = hydrateStream(root, {
      key: () => {
        onCleanup(cleanup)
        stream.dispose()
        return 'SSR'
      },
    })
    root.innerHTML = html
    await Promise.resolve()
    expect(cleanup).toHaveBeenCalledOnce()
    expect(stream.retry('key')).toBe(false)
  })
})
