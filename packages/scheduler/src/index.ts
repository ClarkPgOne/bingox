type Callback = () => void
// Positive slots store the one-based queue position returned by push.
// Idle jobs use zero, or omit the slot until their first scheduled update.
type Job = { run(): void; slot?: number }

const queue: (Job | undefined)[] = []
const resolved = Promise.resolve()
let pending: Promise<void> | undefined
// A nonzero initial queue length also guards against nested flushes.
let initialSize = 0

// Keep mount jobs out of the current drain without moving them into an
// independent microtask. Their writes and errors still belong to nextTick.
let resume: Callback | undefined
type MountJob = Job & { stopped?: boolean }
const deferred: MountJob[] = []
function resumeMounts() {
  resume = undefined
  for (const job of deferred) if (!job.stopped) enqueue(job)
  deferred.length = 0
}

/** @internal Restore mount work after a synchronous setup flush. */
export function deferMount(job: MountJob) {
  deferred.push(job)
  resume = resumeMounts
}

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
  job.slot ||= queue.push(job)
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
    resume?.()
  }
  reportErrors(errors)
}

export function nextTick(): Promise<void> {
  return pending ?? resolved
}
export { flush as flushSync }

type Selector = Job & { order?: number }
let nextOrder = 0

// A retained child can subscribe before its parent when a guard reruns.
// Keep selectors in creation order ahead of regular jobs. Never move work
// across an executing job, or shift a job without updating its cancel slot.
function scheduleSelector(this: Selector) {
  if (this.slot) return
  enqueue(this)
  let i = this.slot! - 1
  while (i > 0) {
    const prior: Selector | undefined = queue[i - 1]
    if (prior) {
      if (prior.slot !== i || (prior.order && prior.order < this.order!)) break
      prior.slot = i + 1
    }
    queue[i--] = prior
  }
  queue[i] = this
  this.slot = i + 1
}

/** @internal Opt in only for compiled selectors that retain active child observers. */
export function prioritize(job: Selector & { invalidate(): void }) {
  if (!job.order) {
    job.order = ++nextOrder
    job.invalidate = scheduleSelector
  }
}
