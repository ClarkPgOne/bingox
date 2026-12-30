import { effect, signal, untrack, type ReadonlySignal, type Signal } from './index.js'

/**
 * Publish only changes to the selected value. The initial sample is synchronous,
 * subsequent samples run on the effect queue, and ownership follows the caller.
 * Use computed() when a read must see unflushed writes.
 */
export function selectSignal<T>(
  read: () => T,
  equal: (previous: T, next: T) => boolean = Object.is,
): ReadonlySignal<T> {
  let selected: Signal<T> | undefined
  effect(() => {
    const next = read()
    const cell = selected
    if (!cell) selected = signal(next)
    else if (!untrack(() => equal(cell.value, next))) cell.value = next
  })
  return selected!
}
