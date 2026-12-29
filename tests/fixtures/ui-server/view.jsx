import { signal } from 'bingox'
import { onMounted } from 'bingox/components'
import { ConfigProvider, useConfig } from '../src/ui/config'
import { Portal } from './Portal'
import { Button } from '../src/ui/basic'
import { Input } from '../src/ui/forms'
import { Select } from '../src/ui/select'
import { Dialog } from '../src/ui/feedback'

const options = [
  { value: 'a', label: 'Amber' },
  { value: 'b', label: 'Blue' },
]

function Panel() {
  const settings = useConfig()
  let count = 0
  onMounted(() => {
    window.events.push('mounted')
    return () => window.events.push('disposed')
  })
  // The DOM target is outside the original CSS scope. Reapply the inherited UI settings.
  return (
    <ConfigProvider>
      <button id="panel" type="button" onClick={() => count++}>
        {settings.theme}:{count}
      </button>
    </ConfigProvider>
  )
}

export function App() {
  const target = signal(null)
  const visible = signal(true)
  onMounted(() => {
    window.place = (id) => {
      target.value = document.getElementById(id)
    }
    window.show = (value) => {
      visible.value = value
    }
    return () => {
      delete window.place
      delete window.show
    }
  })
  let value = ''
  let tone = 'b'
  let open = false
  return (
    <ConfigProvider locale="en" direction="ltr" theme="dark" radius={13}>
      <form>
        <Input
          label="Name"
          name="name"
          value={value}
          onUpdateValue={(next) => {
            value = next
            window.events.push('name:' + next)
          }}
        />
        <Select
          label="Tone"
          name="tone"
          options={options}
          value={tone}
          onUpdateValue={(next) => {
            tone = next
            window.events.push('tone:' + next)
          }}
        />
        <Button
          onClick={() => {
            open = true
            window.events.push('open')
          }}
        >
          Details
        </Button>
        <Dialog
          title="Details"
          open={open}
          onUpdateOpen={(next) => {
            open = next
            window.events.push('close')
          }}
        >
          <output>
            {value} {tone}
          </output>
        </Dialog>
      </form>
      <button id="help" popovertarget="hint">
        Help
      </button>
      <div popover="auto" id="hint">
        Use the selector
      </div>
      <button
        id="opener"
        onClick={() => {
          visible.value = true
        }}
      >
        Show panel
      </button>
      <div id="slot">
        {visible.value && (
          <Portal target={target.value} returnFocus={document.getElementById('opener')}>
            <Panel />
          </Portal>
        )}
      </div>
    </ConfigProvider>
  )
}
