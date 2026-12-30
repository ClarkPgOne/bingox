// Public example for the two-row recovery contract, independent of the private Admin app.
import { effect, mount, signal } from 'bingox'
import { reactive, snapshot } from '@bingox/store'
import { ConfigProvider, Input, useConfig } from '@bingox/ui'

function Editor() {
  const config = useConfig()
  const form = reactive(JSON.parse(sessionStorage.getItem('draft') ?? '{"a":"1","b":"1"}'))
  const result = signal('')
  const unsaved = signal(false)
  function persist() {
    const bytes = JSON.stringify(form)
    try {
      sessionStorage.setItem('draft', bytes)
      unsaved.value = sessionStorage.getItem('draft') !== bytes
    } catch {
      unsaved.value = true
    }
  }
  effect(persist)
  function save() {
    if (
      !Object.values(form).every(
        (value) => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 9999,
      )
    ) {
      result.value = 'Invalid quantity'
      return
    }
    const sent = snapshot(form)
    form.a = '4'
    result.value = 'Sent ' + sent.a + ' + ' + sent.b
  }
  return (
    <section>
      <Input label="A" value={form.a} onUpdateValue={(v) => (form.a = v)} />
      <Input label="B" value={form.b} onUpdateValue={(v) => (form.b = v)} />
      {unsaved.value && (
        <div role="alert">
          Local draft not saved. Keep this page open.
          <button onClick={persist}>Retry local save</button>
        </div>
      )}
      <button onClick={save}>Save</button>
      <output lang={config.locale}>{result.value}</output>
    </section>
  )
}
function App() {
  return (
    <ConfigProvider locale="en">
      <Editor />
    </ConfigProvider>
  )
}
mount(App, '#app')
