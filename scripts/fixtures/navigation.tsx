// A strict consumer of the public 1.7 starter and standalone entry points.
import {
  createRouteCache,
  type Router,
  type RouterOptions,
  type RouteOptions,
} from '@bingox/router'
import { cancellableLazy, lazy } from 'bingox/lazy'
import { connectDevtools, type DevtoolsSnapshot } from 'bingox/devtools'
import { pipeToWritable, renderToStream, type StreamPipeEvent } from 'bingox/server'

export const options: RouterOptions = {
  restoreState: { scroll: true, focus: true },
  prefetch: true,
  cache: createRouteCache({
    maxEntries: 8,
    onEvent(event) {
      if (event.type === 'evict') event.key.toUpperCase()
    },
  }),
}
export const routeOptions: RouteOptions = {
  cache: { key: ({ params }) => params.id, maxAge: 500 },
}
export const preload = (router: Router): Promise<boolean> => router.prefetch('/orders')

export function inspector(receive: (snapshot: DevtoolsSnapshot) => void) {
  return connectDevtools('orders', {
    transport: {
      publish(snapshot) {
        const schema: 1 = snapshot.version
        receive({ ...snapshot, version: schema })
      },
    },
  })
}

export const stream = (sink: WritableStream<string>, onEvent: (event: StreamPipeEvent) => void) =>
  pipeToWritable(renderToStream([() => 'Orders']), sink, { onEvent })

const load = async () => ({ default: () => 'Orders' })
export const Orders = lazy(load)
export const CancelableOrders = cancellableLazy(async (signal) => {
  signal.throwIfAborted()
  return load()
})
