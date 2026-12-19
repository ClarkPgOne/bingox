import { createForm } from 'bingox/forms'
import { Remember, remember, useDraft } from 'bingox/memory'

function Note() {
  let note = remember('New')
  const form = createForm(
    () => ({ note }),
    (saved) => {
      note = saved.note
    },
  )
  const draft = useDraft(form)
  return (
    <form ref={form.ref}>
      <input aria-label="Editor note" name="note" bind:value={note} />
      <p>Editor: {form.dirty ? 'edited' : 'clean'}</p>
      <button type="button" onClick={() => draft.beginSave()()}>
        Accept note
      </button>
      <button type="button" onClick={() => draft.discard()}>
        Discard note
      </button>
    </form>
  )
}

export function Editor() {
  return (
    <Remember id="editor">
      <Note />
    </Remember>
  )
}
