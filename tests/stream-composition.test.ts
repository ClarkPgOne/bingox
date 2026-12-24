import { expect, it, vi } from 'vitest'
import { signal } from 'bingox'
import { element, hydrateStream } from 'bingox/hydrate'

it.each(['explicit', 'implicit', 'retry', 'refocus'] as const)(
  'protects the unfinished text of a streaming editor (%s)',
  (mode) => {
    const root = document.createElement('main')
    document.body.append(root)
    const model = signal('saved')
    const input = vi.fn()
    let ready = mode !== 'retry'
    const stream = hydrateStream(root, {
      editor() {
        if (!ready) throw Error('Waiting for editor')
        return element('input', { 'bind:committed': model, onInput: () => input }, [])
      },
    })
    try {
      root.innerHTML = '<div data-bingox-boundary="editor"><input value="saved"></div>'
      const field = root.querySelector('input')!
      if (!ready) {
        root.append(document.createComment('bx:ready'))
        expect(stream.finish()).toEqual(['editor'])
      }
      field.focus()
      if (mode !== 'implicit')
        field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      field.value = 'draft'
      field.setSelectionRange(1, 3)
      field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
      if (mode === 'refocus') {
        field.blur()
        field.focus()
      }
      if (!ready) {
        ready = true
        expect(stream.retry('editor')).toBe(true)
      } else {
        root.append(document.createComment('bx:ready'))
      }
      expect(stream.finish()).toEqual([])
      expect(root.querySelector('input')).toBe(field)
      expect(document.activeElement).toBe(field)
      expect(input).not.toHaveBeenCalled()
      expect(model.value).toBe('saved')
      if (mode === 'refocus') {
        expect(field.value).toBe('saved')
      } else {
        expect(field.value).toBe('draft')
        expect([field.selectionStart, field.selectionEnd]).toEqual([1, 3])
      }
      field.value = 'final'
      field.dispatchEvent(new InputEvent('input', { bubbles: true }))
      expect(input).toHaveBeenCalledOnce()
      if (mode === 'explicit' || mode === 'retry') {
        expect(model.value).toBe('saved')
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      }
      expect(model.value).toBe('final')
    } finally {
      stream.dispose()
      root.remove()
    }
  },
)
