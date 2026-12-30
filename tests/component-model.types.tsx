// Compile only. Exercise both exact and ordinary optional property semantics.
import type { ModelProps } from 'bingox/components'
import { useModel, type ComponentModel } from 'bingox/forms'

// Match the controlled and uncontrolled branches used by BingoX UI.
type Model<T> =
  | { value: T; onUpdateValue: (value: T) => void; defaultValue?: never }
  | { defaultValue?: T; value?: never; onUpdateValue?: (value: T) => void }

type InputProps = Model<string> & { id: string; type?: 'text' | 'email' | 'password' }

function Input(p: InputProps) {
  const model = useModel(p, 'value', { defaultValue: '', key: () => p.id })
  model satisfies ComponentModel<string>
  const text: string = model.value
  const controlled: boolean = model.controlled
  model.value = text.toUpperCase()
  const reset: void = model.reset()
  // @ts-expect-error The mode belongs to the component adapter.
  model.controlled = !controlled
  // @ts-expect-error The string fallback makes the value definite.
  model.value = undefined
  // @ts-expect-error Text edits cannot supply a boolean.
  model.value = false
  // @ts-expect-error Fallbacks must match the declared model value.
  useModel(p, 'value', { defaultValue: 0 })
  void reset
  return <input type={p.type} bind:committed={model.value} />
}

function Switch(p: { checked?: boolean; onUpdateChecked?: (checked: boolean) => void }) {
  const model = useModel(p, 'checked', { defaultValue: false })
  model satisfies ComponentModel<boolean>
  const checked: boolean = model.value
  model.value = !checked
  // @ts-expect-error The checkbox model accepts booleans only.
  model.value = 'false'
  // @ts-expect-error The boolean model cannot use a string fallback.
  useModel(p, 'checked', { defaultValue: 'off' })
  return <input type="checkbox" bind:checked={model.value} />
}

function Select(p: ModelProps<'value', string>) {
  const model = useModel(p, 'value')
  model satisfies ComponentModel<string>
  model.value = model.value.trim()
  // @ts-expect-error The original parent prop stays read-only.
  p.value = 'other'
  // @ts-expect-error ModelProps requires a string.
  model.value = 42
  return <select bind:value={model.value} />
}

declare const mismatched: { value: string; onUpdateValue: (value: number) => void }
// @ts-expect-error An update listener must accept the model's value.
useModel(mismatched, 'value')

let title = 'Hello'
let enabled = false
;<Input id="primary" bind:value={title} />
;<Input id="draft" defaultValue="draft" onUpdateValue={(next) => next.toUpperCase()} />
;<Input id="blank" />
;<Switch bind:checked={enabled} />
;<Select bind:value={title} />
// @ts-expect-error A component binding has the same type as the native edit.
;<Select bind:value={enabled} />
// @ts-expect-error The controlled branch cannot also provide a default.
;<Input id="both" value={title} defaultValue="draft" onUpdateValue={() => {}} />
// @ts-expect-error The component update payload must be text.
;<Input id="wrong" value={title} onUpdateValue={(value: number) => value.toFixed()} />
