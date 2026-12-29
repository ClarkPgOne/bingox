import { renderToString } from 'bingox/server'
import { App } from './view'

export function render() {
  return renderToString(App)
}
