import { expect, it, vi } from 'vitest'
import { compile } from '@bingox/compiler'
import * as core from 'bingox'
import * as components from 'bingox/components'
import * as client from 'bingox/hydrate'
import * as server from 'bingox/server'

function compileView(mode: 'server' | 'hydrate' | 'client', body: string) {
  const source = `
    import { expose, emit, inject, provide, Slot } from 'bingox/components'
    function Leaf(){
      const value = inject('value', 'missing')
      return <b>{value}</b>
    }
    function Inner(props) {
      provide('value', 'local')
      expose({ read: () => inject('value') })
      ${body}
    }
    function Page(){
      provide('value', 'outer')
      return <div>
        <Inner ref={handle} slots={{ heading: () => <Leaf/> }}>
          <Leaf/>
        </Inner>
        <Leaf/>
      </div>
    }`
  const { code } = compile(source, { server: mode === 'server', hydrate: mode === 'hydrate' })
  const js = code.replace(
    /import \{([^}]+)\} from ["']bingox(?:\/(server|hydrate|components))?["'];/g,
    (_, names: string, entry: string) =>
      'const {' +
      names.replaceAll(' as ', ':') +
      '} = ' +
      (entry === 'components' ? entry : 'runtime') +
      ';',
  )
  const runtime = mode === 'server' ? server : mode === 'client' ? core : client
  return (handle: unknown, show: core.Signal<boolean>) =>
    new Function('runtime', 'components', 'handle', 'show', js + '\nreturn Page')(
      runtime,
      components,
      handle,
      show,
    )
}

it.each([
  'return <div>{props.children}</div>',
  'return <span>{inject("value")}</span>',
  'return () => props.children',
  'return <Slot name="heading" slots={props.slots} />',
  'return <section>{show.value && <Leaf/>}</section>',
])('captures nested providers across rendering modes for %s', async (body) => {
  const host = document.createElement('main')
  const ref = vi.fn()
  const show = core.signal(true)
  const markup = server.renderToString(compileView('server', body)(ref, show))
  expect(ref).not.toHaveBeenCalled()
  host.innerHTML = markup
  expect(host.textContent).toBe('localouter')
  const first = host.querySelector('div')
  const mismatch = vi.fn()
  const dispose = client.hydrate(compileView('hydrate', body)(ref, show), host, {
    onMismatch: mismatch,
  })
  expect(mismatch).not.toHaveBeenCalled()
  expect(host.querySelector('div')).toBe(first)
  expect(host.textContent).toBe('localouter')
  expect(ref).toHaveBeenCalledTimes(1)
  if (body.includes('show.value')) {
    show.value = false
    await core.nextTick()
    expect(host.textContent).toBe('outer')
    show.value = true
    await core.nextTick()
    expect(host.textContent).toBe('localouter')
  }
  dispose()
  expect(ref).toHaveBeenLastCalledWith(null)
  const stop = core.mount(compileView('client', body)(ref, show), host)
  expect(host.textContent).toBe('localouter')
  stop()
})

it('preserves the originating provider for async SSR even with overlapping requests', async () => {
  const key = components.createContext('missing')
  let resume!: () => void
  const wait = new Promise<void>((resolve) => {
    resume = resolve
  })
  const Remote = server.asyncComponent(
    async (input: { pending: boolean }) => {
      if (input.pending) await wait
    },
    () => components.inject(key),
  )
  const page = (name: string, pending: boolean) =>
    server.renderToStringAsync(() => {
      components.provide(key, name)
      return server.component(Remote, { pending })
    })
  const first = page('first', true)
  expect(await page('second', false)).toBe('second')
  expect(components.inject(key)).toBe('missing')
  resume()
  expect(await first).toBe('first')
  expect(components.inject(key)).toBe('missing')
})

it('routes plain and model event names while rejecting malformed event keys', () => {
  const save = vi.fn()
  const update = vi.fn()
  const props = { onSave2: save, onUpdateItem$key: update }
  // These are the hidden props and payload arguments passed by the compiler.
  const send = components.emit as unknown as (
    props: object,
    event: unknown,
    ...args: unknown[]
  ) => void
  send(props, 'save2', 1, 2)
  send(props, 'update:item$key', 'draft')
  expect(save.mock.calls).toEqual([[1, 2]])
  expect(update.mock.calls).toEqual([['draft']])
  for (const name of ['update:', 'update:2x', 'update:a:b', '_private', 'a.b', null, 23]) {
    expect(() => send(props, name)).toThrow(/invalid component event/)
  }
})
