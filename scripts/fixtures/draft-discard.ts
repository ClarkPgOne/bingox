import { signal } from 'bingox'
import { createForm } from 'bingox/forms'
import { remember, useDraft } from 'bingox/memory'

export function rawDraft() {
  const source = signal('base')
  const text = remember.cell(source, 'text')
  const form = createForm(
    () => ({ text: source.value, label: text.value.trim() }),
    (saved) => {
      text.value = saved.text
    },
  )
  const draft = useDraft(form)
  const fields: readonly ('label' | 'text')[] = form.edited
  // @ts-expect-error The form reader fixes the value type.
  text.value = 1
  return { discard: draft.discard, fields }
}
