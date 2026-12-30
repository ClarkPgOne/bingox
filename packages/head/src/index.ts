import { effect, onCleanup } from 'bingox'
import { createContext } from 'bingox/components'
import { renderHead, type PageHead } from './metadata.js'

export * from './metadata.js'
export * from './site.js'

// Only the context key is shared. Each server render owns its collector.
const collect = createContext<(page: PageHead) => void>()

export function createHead(initial?: PageHead) {
  let current = initial
  return {
    provide() {
      collect.provide((page) => {
        current = page
      })
    },
    get value() {
      return current
    },
    render() {
      return current ? renderHead(current) : ''
    },
  }
}

type Layer = { page?: PageHead }
const stacks = new WeakMap<Document, ReturnType<typeof stack>>()
const selector = [
  'title',
  'meta[name="description"]',
  'meta[name="robots"]',
  'link[rel="canonical"]',
  'link[rel="alternate"][hreflang]',
  'meta[property^="og:"]',
  'meta[name^="twitter:"]',
  'script[data-bx-head]',
].join(',')

function stack(doc: Document) {
  const original = [...doc.head.querySelectorAll(selector)]
  const lang = doc.documentElement.getAttribute('lang')
  const layers: Layer[] = []
  let mounted = original
  function update() {
    const page = layers.at(-1)?.page
    const language = page?.lang ?? lang
    let next = original
    if (page) {
      const template = doc.createElement('template')
      // Only serialize the closed set of escaped tags from renderHead.
      template.innerHTML = renderHead(page)
      next = [...template.content.children]
    }
    for (const tag of mounted) tag.remove()
    doc.head.append(...next)
    mounted = next
    if (language === null) doc.documentElement.removeAttribute('lang')
    else doc.documentElement.lang = language
  }
  return { layers, update }
}

/** Register inside component setup. A reactive getter can follow route and locale changes. */
export function useHead(input: PageHead | (() => PageHead)) {
  const read = typeof input === 'function' ? input : () => input
  const send = collect.use()
  if (send) {
    send(read())
    return
  }
  if (typeof document === 'undefined') return
  const doc = document
  const state = stacks.get(doc) ?? stack(doc)
  stacks.set(doc, state)
  const layer: Layer = {}
  state.layers.push(layer)
  onCleanup(() => {
    const top = state.layers.at(-1) === layer
    state.layers.splice(state.layers.indexOf(layer), 1)
    if (!state.layers.length) stacks.delete(doc)
    if (top) state.update()
  })
  effect(() => {
    layer.page = read()
    if (state.layers.at(-1) === layer) state.update()
  })
}
