export {
  isTracking,
  scopeContext,
  createDependency,
  Dependency,
  signal,
  computed,
  effect,
  onCleanup,
  createRoot,
  untrack,
} from '@bingox/reactivity'
export type { Signal, ReadonlySignal } from '@bingox/reactivity'
export { nextTick, flushSync } from '@bingox/scheduler'
export { mount, element, template, fragment, component, For, listBlock } from '@bingox/runtime-dom'
export type { Child, Component, DOMAttributes, ForProps } from '@bingox/runtime-dom'

/** Compile-time macro: only valid as a component-level const initializer in JSX/TSX. */
export function derived<T>(_read: () => T): T {
  throw Error('BingoX: compile derived()')
}

export { lazy } from './lazy.js'
export type { LazyOptions } from './lazy.js'
