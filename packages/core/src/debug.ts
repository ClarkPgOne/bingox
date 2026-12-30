import {
  computed as coreComputed,
  signal as coreSignal,
  isTracking,
  onCleanup,
  untrack,
  type ReadonlySignal,
  type Signal,
} from './index.js'

export interface TraceEvent {
  kind: 'state' | 'computed'
  name: string
  before: string
  after: string
  inputs: string[]
}

type Sink = (event: TraceEvent) => void
let sink: Sink | undefined
let collecting: { emit: Sink; inputs: Set<string> } | undefined

/**
 * Capture named cells created synchronously during setup. Each traced cell needs
 * an owner, so wrap mount/createRoot or call trace inside an existing root.
 * Later writes and lazy reads report to that cell's sink until its owner stops.
 */
export function trace<T>(setup: () => T, emit: Sink): T {
  const previous = sink
  sink = emit
  try {
    return setup()
  } finally {
    sink = previous
  }
}

type Capture = {
  emit?: Sink
  last?: { text: string; identity: unknown }
}

function capture(): Capture | undefined {
  if (!sink) return
  const cell: Capture = { emit: sink }
  onCleanup(() => {
    cell.emit = undefined
    cell.last = undefined
  })
  return cell
}

function input(name: string, emit: Sink) {
  if (collecting?.emit === emit && isTracking()) collecting.inputs.add(name)
}

// Avoid traversing proxies, calling user coercion hooks, or keeping invalidated results alive.
function display(value: unknown) {
  if (typeof value === 'function') return '[function]'
  if (value !== null && typeof value === 'object') return '[object]'
  return Object.is(value, -0) ? '-0' : String(value)
}

/** @internal Share the active trace with the optional store debugger. */
export function captureStore() {
  const cell = capture()
  if (!cell) return
  return {
    read(name: string) {
      if (cell.emit) input(name, cell.emit)
    },
    write(name: string, previous: unknown, next: unknown) {
      if (cell.emit)
        untrack(cell.emit, {
          kind: 'state',
          name,
          before: display(previous),
          after: display(next),
          inputs: [],
        })
    },
  }
}

function identity(value: unknown) {
  return typeof value === 'function' || (value !== null && typeof value === 'object')
    ? new WeakRef(value)
    : value
}

function same(previous: unknown, next: unknown) {
  return previous instanceof WeakRef
    ? next !== undefined && previous.deref() === next
    : Object.is(previous, next)
}

export function signal<T>(initial: T, name?: string): Signal<T>
export function signal<T>(initial: T, name?: string, field?: string): Signal<T> {
  // The JSX compiler supplies the optional draft key only for named fields.
  const source = (coreSignal as (initial: T, key?: string) => Signal<T>)(initial, field)
  if (name === undefined) return source
  const cell = capture()
  if (!cell) return source
  return {
    get value() {
      if (cell.emit) input(name, cell.emit)
      return source.value
    },
    set value(next) {
      const previous = untrack(() => source.value)
      if (Object.is(previous, next)) return
      source.value = next
      if (cell.emit)
        untrack(cell.emit, {
          kind: 'state',
          name,
          before: display(previous),
          after: display(next),
          inputs: [],
        })
    },
  }
}

export function computed<T>(read: () => T, name: string): ReadonlySignal<T> {
  const cell = capture()
  if (!cell) return coreComputed(read)
  const source = coreComputed(() => {
    if (!cell.emit) return read()
    const outer = collecting
    const inputs = new Set<string>()
    collecting = { emit: cell.emit, inputs }
    let next: T
    try {
      next = read()
    } finally {
      collecting = outer
    }
    const previous = cell.last
    if (cell.emit && (!previous || !same(previous.identity, next))) {
      const after = display(next)
      cell.last = { text: after, identity: identity(next) }
      if (previous)
        untrack(cell.emit, {
          kind: 'computed',
          name,
          before: previous.text,
          after,
          inputs: [...inputs],
        })
    }
    return next
  })
  return {
    get value() {
      if (cell.emit) input(name, cell.emit)
      return source.value
    },
  }
}

/** Track complete keyed-map reevaluations in debug builds, without storing rows or keys. */
export function traceList<T>(name: string, read: () => T): () => T {
  const cell = capture()
  if (!cell) return read
  let mounted = false
  return () => {
    if (!cell.emit) return read()
    const previous = collecting
    const inputs = new Set<string>()
    collecting = { emit: cell.emit, inputs }
    let result: T
    try {
      result = read()
    } finally {
      collecting = previous
    }
    if (mounted && cell.emit) {
      untrack(cell.emit, {
        kind: 'computed',
        name,
        before: '[rows]',
        after: '[rebuilt]',
        inputs: [...inputs],
      })
    }
    mounted = true
    return result
  }
}
