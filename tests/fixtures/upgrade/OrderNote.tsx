import { signal } from 'bingox'
import { onMounted, Transition } from 'bingox/components'
import { useModel } from 'bingox/forms'

function NoteField(props: { value: string; onUpdateValue(next: string): void }) {
  const model = useModel(props, 'value')
  let field!: HTMLInputElement
  onMounted(() => {
    if (field.isConnected) field.dataset.mounted = 'yes'
  })
  const attrs = { 'aria-label': 'Order note', name: 'note' }
  return (
    <input
      {...attrs}
      ref={(node) => {
        field = node
      }}
      bind:committed={model.value}
    />
  )
}

export function OrderNote() {
  const visible = signal(true)
  const text = signal('Ready')
  return (
    <section>
      <Transition show={visible.value} duration={0}>
        <NoteField
          value={text.value}
          onUpdateValue={(next) => {
            text.value = next.toUpperCase()
          }}
        />
      </Transition>
      <button onClick={() => (visible.value = !visible.value)}>Toggle note</button>
      <p>Accepted note: {text.value}</p>
    </section>
  )
}
