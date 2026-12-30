import { mount } from 'bingox'
import './style.css'

function Actions() {
  let saved = false
  return (
    <button aria-pressed={saved} onClick={() => (saved = !saved)}>
      {saved ? 'Saved' : 'Save for later'}
    </button>
  )
}

mount(Actions, '#actions')
