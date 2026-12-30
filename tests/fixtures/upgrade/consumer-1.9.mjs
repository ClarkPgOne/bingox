import assert from 'node:assert/strict'
import { createRoot, signal } from 'bingox'
import { onMounted } from 'bingox/components'
import { useModel } from 'bingox/forms'
import { component, element, renderToString } from 'bingox/server'

createRoot((dispose) => {
  try {
    const id = signal(1)
    const props = {
      get defaultValue() {
        return 'Order ' + id.value
      },
    }
    const model = useModel(props, 'value', { key: () => id.value })
    assert.equal(model.controlled, false)
    model.value = 'Local edit'
    assert.equal(model.value, 'Local edit')
    id.value = 2
    assert.equal(model.value, 'Order 2')
    model.value = 'Second edit'
    model.reset()
    assert.equal(model.value, 'Order 2')
  } finally {
    dispose()
  }
})

function Label() {
  onMounted(() => assert.fail('Server rendering must skip mounting'))
  return element('span', {}, ['A & B'])
}
assert.equal(
  renderToString(() => component(Label, {})),
  '<span>A &amp; B</span>',
)
