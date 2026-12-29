import { afterEach, expect, it, vi } from 'vitest'
import { createRoot, flushSync, lazy, mount, nextTick, onCleanup, signal } from 'bingox'
import { onMounted } from 'bingox/components'
import { ErrorBoundary } from 'bingox/errors'
import { element, hydrate } from 'bingox/hydrate'
import { defer, renderToString, renderToStringAsync } from 'bingox/server'

const stops: Array<() => void> = []
afterEach(() => {
  for (const stop of stops.splice(0)) stop()
  document.body.replaceChildren()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => {
    resolve = yes
  })
  return { promise, resolve }
}

it('preserves hook order across nested setup flushes and commits their writes before nextTick', async () => {
  const value = signal('before')
  const host = document.body
  const events: string[] = []
  stops.push(
    mount(() => {
      onMounted(() => {
        events.push('first ' + host.textContent)
        value.value = 'after'
      })
      flushSync()
      createRoot(() => {
        onMounted(() => {
          events.push('second')
        })
        flushSync()
      })
      onMounted(() => {
        events.push('third')
      })
      return <span>{value.value}</span>
    }, host),
  )
  expect(events).toEqual([])
  await nextTick()
  expect(events).toEqual(['first before', 'second', 'third'])
  expect(host.textContent).toBe('after')
})

it('shows the boundary fallback by the next tick after a ref forced a synchronous flush', async () => {
  const cleanup = vi.fn()
  function View() {
    onMounted(() => {
      onCleanup(cleanup)
      throw Error('late mount')
    })
    return <button ref={() => flushSync()} />
  }
  stops.push(
    mount(
      () => (
        <ErrorBoundary fallback={(e) => String(e)}>
          <View />
        </ErrorBoundary>
      ),
      document.body,
    ),
  )
  await nextTick()
  expect(document.body.textContent).toContain('late mount')
  expect(cleanup).toHaveBeenCalledOnce()
})

it('rejects the same tick on an unhandled deferred callback and still runs its siblings', async () => {
  const failure = Error('mount failed')
  const next = vi.fn()
  stops.push(
    mount(() => {
      onMounted(() => {
        throw failure
      })
      flushSync()
      onMounted(next)
      return 'ready'
    }, document.body),
  )
  await expect(nextTick()).rejects.toBe(failure)
  expect(next).toHaveBeenCalledOnce()
})

it('skips hooks from a failed claim or a root replaced before the deferred mount', async () => {
  const ran = vi.fn()
  const host = document.body
  host.innerHTML = '<button>ready</button>'
  expect(() =>
    hydrate(() => {
      onMounted(ran)
      flushSync()
      throw Error('bad claim')
    }, host),
  ).toThrow('bad claim')
  stops.push(
    mount(() => {
      onMounted(ran)
      flushSync()
      return 'old'
    }, host),
  )
  stops.push(mount(() => 'new', host))
  await nextTick()
  expect(ran).not.toHaveBeenCalled()
  expect(host.textContent).toBe('new')
})

it('waits for hydration to finish claiming and removing unmatched nodes on a detached target', async () => {
  const host = document.createElement('main')
  host.innerHTML = '<button>ready</button><i>obsolete</i>'
  const button = host.firstElementChild
  const observations: unknown[] = []
  stops.push(
    hydrate(() => {
      onMounted(() => {
        observations.push(host.firstElementChild === button, host.textContent, host.isConnected)
      })
      return element('button', { ref: () => () => flushSync() }, ['ready'])
    }, host),
  )
  await nextTick()
  expect(observations).toEqual([true, 'ready', false])
})

it('cleans a hook that disposes its own root while registering a later callback', async () => {
  const cleanup = vi.fn()
  const skipped = vi.fn()
  const stop = mount(() => {
    onMounted(() => {
      stop()
      onMounted(skipped)
      return cleanup
    })
    return 'ready'
  }, document.body)
  await nextTick()
  expect(skipped).not.toHaveBeenCalled()
  expect(cleanup).toHaveBeenCalledOnce()
  stop()
  expect(cleanup).toHaveBeenCalledOnce()
})

it('registers only the live instance when a lazy component resolves after one mount was removed', async () => {
  const calls: string[] = []
  const cleanup = vi.fn()
  const ready = deferred<{ default: () => string }>()
  const View = lazy(() => ready.promise)
  const removed = document.createElement('aside')
  mount(() => <View />, removed)()
  stops.push(mount(() => <View />, document.body))
  ready.resolve({
    default: () => {
      onMounted(() => {
        calls.push(document.body.textContent!)
        return cleanup
      })
      return 'ready'
    },
  })
  await vi.waitFor(() => expect(calls).toEqual(['ready']))
  expect(removed.textContent).toBe('')
  stops.pop()!()
  expect(cleanup).toHaveBeenCalledOnce()
})

it('isolates nested, failed and suspended server snapshots from live client mounts', async () => {
  const server = vi.fn()
  const client = vi.fn()
  const ready = deferred<string>()
  const pending = renderToStringAsync(() => {
    expect(() =>
      renderToString(() => {
        throw Error('inner')
      }),
    ).toThrow('inner')
    onMounted(server)
    return defer(
      () => ready.promise,
      (value) => {
        onMounted(server)
        flushSync()
        return value
      },
    )
  })
  stops.push(
    mount(() => {
      onMounted(client)
      return 'client'
    }, document.body),
  )
  await nextTick()
  expect(client).toHaveBeenCalledOnce()
  ready.resolve('server')
  expect(await pending).toBe('server')
  await nextTick()
  expect(server).not.toHaveBeenCalled()
})
