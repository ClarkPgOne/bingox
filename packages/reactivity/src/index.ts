import { cancel, enqueue, prioritize, reportErrors } from '@bingox/scheduler'

export interface ReadonlySignal<T> {
  readonly value: T
}
export interface Signal<T> {
  value: T
}
export { reportErrors }

type Cleanup = () => void
type Task = Cleanup | { stop(): void }
let owner: Scope | undefined
let active: Reaction | undefined
// An immutable provider chain. Only providers and their observers retain a frame.
type Frame = {
  readonly values: object
  capture<T>(result: T): T
  onError?(error: unknown): void
}
type InternalFrame = Frame & {
  remember?(name: string, cell: Signal<unknown>): void
}
let context: InternalFrame | undefined

// Only the implicit form baseline read sees this view. Nested observers keep
// tracking live values. No temporary signal writes, revisions or notifications.
let defaults:
  | ((
      cell: ReadonlySignal<unknown>,
      compute?: () => unknown,
      frame?: Frame,
      dirty?: boolean | null,
    ) => unknown)
  | undefined

/** @internal Read the incoming fields without replacing their drafts. */
export function withDefaults<T>(
  values: Map<Signal<unknown>, unknown>,
  read: () => T,
  readers?: Set<Signal<unknown>>,
): T {
  const previous = defaults
  const cache = new Map<ReadonlySignal<unknown>, unknown>()
  const reading = Symbol()
  const scope = new Scope()
  // Walk the existing inputs, never the subscribers. Preserve unrelated live
  // caches, including dependencies deliberately sampled with untrack().
  const seen = new Map<Computed<unknown>, boolean>()
  function changes(dep?: Dependency): boolean {
    if (dep instanceof Cell) {
      if (readers) values.set(dep, dep.peek())
      return values.has(dep) && !Object.is(values.get(dep), dep.peek())
    }
    if (dep instanceof AdapterDependency) {
      readers?.add(dep.adapter)
      return values.has(dep.adapter)
    }
    return dep?.computed ? affected(dep.computed) : false
  }
  function affected(node: Computed<unknown>): boolean {
    if (seen.has(node)) return seen.get(node)!
    seen.set(node, true)
    const changed = changes(node.firstDep) || changes(node.second) || !!node.rest?.some(changes)
    seen.set(node, changed)
    return changed
  }
  defaults = (cell, compute, frame, dirty) => {
    if (!compute) {
      if (readers) {
        if (cell instanceof Cell) values.set(cell, cell.peek())
        else readers.add(cell)
      }
      return values.has(cell) ? values.get(cell) : cell instanceof Cell ? cell.peek() : cell.value
    }
    if (dirty === false && cell instanceof Computed && !affected(cell)) {
      const current = defaults
      defaults = undefined
      try {
        return cell.value
      } finally {
        defaults = current
      }
    }
    // Use a private cache and lifetime. An inferred baseline must retain
    // computed identity and providers without mutating the live graph.
    if (cache.has(cell)) {
      const value = cache.get(cell)
      if (value === reading) throw Error('BingoX: circular computed')
      return value
    }
    cache.set(cell, reading)
    try {
      const value = scope.setup(() => {
        context = frame
        return compute()
      })
      cache.set(cell, value)
      return value
    } catch (error) {
      cache.delete(cell)
      throw error
    }
  }
  try {
    return read()
  } finally {
    defaults = previous
    scope.stop()
  }
}

/** @internal Shared by the optional component and server entries. */
export function scopeContext(frame?: Frame | null): Frame | undefined {
  if (frame !== undefined && owner) context = frame ?? undefined
  return context
}

export function untrack<T>(fn: () => T): T
export function untrack<A, T>(fn: (value: A) => T, value: A): T
export function untrack<A, T>(fn: (value?: A) => T, value?: A): T {
  const previous = active,
    parent = context
  active = undefined
  try {
    if (arguments.length === 1) return fn()
    const result = fn(value)
    // A provider may return a reader instead of immediately constructing a DOM subtree.
    return context && context !== parent ? context.capture(result) : result
  } finally {
    active = previous
    context = parent
  }
}

/** @internal Let cleanup finish before reporting errors. */
export function disposeTask(task: Task, errors: unknown[]) {
  try {
    if (typeof task === 'function') task()
    else task.stop()
  } catch (error) {
    errors.push(error)
  }
}

// A failed setup can fail again while rolling back. Preserve the original
// exception and leave a single failure unchanged.
function rollback(error: unknown, task: Task): never {
  const errors: [unknown, ...unknown[]] = [error]
  disposeTask(task, errors)
  return reportErrors(errors)
}

/** @internal Detect a nested synchronous flush during setup or insertion. */
export function hasOwner() {
  return !!owner
}

/** @internal A reader may unmount its owner during a nested insertion. */
export function ownerStopped() {
  return owner?.stopped
}

export class Scope {
  /** @internal */
  declare stopped?: boolean
  declare protected tasks?: Task[]
  add(fn: Task) {
    ;(this.tasks ??= []).push(fn)
  }
  // Remove the newest registration, including repeated cleanup callbacks.
  delete(fn: Task) {
    const tasks = this.tasks
    if (tasks) {
      const i = tasks.lastIndexOf(fn)
      if (i >= 0) tasks.splice(i, 1)
    }
  }
  stop() {
    this.clear()
  }
  clear() {
    const tasks = this.tasks
    if (!tasks) return
    this.tasks = undefined
    untrack(() => {
      const errors: unknown[] = []
      const many = tasks.length > 1
      while (tasks.length) disposeTask(tasks.pop()!, errors)
      reportErrors(errors, many)
    })
  }
  // Used by detached rows and roots. Restore both contexts even if user setup fails.
  setup<T>(init: () => T): T
  setup<T>(init: (dispose: Cleanup) => T, dispose: Cleanup): T
  setup<T>(init: (() => T) | ((dispose: Cleanup) => T), dispose?: Cleanup): T {
    const parent = owner
    owner = this
    try {
      // Only roots pass a disposer. Keep this temporary closure outside the disposer scope.
      return untrack(dispose ? () => init(dispose) : (init as () => T))
    } catch (error) {
      return rollback(error, dispose ?? this)
    } finally {
      owner = parent
      // A synchronously disposed root can still register work as setup returns.
      if (this.stopped) this.clear()
    }
  }
}

export function onCleanup(dispose: Cleanup) {
  if (!owner) throw Error('BingoX: onCleanup needs a root')
  owner.add(dispose)
}

// The returned handle closes over the parent and scope only.
// A caller retaining an already-used disposer must not keep the view and its captures alive.
export function createRoot<T>(setup: (dispose: Cleanup) => T, detached?: boolean): T {
  const scope = new Scope()
  let parent = detached ? undefined : owner
  parent?.add(dispose)
  function dispose() {
    parent?.delete(dispose)
    parent = undefined
    scope.stopped = true
    scope.clear()
  }
  return scope.setup(setup, dispose)
}

/** @internal Identify the observer reading an optional component model. */
export function currentReaction() {
  return active
}

export function isTracking() {
  return !!active
}
export function createDependency(): { track(): void; notify(): void; readonly empty: boolean } {
  return new Dependency()
}

/** Low-level subscription slot shared by signals and the optional store. */
export class Dependency {
  /** @internal Follow computed inputs only during a draft projection. */
  declare computed?: Computed<unknown>
  get empty() {
    return !this.first
  }
  // Two readers (an input and its validation text) can share a source without a set.
  // A third reader promotes the group until it empties, avoiding churn on reruns.
  // Only signal cells reserve the first reader slot during construction.
  declare protected first?: Reaction | Set<Reaction> | undefined
  declare protected second?: Reaction
  track(observer = active) {
    if (!observer) return
    const current = this.first
    if (!current) this.first = observer
    else if (current === observer || this.second === observer) return
    else if (current instanceof Set) {
      if (current.has(observer)) return
      current.add(observer)
    } else if (!this.second) this.second = observer
    else {
      this.first = new Set([current, this.second, observer])
      this.second = undefined
    }
    observer.link(this)
  }
  remove(sub: Reaction) {
    const current = this.first
    if (current === sub || (current instanceof Set && current.delete(sub) && !current.size)) {
      if ((this.first = this.second)) this.second = undefined
    } else if (this.second === sub) this.second = undefined
  }
  notify(except?: Reaction) {
    const current = this.first
    if (current instanceof Set) {
      for (const sub of current) if (sub !== except) sub.invalidate()
    } else {
      // Invalidating a computed can detach it and promote the second reader.
      const second = this.second
      if (current !== except) current?.invalidate()
      if (second !== except) second?.invalidate()
    }
  }
}

// Wrapped accessors need an identity in the graph even when they expose only
// their underlying signal's dependencies. The adapter still owns notifications.
class AdapterDependency extends Dependency {
  constructor(readonly adapter: Signal<unknown>) {
    super()
  }
}
const adapters = new WeakMap<Signal<unknown>, AdapterDependency>()

/** @internal Deep and user-supplied signals can have their own accessors. */
export function draftValue<T>(cell: Signal<T>): T {
  if (active instanceof Computed && !(cell instanceof Cell)) {
    let dep = adapters.get(cell)
    if (!dep) adapters.set(cell, (dep = new AdapterDependency(cell)))
    dep.track()
  }
  return defaults && (!active || active instanceof DraftProbe) ? (defaults(cell) as T) : cell.value
}

export class Cell<T> extends Dependency implements Signal<T> {
  peek() {
    return this.data
  }
  declare private data: T
  constructor(initial: T) {
    super()
    this.data = initial
    // Keep the first reader beside the value, without allocating a side table.
    this.first = undefined
  }
  get value() {
    this.track()
    return !active && defaults ? (defaults(this) as T) : this.data
  }
  set value(next: T) {
    if (Object.is(this.data, next)) return
    this.data = next
    this.notify()
  }
}

export function signal<T>(initial: T): Signal<T>
export function signal<T>(initial: T, field?: unknown): Signal<T> {
  const cell = new Cell(initial)
  // Ordinary signals and array callbacks have no compiler-generated field name.
  if (typeof field === 'string') context?.remember?.(field, cell)
  return cell
}

// An ordinary text binding has exactly one source.
// More complex expressions spill into an array, and can change their dependencies on every run.
export abstract class Reaction<Result = unknown> extends Scope {
  /** @internal */
  declare firstDep?: Dependency
  /** @internal */
  declare second?: Dependency
  /** @internal */
  declare rest?: Dependency[]
  declare protected context?: Frame
  declare protected parent: Scope | undefined
  // Bindings owned only by their scope need no permanent reference back to it.
  constructor(attached = true, retainParent = true) {
    super()
    // Context-free list rows do not need a frame slot on every observer.
    if (context) this.context = context
    if (attached) {
      if (retainParent) this.parent = owner
      owner?.add(this)
    }
  }
  /** @internal Record a dependency after the source has accepted this reader. */
  link(dep: Dependency) {
    if (!this.firstDep) this.firstDep = dep
    else if (!this.second) this.second = dep
    else (this.rest ??= []).push(dep)
  }
  protected unlink() {
    this.firstDep?.remove(this)
    this.second?.remove(this)
    this.second = this.firstDep = undefined
    const deps = this.rest
    // Reuse short arrays and release oversized buffers after a large read.
    if (deps) {
      if (deps.length > 128) this.rest = undefined
      while (deps.length) deps.pop()!.remove(this)
    }
  }
  #reset() {
    if (this.firstDep) this.unlink()
    this.clear()
  }
  stop() {
    if (this.stopped) return
    this.stopped = true
    cancel(this)
    this.parent?.delete(this)
    this.parent = this.context = undefined
    this.#reset()
  }
  // Reruns keep any new dependencies on failure so a later write can recover.
  protected track() {
    const parent = owner,
      previous = active,
      frame = context
    context = this.context
    owner = active = this
    try {
      return this.execute()
    } finally {
      active = previous
      context = frame
      owner = parent
      if (this.stopped) this.#reset()
    }
  }
  // Only scheduled reruns report to a boundary. A synchronous computed read
  // must throw to its caller so local try/catch and normal setup cleanup work.
  run(synchronousRead?: boolean) {
    if (this.stopped) return
    try {
      this.#reset()
      // An onCleanup callback may have disposed this observer while it was resetting.
      if (!this.stopped) this.track()
    } catch (error) {
      const handle = !synchronousRead && this.context?.onError
      if (!handle) throw error
      handle(error)
    }
  }
  protected abstract execute(): Result
  // Text bindings acquire a slot on first enqueue. Effects and controls reserve it.
  declare slot?: number
  // Only setup needs failure cleanup and detachment. The common rerun calls track directly.
  start(detachStatic?: boolean) {
    try {
      return this.track()
    } catch (error) {
      rollback(error, this)
    } finally {
      if (detachStatic && !this.firstDep && !this.tasks?.length) owner?.delete(this)
    }
  }
  invalidate() {
    enqueue(this)
  }
}

class Effect extends Reaction {
  override slot = 0
  #fn?: () => void
  constructor(fn: () => void) {
    super()
    this.#fn = fn
  }
  protected execute() {
    const fn = this.#fn
    fn!()
  }
  override stop() {
    this.#fn = undefined
    super.stop()
  }
}
/** @internal Only DOM readers and ordinary effects can reconcile synchronously.
 * Computeds must continue to observe their sources directly, including before a flush.
 */
export function canSelectChild() {
  return active?.invalidate === Reaction.prototype.invalidate
}

/** @internal Mark a compiled selector before reading its live children. */
export function selectSource<T>(value: T): T {
  if (active instanceof Effect) prioritize(active)
  return value
}

export function effect(fn: () => void): Cleanup {
  const watcher = new Effect(fn)
  watcher.start()
  return () => watcher.stop()
}

class Computed<T> extends Reaction implements ReadonlySignal<T> {
  readonly #dep = new Dependency()
  // A third state distinguishes reentrant reads from ordinary invalidation.
  #dirty: boolean | null = true
  #cached!: T
  readonly #read: () => T
  constructor(read: () => T) {
    super()
    this.#dep.computed = this
    this.#read = read
  }
  override stop() {
    this.#cached = (this.#dep.computed = undefined) as T
    super.stop()
  }
  override invalidate() {
    // A failed read is dirty but remains linked for a future retry. A pending
    // invalidation has already unlinked its inputs. Ignore in-flight writes.
    if (this.#dirty === null || !this.firstDep) return
    this.#dirty = true
    this.#cached = undefined as T
    // Retain cleanup callbacks until reevaluation, but release obsolete inputs now.
    this.unlink()
    this.#dep.notify()
  }
  protected execute() {
    const read = this.#read
    this.#dirty = null
    try {
      this.#cached = read()
      this.#dirty = false
    } catch (error) {
      this.#dirty = true
      // A direct read without observers needs no future notifications.
      if (this.#dep.empty) this.unlink()
      throw error
    }
  }
  get value() {
    // The optional draft projection decides whether this cache remains valid.
    if (this.stopped) return untrack(this.#read)
    if (!active && defaults) return defaults(this, this.#read, this.context, this.#dirty) as T
    if (this.#dirty === null) throw Error('BingoX: circular computed')
    this.#dep.track()
    if (this.#dirty) this.run(true)
    // The read itself may dispose its owner. Return that result without retaining it.
    const result = this.#cached
    if (this.stopped) this.#cached = undefined as T
    return result
  }
}
export function computed<T>(read: () => T): ReadonlySignal<T> {
  return new Computed(read)
}

// A draft reader can produce exactly the same scalar as a raw form field.
// Observe the raw source independently, projecting wrapped reads through
// draftValue so they cannot supply evidence for their own raw alias.
class DraftProbe extends Reaction {
  constructor(private read: () => unknown) {
    super(false)
  }
  protected execute() {
    this.read()
  }
  override invalidate() {}
}

/** @internal Only called for ambiguous scalar transitions during discard. */
export function readsRaw(cell: Signal<unknown>, read: () => unknown) {
  const source = new DraftProbe(() => cell.value)
  const model = new DraftProbe(read)
  try {
    source.start()
    if (!source.firstDep) return false
    model.start()
    const has = (dep: Dependency) =>
      dep === model.firstDep || dep === model.second || !!model.rest?.includes(dep)
    return (
      has(source.firstDep) &&
      (!source.second || has(source.second)) &&
      (source.rest?.every(has) ?? true)
    )
  } finally {
    model.stop()
    source.stop()
  }
}
