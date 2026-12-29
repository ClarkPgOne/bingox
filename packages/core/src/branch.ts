import { Dependency, effect, type Child } from './index.js'
import { canSelectChild, selectSource } from './mount-context.js'

// The compiler creates one slot per child, shared by mounting and hydration.
// Reconcile at the selector's queue position. Enqueuing a second job here
// lets a pending form reset sample fields from the outgoing branch.
class Branch extends Dependency {
  current?: () => Child
  replace(next: () => Child) {
    this.current = next
    const reader = this.first
    if (!reader) return
    // A reused reader or an independently scheduled text fallback follows
    // normal scheduling. A compiled branch has exactly one DOM observer.
    if (reader instanceof Set || this.second || reader.slot) this.notify()
    else reader.run()
  }
}

type View = (key: unknown) => Child

/** @internal Component getters must return the actual child, not a render thunk.
 * Track the guard separately so replacing a truthy draft keeps its editor alive.
 * A disappearing guard runs ahead of nested selectors owned by that editor.
 */
export function branchGuard(source: { readonly value: unknown }) {
  if (!canSelectChild()) return source.value
  return branch(
    () => source.value,
    () => true,
  )()
}

/** @internal Compiled JSX selection. Keep child effects outside the selector. */
export function branch(
  test: () => unknown,
  yes: View,
  no?: View | null,
  yesKey?: (() => unknown) | null,
  noKey?: () => unknown,
): () => Child {
  const slot = new Branch()
  let previous: View | null | undefined
  let identity: unknown
  effect(() => {
    const value = selectSource(test())
    const view = value ? yes : no
    // An unmatched && still renders the original left operand, including 0.
    const key = view ? (value ? yesKey : noKey)?.() : value
    if (slot.current && previous === view && Object.is(identity, key)) return
    previous = view
    identity = key
    slot.replace(view ? () => view(key) : () => value as Child)
  })
  return () => {
    slot.track()
    return slot.current!()
  }
}
