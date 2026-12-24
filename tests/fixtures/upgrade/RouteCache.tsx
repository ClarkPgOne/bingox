import { createRouteCache } from '@bingox/router'

// Run unchanged before upgrading, after reinstalling and after restoring the original starter.
export function RouteCache() {
  let status = 'empty'
  const cache = createRouteCache({
    maxEntries: 1,
    onEvent(event) {
      if (event.type === 'invalidate') status = 'empty'
    },
  })
  async function load() {
    const result = await cache.get('orders', () => 'ready')
    if (cache.peek('orders') === result) status = result
  }
  return (
    <section>
      <p>Cache: {status}</p>
      <button type="button" onClick={load}>
        Load route data
      </button>
      <button type="button" onClick={() => cache.invalidate('orders')}>
        Invalidate route data
      </button>
    </section>
  )
}
