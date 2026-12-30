import { signal } from 'bingox'
import { createForm } from 'bingox/forms'
import { Remember, remember, useDraft } from 'bingox/memory'

function Field() {
  const source = signal('base')
  const text = remember.cell(source, 'text')
  const form = createForm(
    () => ({ text: source.value, label: text.value.trim() }),
    (saved) => {
      text.value = saved.text
    },
  )
  const draft = useDraft(form)
  return (
    <form ref={form.ref}>
      <input aria-label="Raw draft" name="text" bind:value={text.value} />
      <p>Raw field: {form.dirty ? 'dirty' : 'clean'}</p>
      <button type="button" onClick={() => draft.discard()}>
        Discard raw draft
      </button>
      <button type="button" onClick={() => form.reset()}>
        Reset raw draft
      </button>
    </form>
  )
}

export function DraftDiscard() {
  const visible = signal(true)
  return (
    <section>
      <button
        type="button"
        onClick={() => {
          visible.value = !visible.value
        }}
      >
        Toggle raw draft
      </button>
      {visible.value && (
        <Remember id="upgrade-identity">
          <Field />
        </Remember>
      )}
    </section>
  )
}
