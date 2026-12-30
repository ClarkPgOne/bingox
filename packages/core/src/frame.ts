import { createRoot, flushSync, onCleanup } from './index.js'

export interface FrameOptions {
  /** Time available per animation frame, in milliseconds. Defaults to 4. */
  budgetMs?: number
  signal?: AbortSignal
}

export interface FrameTask {
  /** Stop before the next unit of work. Already committed changes are preserved. */
  cancel(): void
  readonly done: Promise<'completed' | 'cancelled'>
}

/** Run bounded synchronous units on animation frames. Disposal cancels unfinished work. */
export function scheduleFrames(
  count: number,
  work: (index: number) => void,
  options: FrameOptions = {},
): FrameTask {
  const budget = options.budgetMs ?? 4
  if (!Number.isSafeInteger(count) || count < 0)
    throw new RangeError('BingoX: count must be a non-negative safe integer')
  if (!Number.isFinite(budget) || budget <= 0)
    throw new RangeError('BingoX: budgetMs must be positive and finite')
  if (typeof work !== 'function') throw new TypeError('BingoX: work must be a function')

  let resolve!: (status: 'completed' | 'cancelled') => void
  let reject!: (reason: unknown) => void
  const done = new Promise<'completed' | 'cancelled'>((yes, no) => {
    resolve = yes
    reject = no
  })
  let signal = options.signal
  let step: typeof work | undefined = work
  let release: (() => void) | undefined
  let frame: number | undefined
  let index = 0
  let running = false
  let cancelled = false

  function finish(status: 'completed' | 'cancelled' | 'failed', reason?: unknown) {
    if (!step) return
    step = undefined
    if (frame !== undefined) cancelAnimationFrame(frame)
    signal?.removeEventListener('abort', cancel)
    signal = undefined
    release?.()
    release = undefined
    if (status === 'failed') reject(reason)
    else resolve(status)
  }

  function cancel() {
    cancelled = true
    if (!running) finish('cancelled')
  }

  function schedule() {
    try {
      frame = requestAnimationFrame(run)
    } catch (error) {
      finish('failed', error)
    }
  }

  function run(timestamp: number) {
    frame = undefined
    if (!step) return
    running = true
    const errors: unknown[] = []
    try {
      // Earlier callbacks consume part of this frame. Always make at least one unit of
      // progress, even if the frame arrived late or the clock has coarse resolution.
      const deadline = Math.min(timestamp, performance.now()) + budget
      do {
        const result: unknown = step(index++)
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
          // The caller may have passed an async function to a void-returning callback.
          Promise.resolve(result).catch(() => {})
          throw new TypeError('BingoX: frame work must be synchronous')
        }
      } while (!cancelled && index < count && performance.now() < deadline)
    } catch (error) {
      errors.push(error)
    }
    // Commit earlier writes even when the last unit failed or cancelled the task.
    try {
      flushSync()
    } catch (error) {
      errors.push(error)
    }
    running = false
    if (errors.length)
      finish(
        'failed',
        errors.length === 1 ? errors[0] : new AggregateError(errors, 'BingoX: frame failed'),
      )
    else if (cancelled) finish('cancelled')
    else if (index === count) finish('completed')
    else schedule()
  }

  if (signal?.aborted) cancel()
  else if (count === 0) finish('completed')
  else {
    // A child root gives us a removable cleanup registration. Completed jobs can
    // release their closures immediately, even when the parent lives indefinitely.
    release = createRoot((dispose) => {
      onCleanup(() => {
        release = undefined
        cancel()
      })
      return dispose
    })
    signal?.addEventListener('abort', cancel, { once: true })
    schedule()
  }
  return { done, cancel }
}

export { selectSignal } from './selection.js'
export { createGridWindow, gridRange } from './grid-window.js'
export type { GridMetrics, GridRange, GridWindow } from './grid-window.js'
