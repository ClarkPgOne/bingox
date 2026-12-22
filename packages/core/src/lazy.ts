import { signal, type Signal } from '@bingox/reactivity'
import { component, type Child, type Component } from '@bingox/runtime-dom'

export interface LazyOptions {
  fallback?: () => Child
  /** Render a failed module request. The second argument retries the request. */
  error?: (reason: unknown, retry: () => void) => Child
}

/** Cache a successful module load across mounts and ignore resolutions after unmount. */
export function lazy<P extends object = object>(
  load: () => Promise<{ default: Component<P> }>,
  options: LazyOptions = {},
): Component<P> {
  // One dependency per import, with no per-mount callbacks on its promise.
  // Disposing the reader removes its subscription and releases its props.
  let pending: Signal<Component<P>> | undefined
  let loaded: Component<P> | undefined
  function start(state = signal<Component<P>>(() => options.fallback?.())) {
    state.value = () => options.fallback?.()
    pending = state
    Promise.resolve()
      .then(load)
      .then(({ default: view }) => {
        if (typeof view !== 'function') throw new Error('BingoX: missing default component')
        pending = undefined
        state.value = loaded = (props) => component(view, props)
      })
      .catch((reason) => {
        pending = undefined
        state.value = options.error
          ? () => options.error!(reason, () => start(state))
          : () => 'BingoX: component load failed'
      })
    return state
  }
  return (props) => {
    if (loaded) return loaded(props)
    const state = pending ?? start()
    return () => state.value(props)
  }
}
