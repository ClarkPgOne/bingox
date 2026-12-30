import { hydrate } from 'bingox/hydrate'
import { App } from './view'
window.events = []
window.dispose = hydrate(App, 'main', {
  onMismatch(diff) {
    throw new Error('Unexpected UI hydration repair: ' + JSON.stringify(diff))
  },
})
