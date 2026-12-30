import { effect, onCleanup, signal, type ReadonlySignal } from './index.js'

/** Uniform rows in a document-scrolling CSS grid. Sizes are in CSS pixels. */
export interface GridMetrics {
  columns: number
  rowHeight: number
  gap?: number
}

export interface GridRange {
  /** Slice boundaries. end is exclusive, including for an incomplete final row. */
  start: number
  end: number
  /** Reserved block size and leading space for unmounted rows. */
  height: number
  offset: number
}

function extent(count: number, { columns, rowHeight, gap = 0 }: GridMetrics, overscan: number) {
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !Number.isSafeInteger(columns) ||
    columns < 1 ||
    !Number.isFinite(rowHeight) ||
    rowHeight <= 0 ||
    !Number.isFinite(gap) ||
    gap < 0 ||
    !Number.isSafeInteger(overscan) ||
    overscan < 0
  )
    throw new RangeError('BingoX: invalid grid dimensions or overscan')
  const rows = Math.ceil(count / columns)
  const pitch = rowHeight + gap
  return { rows, pitch, height: rows ? rows * pitch - gap : 0 }
}

/** scrollTop is relative to the top of the grid and can be negative. */
export function gridRange(
  count: number,
  metrics: GridMetrics,
  scrollTop: number,
  viewport: number,
  overscan = 2,
): GridRange {
  const { rows, pitch, height } = extent(count, metrics, overscan)
  if (!Number.isFinite(scrollTop) || !Number.isFinite(viewport) || viewport < 0)
    throw new RangeError('BingoX: invalid grid viewport')
  const first = Math.max(0, Math.floor(scrollTop / pitch) - overscan)
  const last = Math.min(rows, Math.ceil((scrollTop + viewport) / pitch) + overscan)
  if (!viewport || first >= last) return { start: 0, end: 0, height, offset: 0 }
  return {
    start: first * metrics.columns,
    end: Math.min(count, last * metrics.columns),
    height,
    offset: first * pitch,
  }
}

export interface GridWindow {
  ref(element: HTMLElement): void
  readonly range: ReadonlySignal<GridRange>
  /** Re-measure after a non-reactive layout change above the grid. */
  refresh(): void
}

interface Grid {
  measure(): void
  reserve(): void
  locate(): void
  publish(): void
}

const queues = new WeakMap<Window, ReturnType<typeof createQueue>>()

// Read all sizes, reserve the full document height, then read positions. A page
// with many adjacent grids should never measure all of them at the same top.
function createQueue(win: Window) {
  const grids = new Set<Grid>()
  let frame: number | undefined
  let dirty = false
  function run() {
    frame = undefined
    if (dirty) {
      dirty = false
      for (const grid of grids) grid.measure()
      for (const grid of grids) grid.reserve()
    }
    for (const grid of grids) grid.locate()
    for (const grid of grids) grid.publish()
  }
  function scroll() {
    if (frame === undefined) frame = win.requestAnimationFrame(run)
  }
  function refresh() {
    dirty = true
    scroll()
  }
  // Data changes arrive during a reactive flush. Measure once after the DOM has
  // committed, before paint, so a search needn't display a stale window for a frame.
  // User scrolling and resize delivery remain limited to animation frames.
  let queued = false
  function commit() {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (!grids.size) return
      if (frame !== undefined) win.cancelAnimationFrame(frame)
      dirty = true
      run()
    })
  }
  win.addEventListener('scroll', scroll, { passive: true })
  win.addEventListener('resize', refresh)
  return {
    refresh,
    commit,
    add(grid: Grid) {
      grids.add(grid)
      return () => {
        grids.delete(grid)
        if (grids.size) return commit()
        win.removeEventListener('scroll', scroll)
        win.removeEventListener('resize', refresh)
        if (frame !== undefined) win.cancelAnimationFrame(frame)
        queues.delete(win)
      }
    },
  }
}

/**
 * Bind ref to a border-box grid with align-content:start and no block padding.
 * Render items.slice(range.value.start, range.value.end) in a keyed For.
 * Call inside a component or root. count may also read reactive layout inputs.
 */
export function createGridWindow(
  count: () => number,
  measure: (element: HTMLElement) => GridMetrics,
  overscan = 2,
): GridWindow {
  const range = signal<GridRange>({ start: 0, end: 0, height: 0, offset: 0 })
  let refresh: (() => void) | undefined
  function ref(el: HTMLElement) {
    const win = el.ownerDocument.defaultView
    if (!win || refresh) throw new Error('BingoX: a grid window requires one live document host')
    const queue = queues.get(win) ?? createQueue(win)
    queues.set(win, queue)
    refresh = queue.refresh
    const { height, paddingTop } = el.style
    let size = 0
    let metrics: GridMetrics
    let next: GridRange
    const release = queue.add({
      measure() {
        metrics = measure(el)
      },
      reserve() {
        const value = extent(size, metrics, overscan).height + 'px'
        if (el.style.height !== value) el.style.height = value
      },
      locate() {
        next = gridRange(size, metrics, -el.getBoundingClientRect().top, win.innerHeight, overscan)
      },
      publish() {
        const prev = range.value
        if (prev.offset !== next.offset) el.style.paddingTop = next.offset + 'px'
        if (
          prev.start !== next.start ||
          prev.end !== next.end ||
          prev.height !== next.height ||
          prev.offset !== next.offset
        )
          range.value = next
      },
    })
    let width: number | undefined
    const observer = new win.ResizeObserver(([entry]) => {
      if (entry && width !== entry.contentRect.width) {
        width = entry.contentRect.width
        refresh?.()
      }
    })
    observer.observe(el)
    onCleanup(() => {
      observer.disconnect()
      release()
      refresh = undefined
      el.style.height = height
      el.style.paddingTop = paddingTop
    })
    effect(() => {
      size = count()
      queue.commit()
    })
  }
  return { ref, range, refresh: () => refresh?.() }
}
