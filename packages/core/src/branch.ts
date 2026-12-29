import { Dependency, effect, type Child } from './index.js'
import { canSelectChild, childReaders, selectSource } from './mount-context.js'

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

// Inspecting children must preserve the actual JS value (including 0), and
// must not install render effects in setup, computed reads or array methods.
function evaluate(...[test, yes, no, yesKey, noKey]: Parameters<typeof branch>): Child {
  const value = test()
  return value ? yes(yesKey?.()) : no ? no(noKey?.()) : (value as Child)
}

type Choice = (select: typeof evaluate) => Child

/** @internal Give each conditional sibling its own DOM reader. The public
 * children array still exposes values, never internal reader functions.
 */
export function childSlots(values: (Child | Choice)[], ...indexes: number[]): Child[] {
  const children = values as Child[]
  const direct = canSelectChild()
  let projecting = false
  for (const index of indexes) {
    const choose = values[index] as Choice
    if (!direct) {
      children[index] = choose(evaluate)
      continue
    }
    // Access before insertion (e.g. filtering or inspecting the children)
    // materializes this slot normally, preserving identity on repeated reads.
    function set(value: Child) {
      Object.defineProperty(children, index, {
        value,
        writable: true,
        configurable: true,
        enumerable: true,
      })
    }
    Object.defineProperty(children, index, {
      enumerable: true,
      configurable: true,
      get() {
        if (projecting) return () => choose(branch)
        const value = choose(evaluate)
        set(value)
        return value
      },
      set,
    })
  }
  // Copy on insertion so edits to the public array are respected. No marker
  // is added to ordinary arrays or exposed to component iteration.
  if (direct)
    childReaders.set(children, () => {
      projecting = true
      try {
        return Array.prototype.slice.call(children)
      } finally {
        projecting = false
      }
    })
  return children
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
