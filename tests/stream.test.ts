// @vitest-environment node
import { getEventListeners } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { effect, flushSync, onCleanup } from 'bingox'
import {
  asyncComponent,
  component,
  defer,
  element,
  fragment,
  renderToStringAsync,
  listBlock,
  pipeToWritable,
  renderToStream,
  renderToString,
  signal,
  streamBoundary,
} from 'bingox/server'

describe('ordered server streaming', () => {
  it('pipes one section at a time and closes the destination after backpressure drains', async () => {
    const writes: string[] = []
    const events: string[] = []
    const release: Array<() => void> = []
    let closed = false
    const destination = new WritableStream<string>(
      {
        write(chunk) {
          writes.push(chunk)
          return new Promise<void>((resolve) => release.push(resolve))
        },
        close() {
          closed = true
        },
      },
      { highWaterMark: 1 },
    )
    const piping = pipeToWritable(renderToStream([() => 'one', () => 'two']), destination, {
      onEvent: (event) =>
        events.push(event.type + (event.type === 'write' ? `:${event.index}` : '')),
    })
    await vi.waitFor(() => expect(writes).toEqual(['one']))
    expect(release).toHaveLength(1)
    release.shift()!()
    await vi.waitFor(() => expect(writes).toEqual(['one', 'two']))
    release.shift()!()
    await expect(piping).resolves.toBeUndefined()
    expect(closed).toBe(true)
    expect(events).toEqual(['write:0', 'write:1', 'close'])
  })

  it('waits for an existing write before pulling and releases an open destination', async () => {
    let resume!: () => void
    const paused = new Promise<void>((resolve) => {
      resume = resolve
    })
    const writes: string[] = []
    const output = new WritableStream<string>({
      write(value) {
        writes.push(value)
        if (value === 'header') return paused
      },
    })
    const first = output.getWriter()
    const header = first.write('header')
    first.releaseLock()
    const view = vi.fn(() => 'body')
    const events: string[] = []
    const pending = pipeToWritable(renderToStream([view]), output, {
      close: false,
      onEvent: async (event) => {
        events.push(event.type)
        throw Error('observer rejected')
      },
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(view).not.toHaveBeenCalled()
    resume()
    await header
    await pending
    expect(output.locked).toBe(false)
    expect(events).toEqual(['write'])
    const last = output.getWriter()
    await last.write('footer')
    await last.close()
    last.releaseLock()
    expect(writes).toEqual(['header', 'body', 'footer'])
  })

  it('skips an already cancelled iterator and releases the writer on startup failure', async () => {
    const controller = new AbortController()
    const failure = Error('cannot open')
    const open = vi.fn(() => {
      throw failure
    })
    const source = { [Symbol.asyncIterator]: open }
    for (const reason of [failure, Error('cancelled')]) {
      if (reason !== failure) controller.abort(reason)
      const abort = vi.fn()
      const output = new WritableStream<string>({ abort })
      const onEvent = vi.fn()
      await expect(
        pipeToWritable(source, output, { signal: controller.signal, onEvent }),
      ).rejects.toBe(reason)
      expect(output.locked).toBe(false)
      expect(abort).toHaveBeenCalledWith(reason)
      expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'abort', error: reason })
    }
    expect(open).toHaveBeenCalledOnce()
  })

  it('preserves the producer error when return throws synchronously', async () => {
    const failure = Error('pull')
    const cleanup = vi.fn(() => {
      throw Error('cleanup')
    })
    const source = {
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(failure),
        return: cleanup,
      }),
    }
    const abort = vi.fn()
    const output = new WritableStream<string>({ abort })
    await expect(pipeToWritable(source, output)).rejects.toBe(failure)
    expect(cleanup).toHaveBeenCalledOnce()
    expect(abort).toHaveBeenCalledWith(failure)
    expect(output.locked).toBe(false)
  })

  it('does not pull when the destination has already closed', async () => {
    const output = new WritableStream<string>()
    await output.close()
    const view = vi.fn()
    await expect(pipeToWritable(renderToStream([view]), output)).rejects.toThrow(TypeError)
    expect(view).not.toHaveBeenCalled()
    expect(output.locked).toBe(false)
  })

  it.each([Error('socket'), undefined])(
    'interrupts a pending pull and preserves the sink failure (%s)',
    async (failure) => {
      let fail!: () => void
      const output = new WritableStream<string>({
        start(controller) {
          fail = () => controller.error(failure)
        },
      })
      let reject!: (error: Error) => void
      const pull = new Promise<IteratorResult<string>>((_, stop) => {
        reject = stop
      })
      const cleanup = vi.fn(async () => ({ done: true as const, value: undefined }))
      const source = {
        [Symbol.asyncIterator]: () => ({
          next() {
            fail()
            return pull
          },
          return: cleanup,
        }),
      }
      const onEvent = vi.fn()
      await expect(pipeToWritable(source, output, { onEvent })).rejects.toBe(failure)
      expect(output.locked).toBe(false)
      expect(cleanup).toHaveBeenCalledOnce()
      reject(Error('late data'))
      expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'abort', error: failure })
    },
  )

  it.each(['sink', 'request', 'pipe'])(
    'cancels a stalled nested render on %s failure and ignores late data',
    async (cause) => {
      const request = new AbortController()
      const pipe = new AbortController()
      const failure = Error(cause)
      let destination!: WritableStreamDefaultController
      const output = new WritableStream<string>({
        start(controller) {
          destination = controller
        },
      })
      let start!: () => void
      const started = new Promise<void>((resolve) => (start = resolve))
      let release!: () => void
      const load = new Promise<void>((resolve) => (release = resolve))
      const fallback = vi.fn()
      const late = vi.fn()
      const closed = vi.fn()
      const cleanup = vi.fn()
      let loaderSignal: AbortSignal | undefined
      async function* sections() {
        try {
          yield streamBoundary(
            'body',
            () => {
              onCleanup(cleanup)
              return defer((signal) => {
                loaderSignal = signal
                start()
                return load
              }, late)
            },
            fallback,
          )
        } finally {
          closed()
        }
      }
      const onEvent = vi.fn()
      const task = pipeToWritable(renderToStream(sections(), request.signal), output, {
        signal: pipe.signal,
        onEvent,
      })
      await started
      if (cause === 'sink') destination.error(failure)
      else if (cause === 'request') request.abort(failure)
      else pipe.abort(failure)
      await expect(task).rejects.toBe(failure)
      await new Promise((resolve) => setImmediate(resolve))
      expect(output.locked).toBe(false)
      expect(request.signal.aborted).toBe(cause === 'request')
      expect(loaderSignal?.reason).toBe(failure)
      expect(cleanup).toHaveBeenCalledOnce()
      expect(closed).toHaveBeenCalledOnce()
      release()
      await new Promise((resolve) => setImmediate(resolve))
      expect(late).not.toHaveBeenCalled()
      expect(fallback).not.toHaveBeenCalled()
      expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'abort', error: failure })
    },
  )

  it('cancels a blocked close without reporting late completion', async () => {
    const controller = new AbortController()
    const failure = Error('cancel close')
    let finish!: () => void
    const closing = new Promise<void>((resolve) => {
      finish = resolve
    })
    const output = new WritableStream<string>({
      close() {
        controller.abort(failure)
        return closing
      },
    })
    const onEvent = vi.fn()
    const result = pipeToWritable(renderToStream([]), output, {
      signal: controller.signal,
      onEvent,
    })
    await expect(result).rejects.toBe(failure)
    expect(output.locked).toBe(false)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    finish()
    await closing
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'abort', error: failure })
  })

  it('aborts the destination and source when a pipe request is cancelled', async () => {
    const controller = new AbortController()
    const aborted = vi.fn()
    const release: { current?: () => void } = {}
    const destination = new WritableStream<string>(
      {
        write() {
          return new Promise<void>((resolve) => {
            release.current = resolve
          })
        },
        abort: aborted,
      },
      { highWaterMark: 1 },
    )
    let closed = false
    async function* source() {
      try {
        yield 'first'
        yield 'second'
      } finally {
        closed = true
      }
    }
    const reason = new Error('disconnect')
    const piping = pipeToWritable(source(), destination, { signal: controller.signal })
    await vi.waitFor(() => expect(release.current).toBeTypeOf('function'))
    controller.abort(reason)
    // A WHATWG sink may finish its current write before running abort.
    release.current!()
    await expect(piping).rejects.toBe(reason)
    await vi.waitFor(() => expect(aborted).toHaveBeenCalledWith(reason))
    expect(closed).toBe(true)
  })

  it('isolates stream observers from successful and failed pipes', async () => {
    const events: string[] = []
    const destination = new WritableStream<string>()
    await expect(
      pipeToWritable(renderToStream([() => 'ok']), destination, {
        onEvent(event) {
          events.push(event.type)
          throw new Error('observer')
        },
      }),
    ).resolves.toBeUndefined()
    expect(events).toEqual(['write', 'close'])

    const failure = new Error('sink')
    const failedEvents: string[] = []
    const failing = new WritableStream<string>({
      write() {
        return Promise.reject(failure)
      },
    })
    await expect(
      pipeToWritable(renderToStream([() => 'bad']), failing, {
        onEvent: (event) => failedEvents.push(event.type),
      }),
    ).rejects.toBe(failure)
    expect(failedEvents).toEqual(['abort'])
  })

  it('escapes each synchronous view and never treats strings as HTML', async () => {
    const stream = renderToStream([
      () => '<script>bad()</script>',
      () => element('strong', { title: '"&', onClick: vi.fn() }, ['A&B']),
      () => null,
    ])
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    expect(chunks).toEqual([
      '&lt;script&gt;bad()&lt;/script&gt;',
      '<strong title="&quot;&amp;">A&amp;B</strong>',
      '',
    ])
    expect((await renderToStream([]).next()).done).toBe(true)
  })

  it('waits for demand and releases each reactive root before requesting more data', async () => {
    const source = signal(1)
    const observed = vi.fn()
    const events: string[] = []
    const view = () => {
      effect(() => {
        observed(source.value)
      })
      onCleanup(() => events.push('dispose'))
      return source.value
    }
    async function* sections() {
      events.push('first')
      yield view
      events.push('load')
      source.value = await Promise.resolve(2)
      flushSync()
      yield view
      events.push('done')
    }
    const { signal: abort } = new AbortController()
    const stream = renderToStream(sections(), abort)
    expect(events).toEqual([])
    expect(await stream.next()).toEqual({ done: false, value: '1' })
    expect(events).toEqual(['first', 'dispose'])
    expect(getEventListeners(abort, 'abort')).toHaveLength(0)
    expect(await stream.next()).toEqual({ done: false, value: '2' })
    expect(events).toEqual(['first', 'dispose', 'load', 'dispose'])
    expect((await stream.next()).done).toBe(true)
    expect(events.at(-1)).toBe('done')
    expect(observed.mock.calls).toEqual([[1], [2]])
    expect(getEventListeners(abort, 'abort')).toHaveLength(0)
  })

  it('awaits producer cleanup on an early break without pulling another section', async () => {
    const events: string[] = []
    async function* sections() {
      try {
        yield () => 'first'
        events.push('second')
        yield () => 'second'
      } finally {
        events.push(await Promise.resolve('closed'))
      }
    }
    for await (const chunk of renderToStream(sections())) {
      events.push(chunk)
      break
    }
    expect(events).toEqual(['first', 'closed'])
  })

  it('releases a failed snapshot and closes the source without losing earlier chunks', async () => {
    const release = vi.fn()
    const close = vi.fn()
    function* sections() {
      try {
        yield () => 'header'
        yield () => {
          onCleanup(release)
          return element('script', null, ['bad()'])
        }
      } finally {
        close()
      }
    }
    const stream = renderToStream(sections())
    expect((await stream.next()).value).toBe('header')
    await expect(stream.next()).rejects.toThrow(/unsafe server tag/)
    expect(release).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect((await stream.next()).done).toBe(true)
  })

  it('distinguishes a failed data load from unsupported promise children', async () => {
    const failure = new Error('offline')
    async function* sections() {
      yield () => 'loaded'
      throw failure
    }
    const stream = renderToStream(sections())
    await stream.next()
    await expect(stream.next()).rejects.toBe(failure)
    const invalid = renderToStream([() => [Promise.reject(failure)]])
    await expect(invalid.next()).rejects.toThrow(/synchronous/)
  })

  it('does not open an already aborted source or pull again after cancellation', async () => {
    const controller = new AbortController()
    const open = vi.fn()
    const load = vi.fn()
    const close = vi.fn()
    function* sections() {
      open()
      try {
        yield () => 'first'
        load()
        yield () => 'second'
      } finally {
        close()
      }
    }
    const stream = renderToStream(sections(), controller.signal)
    await stream.next()
    controller.abort(new Error('disconnected'))
    await expect(stream.next()).rejects.toBe(controller.signal.reason)
    const stopped = renderToStream(sections(), controller.signal)
    await expect(stopped.next()).rejects.toBe(controller.signal.reason)
    expect(open).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(load).not.toHaveBeenCalled()
  })

  it('stops waiting on a blocked producer and skips the late view', async () => {
    const controller = new AbortController()
    const view = vi.fn()
    let finish!: () => void
    const loading = new Promise<void>((resolve) => {
      finish = resolve
    })
    let closed!: () => void
    const closing = new Promise<void>((resolve) => {
      closed = resolve
    })
    async function* sections() {
      try {
        await loading
        yield view
      } finally {
        closed()
      }
    }
    const stream = renderToStream(sections(), controller.signal)
    const pending = stream.next()
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1)
    controller.abort()
    await expect(pending).rejects.toBe(controller.signal.reason)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    finish()
    await closing
    expect(view).not.toHaveBeenCalled()
    expect((await stream.next()).done).toBe(true)
  })

  it('discards a chunk cancelled during rendering and still disposes it', async () => {
    const controller = new AbortController()
    const release = vi.fn()
    const stream = renderToStream(
      [
        () => {
          onCleanup(release)
          controller.abort()
          return 'late'
        },
      ],
      controller.signal,
    )
    await expect(stream.next()).rejects.toMatchObject({ name: 'AbortError' })
    expect(release).toHaveBeenCalledOnce()
  })
})

describe('asynchronous stream sections', () => {
  it('loads on demand, escapes content and disposes the view before the next pull', async () => {
    const controller = new AbortController()
    const load = vi.fn(async (_signal?: AbortSignal) => '<draft>&')
    const dispose = vi.fn()
    const stream = renderToStream(
      [
        () => 'first',
        defer(load, (data) => {
          onCleanup(dispose)
          return element('b', null, [data])
        }),
        Promise.resolve(() => '<end>'),
      ],
      controller.signal,
    )
    expect((await stream.next()).value).toBe('first')
    expect(load).not.toHaveBeenCalled()
    expect((await stream.next()).value).toBe('<b>&lt;draft&gt;&amp;</b>')
    expect(load).toHaveBeenCalledExactlyOnceWith(controller.signal)
    expect(dispose).toHaveBeenCalledOnce()
    expect((await stream.next()).value).toBe('&lt;end&gt;')
    expect((await stream.next()).done).toBe(true)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('does not start a deferred loader after the consumer leaves', async () => {
    const load = vi.fn(async () => 42)
    const stream = renderToStream([() => 'header', defer(load, (n) => n)])
    await stream.next()
    await stream.return()
    expect(load).not.toHaveBeenCalled()
  })

  it('isolates request options while the section is pending', async () => {
    const view = () => listBlock({ each: [1], by: (n) => n, children: () => 'row' }, 'li')
    let resume!: () => void
    const data = new Promise<void>((resolve) => {
      resume = resolve
    })
    let begin!: () => void
    const started = new Promise<void>((resolve) => {
      begin = resolve
    })
    const stream = renderToStream(
      [
        defer(() => {
          begin()
          return data
        }, view),
      ],
      undefined,
      { keyed: true },
    )
    const pending = stream.next()
    await started
    expect(renderToString(view)).toBe('<li>row</li>')
    resume()
    expect((await pending).value).toBe(renderToString(view, { keyed: true }))
    await stream.return()
    expect(renderToString(view)).toBe('<li>row</li>')
  })

  it('stops waiting for a section, cleans up the producer and never renders late data', async () => {
    const controller = new AbortController()
    const view = vi.fn()
    const dispose = vi.fn()
    let resolve!: (data: string) => void
    const data = new Promise<string>((accept) => {
      resolve = accept
    })
    let ready!: () => void
    const started = new Promise<void>((accept) => {
      ready = accept
    })
    function* sections() {
      try {
        yield defer(() => {
          ready()
          return data
        }, view)
      } finally {
        dispose()
      }
    }
    const stream = renderToStream(sections(), controller.signal)
    const pending = stream.next()
    await started
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1)
    controller.abort(new Error('disconnected'))
    await expect(pending).rejects.toBe(controller.signal.reason)
    expect(dispose).toHaveBeenCalledOnce()
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    resolve('late')
    await data
    expect((await stream.next()).done).toBe(true)
    expect(view).not.toHaveBeenCalled()
  })

  it('preserves the load failure if the producer also fails to close', async () => {
    const failure = new Error('load failed')
    const view = vi.fn()
    const closed = vi.fn()
    async function* sections() {
      try {
        yield defer(async () => {
          throw failure
        }, view)
      } finally {
        closed()
        throw new Error('failed to close')
      }
    }
    const controller = new AbortController()
    const stream = renderToStream(sections(), controller.signal)
    await expect(stream.next()).rejects.toBe(failure)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    expect(view).not.toHaveBeenCalled()
    expect(closed).toHaveBeenCalledOnce()
  })

  it('stops waiting for a pending producer close and handles its late rejection', async () => {
    const controller = new AbortController()
    let begin!: () => void
    const closing = new Promise<void>((resolve) => {
      begin = resolve
    })
    let fail!: (error: Error) => void
    const closed = new Promise<void>((_, reject) => {
      fail = reject
    })
    async function* sections() {
      try {
        yield () => 'first'
      } finally {
        begin()
        await closed
      }
    }
    const stream = renderToStream(sections(), controller.signal)
    await stream.next()
    const pending = stream.return()
    await closing
    controller.abort()
    await expect(pending).rejects.toBe(controller.signal.reason)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    fail(new Error('late cleanup failure'))
    expect((await stream.next()).done).toBe(true)
  })

  it('reports producer cleanup failures on early return', async () => {
    const failure = new Error('close failed')
    function* sections() {
      try {
        yield () => 'first'
      } finally {
        throw failure
      }
    }
    const stream = renderToStream(sections())
    await stream.next()
    await expect(stream.return()).rejects.toBe(failure)
  })

  it('rejects untrusted data in place of a view and keeps nested JSX synchronous', async () => {
    // @ts-expect-error Unchecked JavaScript can return a string in place of a callable view.
    const invalid = renderToStream([Promise.resolve('<b>not a view</b>')])
    await expect(invalid.next()).rejects.toThrow(/resolve to a synchronous view/)
    const release = vi.fn()
    const stream = renderToStream([
      defer(
        async () => 42,
        (n) => {
          onCleanup(release)
          return [Promise.resolve(n)]
        },
      ),
    ])
    await expect(stream.next()).rejects.toThrow(/synchronous/)
    expect(release).toHaveBeenCalledOnce()
  })
})

describe('async components inside server views', () => {
  it.each(['render', 'cleanup'])('reports a nested %s failure once per request', async (kind) => {
    const failure = Error(kind)
    const onError = vi.fn()
    const child = asyncComponent(
      async () => 1,
      () => {
        if (kind === 'render') throw failure
        onCleanup(() => {
          throw failure
        })
        return 'done'
      },
    )
    const view = () => child({})
    await expect(renderToStringAsync(view, { onError })).rejects.toBe(failure)
    expect(onError).toHaveBeenCalledExactlyOnceWith({ phase: 'server', kind, error: failure })
    onError.mockClear()
    await expect(renderToStream([view], undefined, { onError }).next()).rejects.toBe(failure)
    expect(onError).toHaveBeenCalledExactlyOnceWith({ phase: 'server', kind, error: failure })
  })

  it('renders nested JSX tokens in order and escapes untrusted data exactly once', async () => {
    const events: string[] = []
    const signal = new AbortController().signal
    const Child = asyncComponent(
      async (p: { name: string }, request) => {
        expect(request).toBe(signal)
        events.push('load ' + p.name)
        return '<' + p.name + '&>'
      },
      (label, props) => {
        onCleanup(() => events.push('release ' + props.name))
        return element('strong', { title: label }, [label])
      },
    )
    const Parent = asyncComponent(
      async () => ['one', 'two'],
      (names) => {
        onCleanup(() => events.push('release parent'))
        return element('main', null, fragment(names.map((name) => component(Child, { name }))))
      },
    )
    const view = () => {
      onCleanup(() => events.push('release root'))
      return ['start', component(Parent, {}), 'end']
    }
    expect(await renderToStringAsync(view, { signal })).toBe(
      'start<main><strong title="&lt;one&amp;&gt;">&lt;one&amp;&gt;</strong>' +
        '<strong title="&lt;two&amp;&gt;">&lt;two&amp;&gt;</strong></main>end',
    )
    expect(events).toEqual([
      'load one',
      'release one',
      'load two',
      'release two',
      'release parent',
      'release root',
    ])
    expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  })

  it('retains request-local options across overlapping async loads and ordered stream sections', async () => {
    const load = vi.fn(async () => ['B', 'A', 'A'])
    const render = () =>
      element('select', { value: 'A' }, [
        defer(load, (names) =>
          element('optgroup', null, [
            listBlock({
              each: names.map((label, i) => ({ label, i })),
              by: (item) => item.i,
              children: (item) =>
                element('option', null, [
                  defer(
                    async () => item().label,
                    (label) => label,
                  ),
                ]),
            }),
          ]),
        ),
      ])
    expect(() => renderToString(render)).toThrow(/synchronous/)
    expect(load).not.toHaveBeenCalled()
    const stream = renderToStream([() => 'heading', render], undefined, { keyed: true })
    expect((await stream.next()).value).toBe('heading')
    expect(load).not.toHaveBeenCalled()
    const [a, b] = await Promise.all([stream.next(), renderToStringAsync(render)])
    expect(b).toBe(
      '<select><optgroup><option>B</option><option selected>A</option><option>A</option></optgroup></select>',
    )
    expect(a.value).toContain('<!--')
    expect(String(a.value).replace(/<!--[^>]*-->/g, '')).toBe(b)
    expect((await stream.next()).done).toBe(true)
  })

  it('resets selection for every use of the same deferred select, including concurrent renders', async () => {
    for (const value of ['', 'A&B']) {
      const select = element('select', { value }, [
        defer(
          async () => value,
          (label) => element('option', { value: label }, ['First']),
        ),
        element('option', { value }, ['Second']),
      ])
      const attr = value.replace('&', '&amp;')
      const html =
        '<select><option value="' +
        attr +
        '" selected>First</option><option value="' +
        attr +
        '">Second</option></select>'
      const results = await Promise.all([
        renderToStringAsync(() => [select, select]),
        renderToStringAsync(() => select),
      ])
      expect(results).toEqual([html + html, html])
    }
  })

  it.each(['abort', 'load', 'view', 'success'])(
    'reports the primary outcome when cleanup fails after %s',
    async (phase) => {
      const controller = new AbortController()
      const primary = new Error('primary')
      const cleanup = new Error('cleanup')
      const release = vi.fn(() => {
        throw cleanup
      })
      const view = () => {
        onCleanup(release)
        return defer(
          async () => {
            if (phase === 'abort') controller.abort(primary)
            if (phase === 'load') throw primary
            return 1
          },
          () => {
            if (phase === 'view') {
              onCleanup(() => {
                throw new Error('inner cleanup')
              })
              throw primary
            }
            return 'ready'
          },
        )
      }
      await expect(renderToStringAsync(view, { signal: controller.signal })).rejects.toBe(
        phase === 'success' ? cleanup : primary,
      )
      expect(release).toHaveBeenCalledOnce()
      expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    },
  )

  it('preserves text-only contexts, void checks and leading newlines after a load', async () => {
    const content = (value: unknown) =>
      defer(
        async () => value,
        (v) => v,
      )
    expect(await renderToStringAsync(() => element('pre', null, [content('\n<&')]))).toBe(
      '<pre>\n\n&lt;&amp;</pre>',
    )
    await expect(
      renderToStringAsync(() => element('textarea', null, [content(element('b', null, ['bad']))])),
    ).rejects.toThrow(/text/)
    await expect(renderToStringAsync(() => element('br', null, [content('bad')]))).rejects.toThrow(
      /void/,
    )
    await expect(renderToStringAsync(() => content({ html: '<img>' }))).rejects.toThrow(TypeError)
  })

  it('cancels nested work, releases its parent and skips late and subsequent children', async () => {
    const controller = new AbortController()
    const release = vi.fn(),
      child = vi.fn(),
      after = vi.fn(async () => 3)
    let started!: () => void, resume!: (value: number) => void
    const loading = new Promise<number>((resolve) => {
      resume = resolve
    })
    const loadingStarted = new Promise<void>((resolve) => {
      started = resolve
    })
    const stream = renderToStream(
      [
        () => {
          onCleanup(release)
          return element('div', null, [
            defer(() => {
              started()
              return loading
            }, child),
            defer(after, String),
          ])
        },
      ],
      controller.signal,
    )
    const result = stream.next()
    await loadingStarted
    expect(release).not.toHaveBeenCalled()
    controller.abort(new Error('request cancelled'))
    await expect(result).rejects.toBe(controller.signal.reason)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    expect(release).toHaveBeenCalledOnce()
    resume(2)
    await loading
    expect(child).not.toHaveBeenCalled()
    expect(after).not.toHaveBeenCalled()
    expect((await stream.next()).done).toBe(true)
  })

  it('propagates a failed nested loader and a failed view while disposing every live root', async () => {
    for (const phase of ['load', 'view']) {
      const releases: string[] = []
      const reason = new Error(phase)
      const inner = defer(
        async () => {
          if (phase === 'load') throw reason
          return 'ready'
        },
        () => {
          onCleanup(() => releases.push('inner'))
          throw reason
        },
      )
      const stream = renderToStream([
        () => 'first',
        () => {
          onCleanup(() => releases.push('outer'))
          return element('div', null, [inner])
        },
      ])
      expect((await stream.next()).value).toBe('first')
      await expect(stream.next()).rejects.toBe(reason)
      expect(releases).toEqual(phase === 'load' ? ['outer'] : ['inner', 'outer'])
      expect((await stream.next()).done).toBe(true)
    }
  })
})
