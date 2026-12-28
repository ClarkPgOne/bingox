type Callback = () => void
// Positive slots store the one-based queue position returned by push.
// Idle jobs use zero, or omit the slot until their first scheduled update.
type Job = { run(): void; slot?: number }

const queue: (Job | undefined)[] = []
const resolved = Promise.resolve()
let pending: Promise<void> | undefined
// A nonzero initial queue length also guards against nested flushes.
let initialSize = 0

// A reaction is already a queue entry. Only standalone callbacks need adapters.
const callbacks = new WeakMap<Callback, Job>()
export function queueJob(job: Job | Callback) {
  if (typeof job !== 'function') return enqueue(job)
  let entry = callbacks.get(job)
  if (!entry) {
    entry = { run: () => job() }
    callbacks.set(job, entry)
  }
  enqueue(entry)
}

export function cancelJob(job: Job | Callback) {
  const entry = typeof job === 'function' ? callbacks.get(job) : job
  if (entry) cancel(entry)
}

/** @internal Used directly by reactive bindings. */
export function enqueue(job: Job) {
  if (job.slot) return
  job.slot = queue.push(job)
  // Keep the scheduled drain across synchronous commits until the microtask runs.
  pending ??= resolved.then(() => {
    try {
      flush()
    } finally {
      pending = undefined
    }
  })
}

/** @internal */
export function cancel(job: Job) {
  if (job.slot) {
    queue[job.slot - 1] = undefined
    job.slot = 0
  }
}

/** @internal Preserve a lone failure and surface every error in a failed batch. */
export function reportErrors(errors: [unknown, ...unknown[]], aggregate?: boolean): never
export function reportErrors(errors: unknown[], aggregate?: boolean): void
export function reportErrors(errors: unknown[], aggregate?: boolean) {
  if (errors.length)
    throw errors.length === 1 && !aggregate
      ? errors[0]
      : new AggregateError(errors, 'BingoX: batch failed')
}
function flush() {
  if (initialSize) return
  initialSize = queue.length
  let runs: Map<Job, number> | undefined
  const errors: unknown[] = []
  let i = 0
  try {
    for (; i < queue.length; i++) {
      const job = queue[i]
      if (!job) continue
      job.slot = 0
      // All initial entries are unique. Track run counts only when a job schedules more work.
      if (i >= initialSize) {
        runs ??= new Map()
        // Budget the extra runs. An initial job already spent one before counting began.
        const remaining = runs.get(job) ?? 100
        if (!remaining || (remaining === 1 && queue.indexOf(job) < initialSize)) {
          errors.push(Error('BingoX: circular updates'))
          break
        }
        runs.set(job, remaining - 1)
      }
      try {
        job.run()
      } catch (error) {
        errors.push(error)
      }
    }
  } finally {
    for (; i < queue.length; i++) {
      const job = queue[i]
      if (job) job.slot = 0
    }
    initialSize = queue.length = 0
  }
  reportErrors(errors)
}

export function nextTick(): Promise<void> {
  return pending ?? resolved
}
export { flush as flushSync }
