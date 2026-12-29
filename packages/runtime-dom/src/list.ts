import {
  disposeTask,
  reportErrors,
  Scope,
  effect,
  onCleanup,
  signal,
  untrack,
  type Signal,
} from '@bingox/reactivity'
import { Binding, Block, fragment, type Child } from './children.js'
import { element } from './index.js'

export interface ForProps<T> {
  each: readonly T[]
  by: (item: T) => PropertyKey
  children: (item: () => T, index: () => number) => Child
}

interface Entry<T> {
  key?: PropertyKey
  first: Node
  last?: Node
  position: number
  update(value: T, index: number): void
  stop(): void
}
type Projection<T> = {
  tag: string
  attrs?: Record<string, string | boolean> | null
  read: (value: T, index: number) => Child
  indexed?: boolean
}

// The row itself is the binding. Its read function and static attributes are shared by all rows.
class ProjectedRow<T> extends Binding<Projection<T>> implements Entry<T> {
  declare first: Node
  declare position: number
  declare input: T
  declare protected reader: Projection<T>
  constructor(value: T, position: number, spec: Projection<T>) {
    super(spec, value, false)
    this.position = position
    this.insert((this.first = element(spec.tag, spec.attrs ?? null, [])))
  }
  protected execute() {
    return this.renderValue(this.reader.read(this.input, this.position))
  }
  update(value: T, index: number) {
    if (
      !Object.is(this.input, value) ||
      (index !== this.position && this.position >= 0 && this.reader.indexed)
    ) {
      this.input = value
      this.invalidate()
    }
  }
}

class Row<T> extends Scope implements Entry<T> {
  declare first: Node
  declare last?: Node
  declare position: number
  #item: Signal<T>
  #index?: Signal<number>
  constructor(item: T, index: number, render: ForProps<T>['children']) {
    super()
    this.position = index
    this.#item = signal(item)
    this.setup(() => {
      const content = render(
        () => this.#item.value,
        () => (this.#index ??= signal(this.position)).value,
      )
      if (content instanceof Node && content.nodeType !== 11) {
        this.first = content
      } else {
        fragment([
          (this.first = document.createComment('')),
          content,
          (this.last = document.createComment('')),
        ])
      }
    })
  }
  update(value: T, index: number) {
    this.#item.value = value
    if (this.#index) this.#index.value = index
  }
}

// Walk each range backwards, just like the list. This lets us leave one
// focused node in place even in the middle of a multi-node fragment.
function move<T>(row: Entry<T>, before?: Node, active?: Element | null) {
  const first = row.first
  let current: Node | null = row.last ?? first
  while (current) {
    const next: Node | null = current === first ? null : current.previousSibling
    if (before) {
      if (
        current.nextSibling !== before &&
        (!active || !Node.prototype.contains.call(current, active))
      )
        before.parentNode!.insertBefore(current, before)
      before = current
    } else current.parentNode?.removeChild(current)
    current = next
  }
}

// Keep the longest increasing subsequence of surviving rows in place.
// Inserted rows have position -1 and never participate in the subsequence.
function stationary<T>(next: Entry<T>[], seen: Uint8Array) {
  const tails: number[] = []
  const prev: (number | undefined)[] = []
  for (const { position } of next) {
    if (position < 0) continue
    let lo = 0,
      hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (tails[mid] < position) lo = mid + 1
      else hi = mid
    }
    prev[position] = tails[lo - 1]
    tails[lo] = position
  }
  // Reuse the "seen" table. 0 is absent, 1 survives, 2 can stay in place.
  for (let i = tails.at(-1); i !== undefined; i = prev[i]) seen[i] = 2
}

type Source<T> = Pick<ForProps<T>, 'each' | 'by'> & {
  children: ForProps<T>['children'] | Projection<T>['read']
}

export function For<T>(props: ForProps<T>): DocumentFragment {
  return fragment([listBlock(props)])
}

/** Called for a direct JSX child of an HTML element, never for user-defined components named For. */
export function listBlock<T>(
  props: Source<T>,
  tag?: string,
  attrs?: Projection<T>['attrs'],
  indexed?: boolean,
) {
  return new Block((parent, before) => {
    const read = props.children
    const spec = tag && { tag, attrs, indexed, read: read as Projection<T>['read'] }
    const tail = document.createComment('')
    // Sequential integer IDs fit a compact array. Migrate once to a Map if the key space changes.
    const rows = new Map<PropertyKey, Entry<T>>()
    // A sparse list keeps the last validated order for unchanged keys. Dense
    // lists use the same initial array for direct lookup by integer offset.
    let order: Entry<T>[] | undefined
    let packed: Entry<T>[] | undefined
    let base: number
    let stopped: boolean
    // On the first out-of-range key, migrate the original rows, including any
    // already matched prefix. Keep using the same seen table for rollback.
    function promote() {
      for (const row of packed!) rows.set((row.key = base++), row)
      packed = undefined
    }
    function clear(remove?: boolean, errors: unknown[] = []) {
      // Failed initial construction rolls back its rows without stopping the list.
      if (!remove) stopped = true
      for (const row of packed ?? rows.values()) {
        if (!row) break // The packed array can be partially filled after an exception.
        disposeTask(row, errors)
        if (remove) move(row)
      }
      rows.clear()
      order = packed = undefined
      reportErrors(errors)
    }
    onCleanup(clear)
    effect(() => {
      // Capture accessor-backed entries once, before validation or DOM moves.
      const items = props.each.slice()
      const getKey = props.by
      const keys = items.map((item) => getKey(item))
      if (stopped) return
      untrack(() => {
        const length = items.length
        // The old order is dense even for sparse keys. One temporary byte per
        // previous index avoids a permanent marker on every mounted row.
        const seen = new Uint8Array(packed?.length ?? rows.size)
        const fresh = !seen.length
        const next: Entry<T>[] = Array(length)
        const host = tail.parentNode
        if (fresh) {
          base = keys[0] as number
          if (length && keys.every((key, i) => Number.isSafeInteger(key) && key === base + i))
            packed = next
        } else if (packed && length !== packed.length) {
          promote()
        }
        const failures: unknown[] = []
        let reordered = false,
          displaced = 0,
          previous = -1
        try {
          for (let i = 0; i < length; i++) {
            const key = keys[i]
            // Sequential keys are unique on the first pass. Sparse keys still
            // need a map lookup to detect duplicates during setup.
            let row: Entry<T> | undefined
            if (!packed) {
              // A missing or moved key falls back to the map, including NaN.
              row = order?.[i]
              row = row && row.key === key ? row : rows.get(key)
            } else if (!fresh) {
              // Validate while looking up the row. An invalid dense key cannot
              // match a row in the old array, so it starts a new map entry.
              if (Number.isInteger(key)) row = packed[(key as number) - base]
              if (!row) promote()
            }
            if (!row) {
              row = spec
                ? new ProjectedRow(items[i], i, spec)
                : new Row(items[i], i, read as ForProps<T>['children'])
              // A ref can unmount the list before this row enters either lookup table.
              if (stopped) return row.stop()
              if (!packed) {
                rows.set((row.key = key), row)
              }
              // Fresh rows can be inserted immediately, including a fragment row
              // between existing siblings when a list is refilled after being empty.
              if (fresh) {
                next[i] = row
                ;(host ?? parent).insertBefore(
                  row.last?.parentNode ?? row.first,
                  host ? tail : before,
                )
                continue
              }
              row.position = -1
            } else {
              const position = row.position
              // Only an unseen old row has a zero slot. Fresh and tentative rows
              // are outside the table, so reusing their keys also fails this check.
              if (seen[position] !== 0) throw new Error('BingoX: duplicate key')
              seen[position] = 1
              if (position !== i) displaced++
              reordered ||= position < previous
              previous = position
            }
            next[i] = row
          }
          // Publish the new order only after every key passes validation.
          if (!packed) order = next
          if (fresh) {
            if (!host) parent.insertBefore(tail, before)
            return
          }
        } catch (error) {
          failures.push(error)
          if (fresh) clear(true, failures)
          // Tentative entries have negative positions. Scan only on failure to
          // avoid allocating a separate log of insertions on every update.
          for (const [key, row] of rows)
            if (row.position < 0) {
              rows.delete(key)
              disposeTask(row, failures)
            }
          reportErrors(failures)
        }
        // Packed lists have an empty map. Otherwise it holds the union of
        // previous and current keys, so a larger map implies a key change.
        const swap = displaced === 2 && seen.length === length && rows.size <= length

        // Finish assigning dense positions even when user teardown throws.
        if (rows.size > length)
          for (const [key, row] of rows) {
            // New entries have position -1, outside the previous order.
            if (seen[row.position] === 0) {
              rows.delete(key)
              disposeTask(row, failures)
              move(row)
            }
          }
        // Pin the active editor and move its neighbors around it. When
        // focus is inside the host, every row may need to cross that pin.
        // Read focus after removals so cleanup can move it to another field.
        const active = reordered && (tail.getRootNode() as Document).activeElement
        const focused = active && Node.prototype.contains.call(host!, active) ? active : null
        if (reordered && !swap && !focused) stationary(next, seen)
        let anchor: Node = tail
        for (let i = length; i-- && !stopped;) {
          const row = next[i]
          const position = row.position
          // A pure swap preserves the key set, so both displaced rows already exist.
          if (focused || (swap ? position !== i : reordered ? seen[position] !== 2 : position < 0))
            move(row, anchor, focused)
          row.update(items[i], i)
          row.position = i
          anchor = row.first
        }
        reportErrors(failures)
      })
    })
  })
}
