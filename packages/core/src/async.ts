import { onCleanup, signal, untrack } from './index.js'

export type ActionMode = 'exclusive' | 'latest' | 'queue' | 'parallel'
export interface ActionContext {
  readonly signal: AbortSignal
  /** True only while this invocation owns the displayed outcome. */
  isCurrent(): boolean
}

export interface Action<Args extends unknown[], Result> {
  (...args: Args): Promise<Result | undefined>
  readonly pending: boolean
  readonly success: boolean
  readonly data: Result | undefined
  readonly error: unknown
  cancel(): void
  reset(): void
  retry(): Promise<Result | undefined>
}

type State<T> =
  | { status: 'idle' | 'running' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: unknown }

type Sink<T> = { current: boolean; notify?: (outcome: State<T>) => void }

interface Job<Args, T> {
  sink: Sink<T>
  args: Args
  result: Promise<T | undefined>
  resolve(value: T | undefined): void
  controller?: AbortController
}

// Retained callbacks and unfinished promises can keep this small token, but
// never the action or its setup scope once its continuation is detached.
function context<T>(signal: AbortSignal, sink: Sink<T>): ActionContext {
  return { signal, isCurrent: () => sink.current }
}

// Attach a detachable continuation. An abandoned request may never settle.
// Its promise must not keep the action or its component alive after cancellation.
function watch<T>(task: T | PromiseLike<T>, sink: Sink<T>) {
  Promise.resolve(task).then(
    (data) => sink.notify?.({ status: 'success', data }),
    (error) => sink.notify?.({ status: 'error', error }),
  )
}

function abort<T>(job: Job<unknown, T>) {
  job.sink.notify = undefined
  job.resolve(undefined)
  // A synchronous abort listener may read signals from an unrelated effect.
  if (job.controller) untrack(() => job.controller!.abort())
}

/** Create during component setup. A failed invocation reports through error and resolves undefined. */
export function action<Args extends unknown[], T>(
  run: (this: ActionContext, ...args: Args) => T | PromiseLike<T>,
  { mode = 'exclusive' }: { mode?: ActionMode } = {},
): Action<Args, T> {
  if (!['exclusive', 'latest', 'queue', 'parallel'].includes(mode))
    throw new RangeError('BingoX: invalid action mode')
  type Task = Job<Args, T>
  const state = signal<State<T>>({ status: 'idle' })
  const pending = signal(false)
  const active = new Set<Task>()
  const waiting: Task[] = []
  let current: Task | undefined
  let previous: Args | undefined
  let callback: typeof run | undefined = run

  function start(job: Task, replaced?: Task) {
    if (current) current.sink.current = false
    current = job
    job.sink.current = true
    // A queued job has no work to interrupt until its turn starts.
    job.controller = new AbortController()
    active.add(job)
    pending.value = true
    state.value = { status: 'running' }
    // Reserve the replacement first. An abort listener can synchronously
    // cancel it, dispose its owner, or start a newer invocation.
    if (replaced) {
      abort(replaced)
      if (!active.has(job)) return
    }
    const { signal } = job.controller
    function finish(outcome: State<T>) {
      if (!active.delete(job)) return
      job.sink.notify = undefined
      // A late parallel completion settles its own caller only.
      if (current === job) {
        job.sink.current = false
        state.value = outcome
        current = undefined
      }
      job.resolve(outcome.status === 'success' ? outcome.data : undefined)
      const next = waiting.shift()
      if (next) start(next)
      else pending.value = active.size > 0
    }
    job.sink.notify = finish
    try {
      // Promise resolution can read a user-defined then getter synchronously.
      // Keep that read out of the effect that dispatched the action.
      untrack(() => {
        const task = callback!.apply(context(signal, job.sink), job.args)
        // A reentrant exclusive call shares this result. Waiting for it would deadlock.
        if (task === job.result)
          throw new TypeError('BingoX: an action cannot return its own result promise')
        watch(task, job.sink)
      })
    } catch (error) {
      watch(Promise.reject(error), job.sink)
    }
  }

  function cancel() {
    const jobs = [...active, ...waiting]
    active.clear()
    waiting.length = 0
    if (current) current.sink.current = false
    current = undefined
    pending.value = false
    state.value = { status: 'idle' }
    // Clear ownership before abort handlers have a chance to start another call.
    for (const job of jobs) abort(job)
  }

  function invoke(...args: Args) {
    if (!callback) return Promise.resolve(undefined)
    if (mode === 'exclusive' && current) return current.result
    const replaced = mode === 'latest' ? current : undefined
    if (replaced) active.delete(replaced)
    previous = args
    let resolve!: Task['resolve']
    const result = new Promise<T | undefined>((accept) => {
      resolve = accept
    })
    const next = { args, result, resolve, sink: { current: false } }
    if (mode === 'queue' && current) waiting.push(next)
    else start(next, replaced)
    return result
  }

  function reset() {
    previous = undefined
    cancel()
  }
  onCleanup(() => {
    // A caller may retain a handle after unmount. Drop its setup captures.
    callback = undefined
    reset()
  })
  const handle = Object.assign(invoke, {
    cancel,
    reset,
    retry: () => (previous ? invoke(...previous) : Promise.resolve(undefined)),
  })
  return Object.defineProperties(handle, {
    pending: { get: () => pending.value },
    success: { get: () => state.value.status === 'success' },
    data: { get: () => (state.value.status === 'success' ? state.value.data : undefined) },
    error: { get: () => (state.value.status === 'error' ? state.value.error : undefined) },
  }) as Action<Args, T>
}
