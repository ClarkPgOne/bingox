import { describe, expect, it, vi } from 'vitest'
import { mount, nextTick, signal, type Child } from 'bingox'
import { Transition, TransitionGroup, onMounted } from 'bingox/components'
import * as client from 'bingox/hydrate'
import * as server from 'bingox/server'

const invalid = /a transition needs one root element/
const renderers = [client, server] as const

for (const group of [false, true]) {
  describe(group ? 'TransitionGroup' : 'Transition', () => {
    for (const count of [1, 2]) {
      it('rejects a fragment of ' + count + ' elements during direct mount', () => {
        const host = document.createElement('main')
        expect(() =>
          mount(() => {
            const fragment = document.createDocumentFragment()
            for (let i = 0; i < count; i++) fragment.append(document.createElement('p'))
            return group
              ? TransitionGroup({ each: [1], by: (id) => id, children: () => fragment })
              : Transition({ show: true, children: fragment })
          }, host),
        ).toThrow(invalid)
      })

      for (const renderer of renderers) {
        const phase = renderer === client ? 'hydration' : 'SSR'
        it('rejects a fragment of ' + count + ' elements during ' + phase, async () => {
          const host = document.createElement('main')
          host.innerHTML = '<p>server</p>'.repeat(count)
          const mounted = vi.fn()
          function child() {
            onMounted(mounted)
            return renderer.fragment(
              Array.from({ length: count }, () => renderer.element('p', null, ['server']) as Child),
            ) as Child
          }
          if (renderer === client) {
            expect(() =>
              client.hydrate(
                () =>
                  group
                    ? client.component(TransitionGroup<number>, {
                        each: [1],
                        by: (id) => id,
                        children: child,
                      })
                    : client.component(Transition, {
                        show: true,
                        get children() {
                          return child()
                        },
                      }),
                host,
              ),
            ).toThrow(invalid)
            expect(host.textContent).toBe('server'.repeat(count))
          } else {
            expect(() =>
              server.renderToString(() =>
                group
                  ? server.component(TransitionGroup<number>, {
                      each: [1],
                      by: (id) => id,
                      children: child,
                    })
                  : server.component(Transition, {
                      show: true,
                      get children() {
                        return child()
                      },
                    }),
              ),
            ).toThrow(invalid)
          }
          await nextTick()
          expect(mounted).not.toHaveBeenCalled()
        })
      }
    }
  })
}

it('preserves fragment routing to an implicit tbody for ordinary table rows', () => {
  const host = document.createElement('main')
  host.innerHTML = '<table><tr><td>Row</td></tr></table>'
  const original = host.querySelector('tr')
  const stop = client.hydrate(
    () =>
      client.element('table', null, [
        client.fragment([
          client.element('tr', null, [client.element('td', null, ['Row'])]) as Child,
        ]),
      ]),
    host,
  )
  expect(host.querySelector('tr')).toBe(original)
  stop()
})

it.each([true, false])(
  'retains and reactivates the original hydrated node (keyed %s)',
  async (keyed) => {
    const host = document.createElement('main')
    host.innerHTML = server.renderToString(
      () =>
        server.component(Transition, {
          show: true,
          get children() {
            return server.element('input', null, []) as Child
          },
        }),
      { keyed },
    )
    const input = host.querySelector('input')!
    input.value = 'unsaved'
    const visible = signal(true)
    const leave = vi.fn((_node: Element, _signal: AbortSignal) => new Promise<void>(() => {}))
    const stop = client.hydrate(
      () =>
        client.component(Transition, {
          get show() {
            return visible.value
          },
          get children() {
            return client.element('input', null, []) as Child
          },
          leave,
        }),
      host,
      { keyed },
    )
    try {
      visible.value = false
      await nextTick()
      expect(leave).toHaveBeenCalledWith(input, expect.any(AbortSignal))
      expect(input.hasAttribute('inert')).toBe(true)
      visible.value = true
      await nextTick()
      expect(leave.mock.calls[0][1].aborted).toBe(true)
      expect(host.querySelector('input')).toBe(input)
      expect(input.value).toBe('unsaved')
      expect(input.hasAttribute('inert')).toBe(false)
    } finally {
      stop()
    }
  },
)
