import { expect, it, vi } from 'vitest'
import { compile } from '@bingox/compiler'
import { mount, nextTick, signal } from 'bingox'
import * as client from 'bingox/hydrate'
import * as server from 'bingox/server'

const invalid = /bind:committed requires a supported text input type/

it('keeps a single committed control through dynamic text types and composition', async () => {
  const kind = signal<string | null | undefined>(undefined)
  const writes = vi.fn()
  const field = signal('start')
  const model = {
    get value() {
      return field.value
    },
    set value(next: string) {
      writes(next)
      field.value = next
    },
  }
  function Input(props: { type?: string | null }) {
    return <input type={props.type} bind:committed={model.value} />
  }
  const host = document.createElement('main')
  const stop = mount(() => <Input type={kind.value} />, host)
  const input = host.querySelector('input')!
  try {
    for (const type of ['text', 'email', 'url', 'tel', 'PASSWORD', null, 'search']) {
      kind.value = type
      await nextTick()
      expect(host.firstChild).toBe(input)
      expect(input.type).toBe(type?.toLowerCase() ?? 'text')
      expect(input.value).toBe('start')
    }
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    input.value = 'draft'
    input.dispatchEvent(new InputEvent('input', { isComposing: true }))
    expect(writes).not.toHaveBeenCalled()
    input.value = 'done'
    input.dispatchEvent(new CompositionEvent('compositionend', { data: 'done' }))
    input.dispatchEvent(new InputEvent('input', { data: 'done' }))
    expect(writes.mock.calls).toEqual([['done']])
    kind.value = 'file'
    await expect(nextTick()).rejects.toThrow(invalid)
    expect(input.type).toBe('search')
    expect(input.value).toBe('done')
    kind.value = 'tel'
    await nextTick()
    expect(input.type).toBe('tel')
  } finally {
    stop()
  }
})

function page(ssr: boolean, reversed: boolean) {
  const attrs = ['type={props.type}', 'bind:committed={model.value}']
  const source =
    'function Input(props, model){ return <input ' +
    (reversed ? attrs.reverse() : attrs).join(' ') +
    '/> }'
  const { code } = compile(source, { server: ssr, hydrate: true })
  const js = code.replace(
    /import \{([^}]+)\} from ["']bingox\/(?:server|hydrate)["'];/g,
    (_, names: string) => 'const {' + names.replaceAll(' as ', ':') + '} = runtime;',
  )
  return new Function('runtime', js + '\nreturn Input')(ssr ? server : client) as (
    props: { type: unknown },
    model: { value: string },
  ) => unknown
}

it.each([true, false])(
  'resolves the type once before SSR and adoption, reversed=%s',
  (reversed) => {
    const render = page(true, reversed)
    const claim = page(false, reversed)
    const model = signal('private')
    const getType = vi.fn(() => 'Password')
    const props = {
      get type() {
        return getType()
      },
    }
    const host = document.createElement('main')
    host.innerHTML = server.renderToString(() => render(props, model))
    expect(host.innerHTML).toBe('<input type="Password">')
    expect(getType).toHaveBeenCalledTimes(1)
    const node = host.querySelector('input')!
    node.value = 'typed'
    const mismatch = vi.fn()
    const stop = client.hydrate(() => claim(props, model), host, { onMismatch: mismatch })
    try {
      expect(mismatch).not.toHaveBeenCalled()
      expect(host.firstChild).toBe(node)
      expect(model.value).toBe('typed')
      expect(getType).toHaveBeenCalledTimes(2)
    } finally {
      stop()
    }
    for (const type of ['checkbox', 'file', 'date', 'fake', 42, { toString: () => 'password' }]) {
      expect(() => server.renderToString(() => render({ type }, model))).toThrow(invalid)
      host.innerHTML = '<input type="text">'
      host.querySelector('input')!.value = 'stale'
      expect(() => client.hydrate(() => claim({ type }, model), host)).toThrow(invalid)
      expect(model.value).toBe('typed')
    }
  },
)

it.each([
  'type="number"',
  'type={42}',
  'type',
  'type={file}',
  'type={props.alt ? "search" : "radio"}',
  'type={props.type ?? "checkbox"}',
  'type={props.type} type="text"',
  'type={props.type} TYPE="file"',
  'TYPE={props.type}',
  'type={props.type} VALUE="hidden"',
  'type={props.type} Checked={true}',
  'type={props.type} bind:value={name}',
])('reports static incompatibilities for %s', (attrs) => {
  for (const opts of [{}, { server: true }, { hydrate: true }, { hot: true }])
    expect(() =>
      compile(
        'const file="file" as const;function Input(props){let name="";return <input ' +
          attrs +
          ' bind:committed={name}/>}',
        opts,
      ),
    ).toThrow(/incompatible form control/)
})

it('excludes potential password state from tracing, HMR, drafts and query storage', () => {
  const field = 'return <input type={props.type} bind:committed={secret}/>'
  const source = 'export default function Login(props){let secret="";' + field + '}'
  const code = compile(source, { hot: true, debug: true }).code
  expect(code).toContain('_bg_signal("")')
  expect(code).not.toContain('Login:secret')
  expect(code).not.toContain('restore(')
  for (const [module, method, args] of [
    ['memory', 'remember', '""'],
    ['forms', 'queryParam', '"s",""'],
  ]) {
    const input =
      'import {' +
      method +
      '} from "bingox/' +
      module +
      '";function Login(props){let secret=' +
      method +
      '(' +
      args +
      ');' +
      field +
      '}'
    expect(() => compile(input)).toThrow(/password/i)
    expect(() =>
      compile(input.replace('props.type', 'props.alt ? "text" : "search"')),
    ).not.toThrow()
  }
  expect(compile(source.replace('type={props.type}', 'type="text"')).code).not.toContain(
    'committedType',
  )
  expect(
    compile(
      'function Field(props){let a="",b="";return <><input type={props.type} bind:committed={a}/><input type={props.type} bind:committed={b}/></>}',
    ).code.match(/function _bg_committedType/g),
  ).toHaveLength(1)
})
