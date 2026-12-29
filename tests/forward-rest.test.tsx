import { expect, it, vi } from 'vitest'
import { mount, nextTick, signal } from 'bingox'

type Bag = Record<string, unknown>

function GuardedButton({ ...attrs }: Bag) {
  return <button {...attrs} />
}

it.each([
  'children',
  'ref',
  'key',
  'bind:value',
  '__proto__',
  'prototype',
  'constructor',
  'srcDoc',
  'action',
  'pending',
  'bad name',
  'title"',
])('rejects the reserved or malformed rest key %s before creating a node', (key) => {
  expect(() => GuardedButton({ [key]: true })).toThrow(/BINGO_SPREAD/)
})

it.each(['onclick', 'ONCLICK', 'OnClick'])(
  'rejects inline event spelling %s on a rest bag',
  (key) => {
    expect(() => GuardedButton({ [key]: 'bad()' })).toThrow(/BINGO_EVENT/)
  },
)

it('keeps only one owner for each native alias through updates and disposal', async () => {
  const hidden = vi.fn(() => 'hidden')
  const dropped = vi.fn()
  const visible = vi.fn()
  const title = signal<string | undefined>('initial')
  function Button({ ...attrs }: Bag) {
    return <button {...attrs} class="wrapped" title={title.value} onDoubleClick={visible} />
  }
  const host = document.createElement('div')
  const stop = mount(
    () =>
      Button({
        get TITLE() {
          return hidden()
        },
        get className() {
          return hidden()
        },
        onDblClick: dropped,
      }),
    host,
  )
  const button = host.querySelector('button')!
  try {
    expect(button.title).toBe('initial')
    expect(button.className).toBe('wrapped')
    title.value = undefined
    await nextTick()
    expect(button.hasAttribute('title')).toBe(false)
    button.dispatchEvent(new MouseEvent('dblclick'))
    expect(visible).toHaveBeenCalledTimes(1)
    expect(dropped).not.toHaveBeenCalled()
    expect(hidden).not.toHaveBeenCalled()
  } finally {
    stop()
  }
  button.dispatchEvent(new MouseEvent('dblclick'))
  expect(visible).toHaveBeenCalledTimes(1)
})
