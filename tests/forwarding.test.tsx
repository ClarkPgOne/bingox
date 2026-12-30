import { expect, it, vi } from 'vitest'
import { compile, toDiagnostic } from '@bingox/compiler'
import { reactive } from '@bingox/store'
import { mount, nextTick, signal } from 'bingox'

it('preserves live store keys through a const alias, deletion and re-addition', async () => {
  const hit = vi.fn()
  const attrs = reactive<{ title?: string; disabled?: boolean; onClick?: () => void }>({
    title: 'first',
    disabled: true,
    onClick: hit,
  })
  const alias = attrs
  const host = document.createElement('div')
  const stop = mount(() => <button {...alias}>button</button>, host)
  try {
    const button = host.querySelector('button')!
    expect(button.disabled).toBe(true)
    expect(button.title).toBe('first')
    delete attrs.title
    delete attrs.onClick
    delete attrs.disabled
    await nextTick()
    expect(button.hasAttribute('title')).toBe(false)
    expect(button.disabled).toBe(false)
    button.click()
    expect(hit).not.toHaveBeenCalled()
    attrs.title = 'second'
    attrs.onClick = hit
    await nextTick()
    expect(host.firstChild).toBe(button)
    expect(button.title).toBe('second')
    button.click()
    expect(hit).toHaveBeenCalledTimes(1)
  } finally {
    stop()
  }
})

it('keeps ordered winning readers and explicit ownership without evaluating hidden getters', async () => {
  const host = document.createElement('div')
  const calls: string[] = []
  const title = signal('a')
  const first = {
    get id() {
      calls.push('id')
      return 'item'
    },
    get className(): string {
      throw new Error('hidden')
    },
    get title(): string {
      throw new Error('hidden')
    },
    htmlFor: 'old',
  }
  const last = {
    get title() {
      calls.push('title')
      return title.value
    },
  }
  const stop = mount(() => <label {...first} class="ok" {...last} for="new" />, host)
  try {
    const label = host.querySelector('label')!
    expect([label.id, label.className, label.title, label.htmlFor]).toEqual([
      'item',
      'ok',
      'a',
      'new',
    ])
    title.value = 'b'
    await nextTick()
    expect(label.title).toBe('b')
    expect(calls).toEqual(['id', 'title', 'title'])
  } finally {
    stop()
  }
})

it('retains the final event and label across inline object and component boundaries', async () => {
  const count = signal(0)
  const hidden = vi.fn()
  const calls: number[] = []
  function Child({
    onClick,
    ...attrs
  }: {
    onClick: () => void
    title: string
    'data-tick': number
  }) {
    return <button {...attrs} onClick={onClick} />
  }
  const host = document.createElement('div')
  const stop = mount(
    () => (
      <Child
        {...{ onClick: hidden, title: 'old' }}
        {...{
          title: String(count.value),
          'data-tick': count.value,
          onClick: () => calls.push(count.value),
        }}
      />
    ),
    host,
  )
  try {
    const button = host.querySelector('button')!
    button.click()
    count.value++
    await nextTick()
    button.click()
    expect(calls).toEqual([0, 1])
    expect(hidden).not.toHaveBeenCalled()
    expect(button.dataset.tick).toBe('1')
    expect(button.title).toBe('1')
  } finally {
    stop()
  }
})

it('keeps non-conflicting bindings and explicit refs working alongside fixed attributes', async () => {
  const field = signal('A')
  const host = document.createElement('div')
  const capture = vi.fn()
  const stop = mount(
    () => <input {...{ title: 'field' }} ref={capture} bind:value={field.value} />,
    host,
  )
  try {
    const input = host.querySelector('input')!
    expect(capture).toHaveBeenCalledWith(input)
    expect(input.value).toBe('A')
    input.value = 'B'
    input.dispatchEvent(new Event('input'))
    await nextTick()
    expect(field.value).toBe('B')
  } finally {
    stop()
  }
})

it.each([
  ['unknown parameter', 'function View(props){ return <div {...props}/> }'],
  ['dynamic name', 'const View=()=> <div {...{[key]: a}}/>'],
  ['dynamic source', 'const View=()=> <div {...read()}/>'],
  ['mutable bag', 'function View(){ let bag={id:1};return <Box {...bag}/> }'],
  ['lexical shadowing', 'function View({...attrs}){ return other.map(attrs => <p {...attrs}/>) }'],
  ['nested spread', 'const View=()=> <div {...{...unknown}}/>'],
  ['key', 'const View=()=> <Row {...{key:id}}/>'],
  ['prototype', 'const View=()=> <div {...{__proto__:other}}/>'],
  ['malformed name', 'const View=()=> <div {...{"x bad":1}}/>'],
  ['srcdoc', 'const View=()=> <div {...{srcDoc:input}}/>'],
  ['ref', 'const View=()=> <div {...{ref:handler}}/>'],
  ['duplicate children', 'const View=()=> <Row {...{title:text}} children="prop">body</Row>'],
  [
    'rest with children conflict',
    'function View({...props}){return <Row {...props} children="prop">{body}</Row>}',
  ],
  ['case-shifted ref', 'function View({...props}){return <button {...props} REF="text"/>}'],
  [
    'case-shifted binding',
    'function View({...props}){return <input {...props} BIND:value={foo}/>}',
  ],
  ['children', 'const View=()=> <Row {...{children:text}}>body</Row>'],
  ['binding', 'const View=()=> <input {...{"bind:value":title}}/>'],
  ['value', 'function View(){let x="";return <input bind:value={x} {...{value:x}}/>}'],
  ['type', 'function View(){let x="";return <input {...{type:"password"}} bind:committed={x}/>}'],
  ['component value', 'function View(){let x="";return <Row bind:title={x} {...{title:x}}/>}'],
  [
    'component update',
    'function View(){let x="";return <Row {...{onUpdateTitle: save}} bind:title={x}/>}',
  ],
  [
    'rest with binding',
    'function View({...attrs}){let x="";return <input {...attrs} bind:value={x}/>}',
  ],
  ['button action', 'const View=()=> <button {...{action:save}}/>'],
])('diagnoses %s at the spread site in all rendering modes', (_, source) => {
  for (const options of [{}, { server: true }, { hydrate: true }, { hot: true }]) {
    try {
      compile(source, { ...options, filename: 'Attrs.tsx' })
    } catch (error) {
      expect(toDiagnostic(error)).toMatchObject({
        code: 'BINGO_SPREAD',
        filename: 'Attrs.tsx',
        line: 1,
      })
      continue
    }
    throw new Error('Missing spread diagnostic: ' + source)
  }
})

it.each([
  'const View=()=> <div {...{onclick: handle}}/>',
  'const View=()=> <div {...{onClick: "bad"}} onClick={handle}/>',
  'const bag={onClick:`bad`};const View=()=> <div {...bag}/>',
  'const View=()=> <button {...{id:"ok"}} onClick={`bad`} />',
  'const View=()=> <div onClick="bad" {...{onClick:handle}}/>',
])('preserves inline event diagnostics for %s', (source) => {
  expect(() => compile(source)).toThrow(/camelCase event/)
})

it('keeps static attributes on the explicit path without injecting a forwarding helper', () => {
  for (const options of [
    {},
    { server: true },
    { hydrate: true },
    { hot: true },
    { automatic: true },
  ]) {
    const source =
      'function View(){let label="Save";return <button {...{title: label, onClick: () => label += "!"}}/>}'
    const direct = source.replace(
      '{...{title: label, onClick: () => label += "!"}}',
      'title={label} onClick={() => label += "!"}',
    )
    expect(compile(source, options).code).toBe(compile(direct, options).code)
  }
})
