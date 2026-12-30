import { onMounted, Transition, TransitionGroup, type TransitionHook } from 'bingox/components'
import { useModel, type ComponentModel } from 'bingox/forms'

interface FieldProps {
  id: string
  value: string
  onUpdateValue(next: string): void
}

export function Field(props: FieldProps) {
  const model: ComponentModel<string> = useModel(props, 'value', { key: () => props.id })
  // @ts-expect-error The model's value is text, even with a stable record key.
  model.value = 1
  const enter: TransitionHook = (node, signal) => {
    if (!signal.aborted) node.setAttribute('data-enter', 'ready')
  }
  onMounted(() => () => model.reset())
  return (
    <Transition show={model.controlled} enter={enter}>
      <input
        bind:committed={model.value}
        onPointerMove={(event) => {
          event.currentTarget.value = event.pointerType
          // @ts-expect-error A pointer event does not carry keyboard data.
          event.key
        }}
      />
    </Transition>
  )
}

export function Rows(props: { rows: FieldProps[] }) {
  return (
    <TransitionGroup each={props.rows} by={(row) => row.id}>
      {(row) => <Field id={row().id} value={row().value} onUpdateValue={row().onUpdateValue} />}
    </TransitionGroup>
  )
}
