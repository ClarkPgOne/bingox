import { defer, renderToStream, streamBoundary, type StreamSection } from 'bingox/server'
import { hydrateStream, type StreamHydration } from 'bingox/hydrate'

export function render(request: AbortSignal) {
  const views: StreamSection[] = [
    () => 'Header',
    streamBoundary(
      'orders',
      () =>
        defer(
          async (signal) => {
            signal?.throwIfAborted()
            return 'Orders'
          },
          (value) => value,
        ),
      () => 'Try again',
    ),
  ]
  return renderToStream(views, request, {
    onError(context) {
      context.boundary?.toUpperCase()
    },
  })
}

export function activate(root: Element): string[] {
  const app: StreamHydration = hydrateStream(
    root,
    { orders: () => 'Orders' },
    {
      keyed: true,
      onError({ boundary }) {
        const id: string | undefined = boundary
        void id
      },
    },
  )
  const active: boolean = app.retry('orders')
  const pending = app.finish()
  app.dispose()
  return active ? [] : pending
}
