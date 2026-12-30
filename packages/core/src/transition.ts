import {
  For,
  effect,
  nextTick,
  onCleanup,
  signal,
  untrack,
  type Child,
  type ForProps,
} from './index.js'
import { onMounted } from './lifecycle.js'

type Motion = Animation | PromiseLike<unknown> | void
export type TransitionHook = (node: Element, signal: AbortSignal) => Motion
interface Options {
  /** Animate the first mount too. Defaults to false. */
  appear?: boolean
  /** Milliseconds for the built-in fade and move animations. */
  duration?: number
  enter?: TransitionHook
  leave?: TransitionHook
  onError?: (error: unknown) => void
}
export interface TransitionProps extends Options {
  show: boolean
  children: Child
}
type Offset = { x: number; y: number }
export interface TransitionGroupProps<T> extends Options, ForProps<T> {
  move?: boolean | ((node: Element, offset: Offset, signal: AbortSignal) => Motion)
}

/** @internal Keep the root constraint identical across all three renderers. */
export function transitionRootError() {
  return new TypeError('BingoX: a transition needs one root element')
}

function single(props: TransitionProps): ForProps<boolean> {
  return {
    get each() {
      return props.show ? [true] : []
    },
    by: () => 0,
    children: () => props.children,
  }
}

/** @internal Share the same keys and lazy child evaluation with SSR and hydration. */
export function transitionSource(view: unknown, props: unknown): ForProps<unknown> | undefined {
  if (view === Transition) return single(props as TransitionProps) as ForProps<unknown>
  if (view === TransitionGroup) return props as ForProps<unknown>
}

export function Transition(props: TransitionProps): Child {
  return transitionList(single(props), props)
}

export function TransitionGroup<T>(props: TransitionGroupProps<T>): Child {
  return transitionList(props, props)
}

type Row<T> = { key: PropertyKey; item: T; index: number; initial: boolean }
type Phase = 'enter' | 'leave' | 'move'
type Entry = { node: Element; phase?: Phase; cancel?: () => void }
type Capture = (child: Child, attach: (node: Element) => void) => void

// The keyed renderer still owns each DOM node and its scope. Keep a leaving
// row in its input until settlement, so cancellation can reuse the real row.
export function transitionList<T>(
  source: ForProps<T>,
  options: Options & Pick<TransitionGroupProps<T>, 'move'>,
  list: (props: ForProps<Row<T>>) => Child = For,
  capture?: Capture,
): Child {
  const entries = new Map<PropertyKey, Entry>()
  const rows = signal<Row<T>[]>([])
  let initial = true
  let disposed = false
  let revision = 0

  function play(entry: Entry, phase: Phase, done?: () => void, offset?: Offset) {
    entry.cancel?.()
    if (disposed) return
    const { node } = entry
    const controller = new AbortController()
    const { signal } = controller
    let animation: Animation | undefined
    const inert = phase === 'leave' && !node.hasAttribute('inert')
    if (inert) node.setAttribute('inert', '')
    entry.phase = phase
    function finish(cancel: boolean) {
      if (entry.cancel !== stop) return
      entry.phase = entry.cancel = undefined
      if (inert) node.removeAttribute('inert')
      if (cancel) controller.abort()
      animation?.cancel()
      if (!cancel && !disposed) done?.()
    }
    const stop = () => finish(true)
    entry.cancel = stop
    function fail(reason: unknown) {
      if (signal.aborted) return
      finish(false)
      if (options.onError) options.onError(reason)
      else console.error('BingoX: transition failed', reason)
    }
    try {
      let result: Motion = undefined
      if (phase === 'move' && typeof options.move === 'function')
        result = options.move(node, offset!, signal)
      else if (phase !== 'move' && options[phase]) result = options[phase]!(node, signal)
      else if (node.animate && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        const duration = options.duration ?? 180
        if (Number.isFinite(duration) && duration > 0) {
          const frames = offset
            ? [{ translate: offset.x + 'px ' + offset.y + 'px' }, { translate: '0 0' }]
            : [{ opacity: 0, offset: phase === 'enter' ? 0 : 1 }]
          result = node.animate(frames, { duration, easing: 'ease-out' })
        }
      }
      if (!result) return finish(false)
      const pending = 'finished' in result ? (animation = result).finished : result
      // A user promise may never settle. Detach its continuation immediately
      // on reversal or disposal, and observe any late rejection.
      const cancelled = new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => resolve(), { once: true })
      })
      Promise.race([pending, cancelled]).then(() => finish(false), fail)
      if (signal.aborted) animation?.cancel()
    } catch (reason) {
      fail(reason)
    }
  }

  // Measure before committing the new list, including the final collapse of
  // a leaving row. Read all rectangles before starting any animations.
  function commit(next: Row<T>[], live?: Set<PropertyKey>) {
    const generation = ++revision
    const positions = new Map<Entry, DOMRect>()
    if (options.move) {
      for (const { key } of next) {
        const entry = entries.get(key)
        if (entry && (!live || live.has(key)) && (!entry.phase || entry.phase === 'move'))
          positions.set(entry, entry.node.getBoundingClientRect())
      }
      for (const entry of positions.keys()) entry.cancel?.()
    }
    rows.value = next
    if (positions.size)
      void nextTick().then(
        () => {
          if (disposed || generation !== revision) return
          const moved: [Entry, Offset][] = []
          for (const [entry, before] of positions) {
            const after = entry.node.getBoundingClientRect()
            const x = before.left - after.left,
              y = before.top - after.top
            if (x || y) moved.push([entry, { x, y }])
          }
          for (const [entry, offset] of moved) play(entry, 'move', undefined, offset)
        },
        () => {},
      )
  }
  function remove(leaving: Row<T>) {
    untrack(() => commit(rows.value.filter((row) => row !== leaving)))
  }
  // A returning key keeps its node, but its item and index still belong to the
  // old list until the renderer drains this update. Reserve the enter phase now
  // so a move, another leave or disposal cannot start a stale animation.
  function reenter(entry: Entry) {
    entry.cancel?.()
    if (disposed) return
    const cancel = () => {
      entry.phase = entry.cancel = undefined
    }
    entry.phase = 'enter'
    entry.cancel = cancel
    queueMicrotask(() => {
      if (entry.cancel === cancel) play(entry, 'enter')
    })
  }
  function reconcile(next: Row<T>[], live: Set<PropertyKey>) {
    const old = rows.value
    const leaving: Row<T>[] = []
    for (const row of old) {
      const entry = entries.get(row.key)
      if (!entry) continue
      if (!live.has(row.key)) leaving.push(row)
      else if (entry.phase === 'leave') reenter(entry)
    }
    // Reserve the old positions while leaves run. Live accessor indices
    // still come from the new source, independent of these temporary slots.
    if (leaving.length) {
      const merged: Row<T>[] = []
      let i = 0
      for (const row of old) {
        if (!live.has(row.key) && entries.has(row.key)) merged.push(row)
        else if (i < next.length) merged.push(next[i++])
      }
      while (i < next.length) merged.push(next[i++])
      next = merged
    }
    commit(next, live)
    for (const row of leaving) {
      const entry = entries.get(row.key)
      if (entry && entry.phase !== 'leave') play(entry, 'leave', () => remove(row))
    }
  }

  effect(() => {
    const { each, by } = source
    const keys = new Set<PropertyKey>()
    const next = each.map((item, index) => {
      const key = by(item)
      if (keys.has(key)) throw Error('BingoX: duplicate key in TransitionGroup')
      keys.add(key)
      return { item, index, key, initial }
    })
    untrack(() => reconcile(next, keys))
    initial = false
  })
  onCleanup(() => {
    disposed = true
    for (const entry of entries.values()) entry.cancel?.()
    entries.clear()
  })
  return list({
    get each() {
      return rows.value
    },
    by: (row) => row.key,
    children(row) {
      const { key, initial } = row()
      const child = source.children(
        () => row().item,
        () => row().index,
      )
      function attach(node: Element) {
        const entry: Entry = { node }
        entries.set(key, entry)
        onCleanup(() => {
          entries.delete(key)
          entry.cancel?.()
        })
        if (!initial || options.appear)
          onMounted(() => {
            if (!disposed && !entry.phase) play(entry, 'enter')
          })
      }
      if (child instanceof Element) attach(child)
      else if (capture) capture(child, attach)
      else throw transitionRootError()
      return child
    },
  })
}
