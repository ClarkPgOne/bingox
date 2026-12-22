import { component, onCleanup, signal, type Component, type Signal } from './index.js'
import type { LazyOptions } from './lazy.js'

type CancellableLoader<P> = (signal: AbortSignal) => Promise<{ default: Component<P> }>
type CancellableRequest<P> = {
  state: Signal<Component<P>>
  controller: AbortController
  consumers: number
}

/** Load a component once and abort an unused pending request after its last owner leaves. */
export function cancellableLazy<P extends object = object>(
  load: CancellableLoader<P>,
  options: LazyOptions = {},
): Component<P> {
  let pending: CancellableRequest<P> | undefined
  let loaded: Component<P> | undefined
  function start(
    state = signal<Component<P>>(() => options.fallback?.()),
    entry?: CancellableRequest<P>,
  ) {
    const request = entry ?? { state, controller: new AbortController(), consumers: 0 }
    const controller = (request.controller = new AbortController())
    state.value = () => options.fallback?.()
    pending = request
    Promise.resolve()
      .then(() => load(controller.signal))
      .then(({ default: view }) => {
        if (typeof view !== 'function') throw new Error('BingoX: missing default component')
        if (pending !== request || request.controller !== controller) return
        pending = undefined
        state.value = loaded = (props) => component(view, props)
      })
      .catch((reason) => {
        if (pending !== request || request.controller !== controller) return
        pending = undefined
        state.value = options.error
          ? () => options.error!(reason, () => request.consumers && start(state, request))
          : () => 'BingoX: component load failed'
      })
    return request
  }
  return (props) => {
    if (loaded) return loaded(props)
    const request = pending ?? start()
    request.consumers++
    onCleanup(() => {
      if (!request.consumers || --request.consumers || pending !== request) return
      pending = undefined
      request.controller.abort()
    })
    return () => request.state.value(props)
  }
}
