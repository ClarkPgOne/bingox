import assert from 'node:assert/strict'
import { signal } from 'bingox'
import { createForm } from 'bingox/forms'
import { remember } from 'bingox/memory'

// A server reader must keep the untrimmed value independent of its derived label.
const source = signal('base')
const text = remember.cell(source, 'text')
const form = createForm(
  () => ({ text: source.value, label: text.value.trim() }),
  (saved) => {
    text.value = saved.text
  },
)
source.value = '  base '
assert.deepEqual(form.edited, ['text'])
form.reset()
assert.deepEqual(form.snapshot(), { text: 'base', label: 'base' })
assert.equal(form.dirty, false)
