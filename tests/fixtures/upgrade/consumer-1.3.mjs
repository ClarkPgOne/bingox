import assert from 'node:assert/strict'
import { createForm } from 'bingox/forms'
import { useDraft } from 'bingox/memory'

let note = 'new'
const form = createForm(
  () => ({ note }),
  (saved) => {
    note = saved.note
  },
)
note = 'first'
const first = form.snapshot()
note = 'accepted'
form.markSaved(form.snapshot())
form.markSaved(first)
assert.equal(form.dirty, false)
note = 'later'
assert.deepEqual(form.edited, ['note'])
form.setError('note', 'Invalid')
assert.equal(form.valid, false)
form.reset()
assert.equal(note, 'accepted')
assert.equal(form.valid, true)
// The server has no browser draft to acknowledge.
assert.equal(useDraft(form).beginSave()(), false)
