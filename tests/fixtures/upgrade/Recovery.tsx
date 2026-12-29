import { signal } from 'bingox'
import { hydrateStream } from 'bingox/hydrate'
import { createRouteCache } from '@bingox/router'

function Caption({ status }: { status: string }) {
  return <p>Recovery caption: {status}</p>
}

// Exercise both the server marker contract and independent cache readers from 1.8.
export function Recovery() {
  const status = signal('idle')
  async function recover() {
    const host = document.createElement('div')
    host.innerHTML = '<div data-bingox-boundary="invoice">Ready</div><!--bx:ready-->'
    const original = host.firstChild!.firstChild
    const app = hydrateStream(host, { invoice: () => 'Ready' })
    try {
      if (app.finish().length || host.firstChild!.firstChild !== original)
        throw Error('The server text was not adopted')
    } finally {
      app.dispose()
    }

    const cache = createRouteCache()
    const reader = new AbortController()
    const reason = new Error('Canceled')
    const loads: AbortSignal[] = []
    const load = async (shared?: AbortSignal) => {
      if (shared) loads.push(shared)
      return 'ready'
    }
    const first = cache.get('invoice', load, { signal: reader.signal })
    const second = cache.get('invoice', load)
    reader.abort(reason)
    const canceled = await first.catch((error) => error)
    const result = await second
    if (
      canceled !== reason ||
      loads.length !== 1 ||
      loads[0]!.aborted ||
      cache.peek('invoice') !== result
    )
      throw Error('The two subscriptions did not share one live request')
    status.value = result
  }
  return (
    <section>
      <button type="button" onClick={recover}>
        Recover invoice
      </button>
      <p>Recovery: {status.value}</p>
      <Caption status={status.value} />
    </section>
  )
}
