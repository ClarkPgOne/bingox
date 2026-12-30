import {
  draftContext,
  formRebases,
  resetReads,
  formSaves,
  formTickets,
  type AdapterResets,
} from './draft-context.js'
import {
  effect,
  flushSync,
  onCleanup,
  scopeContext,
  untrack,
  type Child,
  type Signal,
} from './index.js'
import { Reaction, draftValue, withDefaults } from './mount-context.js'
import { provide } from './components.js'

type Lifetime = number | `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`
type StorageMode = 'memory' | 'session' | 'local'
interface DraftIdentity {
  /** Separate users who edit the same record on this device. */
  account?: string
  /** Change when a draft's schema becomes incompatible. */
  version?: string | number
}
export interface RememberOptions extends DraftIdentity {
  key?: string
  validate?: (value: unknown) => boolean
  ttl?: Lifetime
  storage?: StorageMode
}
type Snapshot = { data: string; expires: number }
interface DraftField {
  read(): string | undefined
  store(data: string, now: string | undefined): (() => void) | undefined
  accept(data: string): void
  discard(previous?: string): void
  project(values: Map<Signal<unknown>, unknown>): void
}

interface PendingSave {
  accept?(): boolean
  cancel?(removed?: DraftField): void
  writes?: Map<DraftField, string | undefined>
}

// A transport may keep this callback forever. Capture only the revocable
// record, never the controller, form snapshot or serialized field values.
function receipt(save: PendingSave) {
  return () => save.accept?.() ?? false
}

interface Removal {
  observed: string
  enqueue?(action: () => void): void
  pending?: string
  followers?: ((stored: string | null | undefined, unverified: boolean) => void)[]
}

interface DraftScope {
  fields: Set<DraftField>
  pending?: PendingSave
  discarding?: {
    fields: Set<DraftField>
    restored?: Map<Signal<unknown>, { name: string; previous: string; value: unknown }>
    mounted: boolean
    clears: (() => void)[]
  }
}

interface Settings {
  scope?: DraftScope
  id: string
  storage: StorageMode
  ttl?: Lifetime
}
export interface RememberProps extends Partial<Omit<Settings, 'id' | 'scope'>>, DraftIdentity {
  id: string
  children: Child
  include?: readonly string[]
  scroll?: boolean | string
}

const scopeKey = Symbol()

// This module owns the private key and always stores plain settings.
// Reading it directly lets draft-only builds omit token value wrappers.
function parentSettings() {
  return (scopeContext()?.values as { [scopeKey]?: Settings } | undefined)?.[scopeKey]
}
const memory = new Map<
  string,
  Snapshot & { previous?: string | null; unverified?: boolean; cleared?: boolean }
>()
const inUse = new Map<string, Set<number>>()
// A reset can replace the entire Remember boundary before physical deletion.
// Coordinate only the storage object and full slot key shared by both owners.
const removals = new WeakMap<Storage, Map<string, Removal>>()

function duration(value?: Lifetime) {
  if (value === undefined) return 0
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(String(value))
  const units: Record<string, number> = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }
  if (!match || !Number(match[1])) throw new RangeError('BingoX: invalid remember lifetime')
  const ms = Number(match[1]) * units[match[2]]
  if (!Number.isFinite(ms)) throw new RangeError('BingoX: invalid remember lifetime')
  return ms
}

function identity(id: string, { account, version }: DraftIdentity) {
  if (account === undefined && version === undefined) return id
  if (typeof version === 'number' && !Number.isFinite(version))
    throw new RangeError('BingoX: invalid draft version')
  // An unscoped draft keeps its original key. Tuple encoding prevents separator collisions.
  return JSON.stringify(['scope', id, account, version])
}

function slots(settings: Settings, name: string, kind?: 'scroll' | 'auto') {
  const { storage, id } = settings
  const ttl = duration(settings.ttl)
  const base = 'bingox:' + JSON.stringify(kind ? [storage, id, name, kind] : [storage, id, name])
  // Concurrent instances get distinct slots. A stable explicit key is preferable
  // when rows can be reordered or independently mounted.
  const instances = inUse.get(base) ?? new Set<number>()
  let index = instances.size
  if (instances.has(index)) {
    index = 0
    while (instances.has(index)) index++
  }
  const key = index ? base + ':' + index : base
  onCleanup(() => {
    instances.delete(index)
    if (!instances.size) inUse.delete(base)
  })
  instances.add(index)
  inUse.set(base, instances)
  let target: Storage | undefined
  try {
    if (storage === 'local') target = window.localStorage
    if (storage === 'session') target = window.sessionStorage
  } catch {
    /* Storage can be disabled. Use this tab's memory. */
  }

  let retired: Map<string, Removal> | undefined
  if (target) {
    retired = removals.get(target)
    if (!retired) removals.set(target, (retired = new Map()))
  }

  // Keep the bytes this editor actually restored or persisted. A storage
  // event may be queued behind an older network response, so re-read the
  // slot before clearing it or writing on behalf of that response.
  let observed: string | null | undefined
  let awaitingRemoval = false
  // Seeing a peer's bytes underneath a tab-local draft does not authorize
  // an acknowledgement or discard to overwrite those bytes.
  let unverified = false
  function read() {
    try {
      return target?.getItem(key)
    } catch {
      return undefined
    }
  }
  function load() {
    try {
      let fallback = memory.get(key)
      const stored = read()
      observed = stored
      // An earlier owner may have left during form.reset(). Its disk removal
      // waits for the other fields, but the replacement must not load its draft.
      const removal = retired?.get(key)
      if (
        removal &&
        (removal.observed === stored || (stored == null && removal.pending !== undefined))
      ) {
        // A replacement may itself have been remounted before its queued
        // write reached disk. Follow the bytes written by this tab only.
        awaitingRemoval = true
        // A queued acknowledgement still needs the deletion result even
        // after another mount takes over the same slot.
        ;(removal.followers ??= []).push((stored, shadowed) => {
          if (!awaitingRemoval) return
          observed = stored
          unverified = shadowed
        })
        return removal.pending
      }
      const now = Date.now()
      const expired = (item: Snapshot) =>
        (item.expires && item.expires <= now) ||
        (ttl && (!item.expires || item.expires > now + ttl))
      // Only shadow the stale item left by a failed write. Another tab may
      // have replaced or cleared it, even while this fallback was expiring.
      if (fallback && stored !== undefined) {
        if (fallback.previous === undefined) {
          // We could not read the old value when saving. A later first read
          // can detect further changes, but never proves the disk item is stale.
          fallback.previous = stored
          fallback.unverified = stored !== null
        }
        if (
          fallback.previous !== stored ||
          (fallback.unverified && !fallback.cleared && expired(fallback))
        ) {
          memory.delete(key)
          fallback = undefined
        }
      }
      if (fallback) {
        observed = fallback.previous
        unverified = !!fallback.unverified
        if (fallback.cleared) return
      }
      const item: Snapshot | null = fallback ?? JSON.parse(stored ?? 'null')
      if (!item || !Number.isFinite(item.expires) || typeof item.data !== 'string') return
      if (expired(item)) {
        memory.delete(key)
        if (stored != null) {
          target?.removeItem(key)
          observed = null
        }
        return
      }
      return item.data
    } catch {
      return
    }
  }
  function shadow(stored: string | null) {
    observed = stored
    // Only an empty slot is safe for a follow-up write.
    unverified = stored !== null
  }
  function save(data: string, conditional = false) {
    awaitingRemoval = false
    retired?.delete(key)
    let unavailable = false
    if (conditional && target) {
      // A failed comparison is not evidence of a competing write. Retry
      // once, then shadow only the bytes we actually observed in this tab.
      let stored = read()
      if (stored === undefined) stored = read()
      if (stored !== undefined && stored !== observed) {
        if (observed !== undefined) return
        shadow(stored)
      }
      unavailable = stored === undefined || unverified
    }
    const snapshot = { data, expires: ttl ? Date.now() + ttl : 0 }
    if (target && !unavailable) {
      try {
        const raw = JSON.stringify(snapshot)
        target.setItem(key, raw)
        observed = raw
        unverified = false
        memory.delete(key)
        return
      } catch {
        // A failed ordinary write may reveal bytes replaced by another tab.
        // Keep the newer local edit as a fallback without claiming its peer.
        const stored = conditional ? observed : read()
        if (stored !== undefined && stored !== observed) shadow(stored)
      }
    }
    memory.delete(key)
    memory.set(
      key,
      storage === 'memory' ? snapshot : { ...snapshot, previous: observed, unverified },
    )
    if (memory.size > 1024) memory.delete(memory.keys().next().value!)
  }
  // A storage failure must not revive a discarded draft in this tab.
  // Shadow only the old item. A different value from another tab wins.
  function clear(defer = false) {
    awaitingRemoval = false
    const clears = settings.scope?.discarding?.clears
    const removal = retired?.get(key)
    memory.delete(key)
    if (observed == null || unverified) {
      retired?.delete(key)
      return
    }
    if (clears && defer && retired) {
      // Retire the slot now. A replacement write or a later edit cancels
      // this removal, even if it happens to serialize to the same bytes.
      const entry: Removal = { observed }
      retired.set(key, entry)
      clears.push(() => {
        if (retired?.get(key) === entry) update(() => clear())
      })
      return
    }
    // An adapter can remount this key before calling native removeItem.
    // Keep masking the discarded bytes and serialize replacement writes
    // behind that call, even though the new owner has its own slot.
    if (removal) removal.enqueue = update
    try {
      if (target) {
        if (target.getItem(key) !== observed) return
        target.removeItem(key)
        observed = null
        removal?.followers?.forEach((follow) => follow(null, false))
        return
      }
    } catch {
      // Keep the tombstone while access is blocked.
    } finally {
      if (removal && retired?.get(key) === removal) retired.delete(key)
    }
    memory.set(key, { data: '', expires: 0, previous: observed, cleared: true })
    if (memory.size > 1024) memory.delete(memory.keys().next().value!)
  }
  // A synchronous storage wrapper can re-enter the same slot before the
  // native call returns. Apply its last requested write after that call,
  // when the bytes we actually own are known again.
  let writing = false
  let pending: (() => void) | undefined
  function update(action: () => void) {
    pending = action
    if (writing) return
    writing = true
    try {
      while (pending) {
        const apply = pending
        pending = undefined
        apply()
      }
    } finally {
      writing = false
      pending = undefined
    }
  }
  function schedule(action: () => void, data?: string) {
    const removal = retired?.get(key)
    if (!removal?.enqueue) return update(action)
    // Make the newest edit available to another mount while the adapter
    // still owns the physical slot. Publish its observed bytes on completion.
    removal.pending = data
    const write = () => {
      action()
      removal.followers?.forEach((follow) => follow(observed, unverified))
    }
    removal.enqueue(removal.enqueue === update ? write : () => update(write))
  }
  return {
    load,
    save: (data: string, conditional?: boolean) => schedule(() => save(data, conditional), data),
    clear: (defer = false) => schedule(() => clear(defer)),
  }
}

// A snapshot is external input. Reject non-finite numbers and keys that
// would be unsafe to merge into ordinary objects, including inside arrays.
function snapshotValue(key: string, value: unknown) {
  if (
    key === '__proto__' ||
    key === 'prototype' ||
    key === 'constructor' ||
    (typeof value === 'number' && !Number.isFinite(value))
  )
    throw new TypeError('BingoX: invalid snapshot')
  return value
}

function matches(value: unknown, initial: unknown): boolean {
  if (initial === null || value === null) return initial === value
  if (typeof initial !== 'object') return typeof value === typeof initial
  if (Array.isArray(initial))
    return (
      Array.isArray(value) &&
      (!initial.length ||
        value.every((item, index) => matches(item, initial[index < initial.length ? index : 0])))
    )
  if (typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(initial).every(
    ([key, sample]) =>
      Object.hasOwn(value, key) && matches((value as Record<string, unknown>)[key], sample),
  )
}

function serialize(value: unknown) {
  try {
    return JSON.stringify(value, snapshotValue)
  } catch {
    // Cycles, BigInt and throwing serializers must not prevent teardown.
    return undefined
  }
}

// Read through the incoming owner after conditional branches have run. A
// nested flush is a no-op when discard itself was called from an effect.
class Rebase extends Reaction {
  constructor(private apply: () => void) {
    super(false)
  }
  protected execute() {
    untrack(this.apply)
  }
}

// A raw restore bypasses DraftReader. For an exact alias collision, hold the
// reader view fixed and replay only the raw accessor. Sharing a dependency
// with the named field, or changing a different projection, proves nothing.
function readsRawField(cell: Signal<unknown>, name: string, prior: unknown, read: () => object) {
  let descriptor: PropertyDescriptor | undefined
  let project: (() => unknown) | undefined
  function get(this: unknown) {
    return project ? project() : descriptor?.get ? descriptor.get.call(this) : descriptor?.value
  }
  try {
    descriptor = Object.getOwnPropertyDescriptor(cell, 'value')
    if (!descriptor?.configurable || (!descriptor.writable && !descriptor.set)) return false
    if (!Reflect.defineProperty(cell, 'value', { get })) return false
  } catch {
    // A proxy can refuse descriptor inspection or changes.
    return false
  }
  let restored = false
  let matches: boolean
  try {
    project = () => prior
    const record = read()
    matches = Object.hasOwn(record, name) && Object.is(Reflect.get(record, name), prior)
  } finally {
    // Never leave an old projection in a cached getter, even if the reader
    // sealed the adapter. Preserve application replacements and deletions.
    project = undefined
    const live = Object.getOwnPropertyDescriptor(cell, 'value')
    if (live?.configurable && live.get === get && live.set === descriptor.set)
      restored = Reflect.defineProperty(cell, 'value', {
        ...descriptor,
        enumerable: live.enumerable,
      })
  }
  return restored && matches
}

// Observe the leaves the application actually restores. Flattening a nested
// record or reading an unrelated field is not evidence of a competing owner.
let writing: ((cell: Signal<unknown>, value: unknown) => void) | undefined
function resetForm(form?: { reset(): void }) {
  if (!form || !formRebases.has(form)) {
    form?.reset()
    return
  }
  const reads = new Map<string, { index: number; value: unknown }>()
  const writes = new Map<Signal<unknown>, { end: number; value: unknown } | undefined>()
  resetReads.set(form, (values, restore) => {
    resetReads.delete(form)
    const release: (() => void)[] = []
    function observe(record: object, prefix: string) {
      for (const [key, initial] of Object.entries(record)) {
        const name = prefix + key
        if (initial && typeof initial === 'object') {
          observe(initial, name + '.')
          continue
        }
        let current = initial
        const get = () => {
          if (!reads.has(name)) reads.set(name, { index: reads.size, value: current })
          return current
        }
        Object.defineProperty(record, key, {
          get,
          set(next) {
            current = next
          },
        })
        // The callback may keep, mutate, delete or redefine a snapshot field.
        release.push(() => {
          const descriptor = Object.getOwnPropertyDescriptor(record, key)
          if (descriptor?.configurable && descriptor.get === get)
            Object.defineProperty(record, key, { value: current, writable: true })
        })
      }
    }
    const previous = writing
    try {
      observe(values, '')
      writing = (cell, value) => {
        writes.set(cell, writes.has(cell) ? undefined : { end: reads.size, value })
      }
      restore()
    } finally {
      writing = previous
      for (const restoreField of release) restoreField()
    }
  })
  try {
    form.reset()
  } finally {
    resetReads.delete(form)
  }
  return (
    cell: Signal<unknown>,
    name: string,
    prior: unknown,
    value: unknown,
    original: Map<Signal<unknown>, unknown>,
  ) => {
    const write = writes.get(cell)
    const source = reads.get(name)
    const direct =
      write && source && source.index < write.end && Object.is(source.value, write.value)
    return (read: () => object, current: object) => {
      // Replay this reader alone to identify transformed aliases even when
      // neither raw scalar matches. Unrelated reads do not compete for ownership.
      const projected = withDefaults(new Map(original).set(cell, value), read)
      let duplicate = false
      const conflict = Object.entries(current).some(([other, before]) => {
        if (other === name) return false
        const after = Reflect.get(projected, other)
        if (Object.is(before, after)) return false
        const alias = reads.get(other)
        if (write) return !direct || (!!alias && alias.index < write.end)
        if (Object.is(before, prior) && Object.is(after, value)) duplicate = true
        return writes.has(cell) || !!alias
      })
      return (
        conflict ||
        (duplicate &&
          (!source || !Object.is(source.value, prior) || !readsRawField(cell, name, prior, read)))
      )
    }
  }
}

class DraftReader<T> implements Signal<T> {
  constructor(private cell: Signal<T>) {}
  get value() {
    return draftValue(this.cell)
  }
  set value(value: T) {
    writing?.(this.cell, value)
    this.cell.value = value
  }
}

function restore<T>(
  cell: Signal<T>,
  settings: Settings,
  name: string,
  validate?: RememberOptions['validate'],
  automatic = false,
) {
  const slot = slots(settings, name, automatic ? 'auto' : undefined)
  const initial = untrack(() => cell.value)
  const saved = slot.load()
  if (saved !== undefined) {
    try {
      const value: unknown = JSON.parse(saved, snapshotValue)
      if (untrack(() => (validate ? validate(value) : matches(value, initial))))
        cell.value = value as T
    } catch {
      /* Ignore malformed snapshots. */
    }
  }
  let last = untrack(() => serialize(cell.value))
  const scope = settings.scope
  let revision = 0
  // Keep the original application value separate from a restored draft.
  let baseline = scope && saved !== undefined ? untrack(() => serialize(initial)) : last
  let member: DraftField | undefined
  if (scope) {
    const field: DraftField = {
      read: () => serialize(cell.value),
      accept(data) {
        baseline = data
      },
      store(data, now) {
        const ticket = ++revision
        if (now === undefined) return
        last = now
        if (now === data) slot.clear()
        else slot.save(now, true)
        // Cancellation can also leave the next receipt pending, or unmount
        // the form. Restore the live draft only if no later writer took over.
        if ((now === data) !== (now === baseline)) {
          return () => {
            if (ticket !== revision) return
            if (now === baseline) slot.clear()
            else slot.save(now, true)
          }
        }
      },
      discard(previous) {
        if (baseline === undefined) return
        const mounted = scope.fields.has(field)
        // Only a preceding restore could have changed this snapshot.
        const live = mounted && scope.discarding?.restored ? field.read() : previous
        // A getter may have unmounted this field and released its slot.
        if (!scope.discarding?.fields.delete(field)) return
        revision++
        last = baseline
        if (mounted && previous !== baseline) {
          // An accessor backed by a dependency or proxy may have no signal
          // to replay. Preserve its prior bytes before invoking the setter.
          const restored = (scope.discarding.restored ??= new Map())
          const value = JSON.parse(baseline, snapshotValue)
          if (previous !== undefined) restored.set(cell, { name, previous, value })
          if (live === previous) cell.value = value
        }
        // A preceding setter may also have flushed the persistence effect
        // while this field was still waiting for its turn.
        if (live !== previous && live !== baseline && settings.storage !== 'memory')
          scope.discarding.clears.push(() => {
            if (scope.fields.has(field)) persist()
          })
        slot.clear(true)
      },
      project(values) {
        // Preserve live object identity and cached computed values when
        // this owner already holds the default.
        if (baseline !== undefined && field.read() !== baseline)
          values.set(cell, JSON.parse(baseline, snapshotValue))
      },
    }
    if (scope.discarding) scope.discarding.mounted = true
    scope.fields.add(field)
    member = field
    onCleanup(() => {
      scope.fields.delete(field)
      // A new instance with the same key has its own baseline. Reject the
      // entire save before it can advance only the form or surviving fields.
      scope.pending?.cancel?.(field)
      // Clear before releasing the slot. Reset can mount a replacement with
      // the same key before control returns to the draft controller.
      if (scope.discarding?.fields.has(field)) field.discard()
    })
  }
  function persist() {
    // Reset flushes this effect synchronously. Read the model and its nested
    // fields to keep tracking future edits, but never store the transient reset.
    const data = serialize(cell.value)
    if (data === undefined || (member && scope?.discarding?.fields.has(member))) return
    // A revert can supersede a pending read. Once that write has started,
    // an equal storage echo must not put the field back in the queue.
    const writes = scope?.pending?.writes
    if (member && writes && (data !== last || writes.has(member))) writes.set(member, data)
    if (data !== last) {
      revision++
      last = data
      // A form can reset independently of draft.discard(). Returning to the
      // accepted model must not publish an obsolete value over another tab.
      if (scope && data === baseline) slot.clear()
      else slot.save(data)
    }
  }
  // A route can unmount synchronously before a scheduled write has flushed.
  onCleanup(persist)
  // In-memory snapshots are only consumed after unmount. Keep serialization
  // out of the per-input path, especially when the array feeds an aggregate.
  if (settings.storage !== 'memory') effect(persist)
  return scope && !automatic ? new DraftReader(cell) : cell
}

/** The compiler replaces a component-level let initializer with a scoped cell. */
export function remember<T>(_initial: T, _options?: RememberOptions): T {
  throw new Error('BingoX: use let field = remember(initial) in JSX')
}
remember.cell = <T>(cell: Signal<T>, key: string, options: RememberOptions = {}): Signal<T> => {
  if (typeof window === 'undefined') return cell
  const parent = parentSettings()
  return restore(
    cell,
    {
      id: identity(parent?.id ?? '', options),
      scope: parent?.scope,
      storage: options.storage ?? parent?.storage ?? 'memory',
      ttl: options.ttl ?? parent?.ttl,
    },
    options.key ?? key,
    options.validate,
  )
}

export interface DraftController {
  /** Capture the values being sent. Call the returned function only after a successful save. */
  beginSave(): () => boolean
  /** Restore the last accepted values and cancel pending edits on the attached form. */
  discard(): void
}

/** Own the live fields of the closest Remember boundary. Nested boundaries are independent. */
export function useDraft<T>(form?: {
  snapshot(): T
  markSaved(values: T): void
  reset(): void
}): DraftController {
  const scope = parentSettings()?.scope
  if (!scope) {
    if (typeof window === 'undefined') return { beginSave: () => () => false, discard() {} }
    throw new Error('BingoX: useDraft requires a Remember parent')
  }
  let active = true
  let owned: PendingSave | undefined
  onCleanup(() => {
    active = false
    owned?.cancel?.()
    form = undefined
  })
  return {
    beginSave() {
      if (!active) return () => false
      scope.pending?.cancel?.()
      const save: PendingSave = {}
      const values = new Map<DraftField, string | undefined>()
      let snapshot: T | undefined
      const current = () => !form || formTickets.get(form)?.(snapshot as object) !== false
      const revoke = () => {
        if (!current()) cancel()
      }
      const cancel = (removed?: DraftField) => {
        if (removed && !values.has(removed)) return
        if (form) formSaves.get(form)?.delete(revoke)
        owned = scope.pending = undefined
        save.writes = undefined
        save.cancel = save.accept = undefined
      }
      owned = scope.pending = save
      save.cancel = cancel
      // A getter may reset the attached form before it issues a snapshot ticket.
      if (form && formTickets.has(form)) {
        let callbacks = formSaves.get(form)
        if (!callbacks) formSaves.set(form, (callbacks = new Set()))
        callbacks.add(revoke)
      }
      try {
        snapshot = untrack(() => {
          // Register the entire snapshot before the first getter can unmount a field.
          for (const field of scope.fields) values.set(field, undefined)
          for (const field of values.keys()) {
            values.set(field, field.read())
            if (scope.pending !== save) return
          }
          return form?.snapshot()
        })
      } catch (error) {
        save.cancel?.()
        throw error
      }
      // User snapshot code can itself unmount the editor or start another save.
      if (scope.pending !== save || !current()) {
        // A user supplied snapshot can synchronously start another save.
        // Release this receipt before returning so its captured fields and
        // form snapshot are not retained by a caller-held callback.
        save.cancel?.()
        return receipt(save)
      }
      save.accept = () => {
        // A serializer can accept another save, reset the form or unmount a
        // field. Keep cancellation live until every read has finished, and
        // never publish a partial baseline from an obsolete receipt.
        save.accept = undefined
        try {
          if (!current()) return false
          const writes = new Map<DraftField, string | undefined>()
          save.writes = writes
          for (const [field, sent] of values) {
            if (sent === undefined) continue
            // Reserve the slot while the getter runs. A nested flush can
            // replace it even if the edit returns to the last stored value.
            writes.set(field, undefined)
            const live = untrack(field.read)
            if (writes.get(field) === undefined) writes.set(field, live)
            if (scope.pending !== save) return false
          }
          if (!current()) return false
          // Storage callbacks can also revoke this receipt. Stage all side
          // effects before publishing any of the accepted field baselines.
          const rollback: (() => void)[] = []
          for (const [field, live] of writes) {
            // Delete before calling storage. A nested flush can then enqueue
            // the same field again without calling its serializer twice.
            writes.delete(field)
            const sent = values.get(field)
            if (sent !== undefined) {
              const undo = untrack(() => field.store(sent, live))
              if (undo) rollback.push(undo)
            }
            if (scope.pending !== save) {
              for (const undo of rollback) untrack(undo)
              return false
            }
          }
          save.writes = undefined
          for (const [field, sent] of values) {
            if (sent !== undefined) field.accept(sent)
          }
          form?.markSaved(snapshot as T)
          return true
        } finally {
          save.cancel?.()
        }
      }
      return receipt(save)
    },
    discard() {
      if (!active || scope.discarding) return
      scope.pending?.cancel?.()
      untrack(() => {
        // Reset flushes bindings synchronously. Suppress transient writes
        // only for the original fields, even if it mounts new ones.
        const reset: NonNullable<DraftScope['discarding']> = {
          fields: new Set(scope.fields),
          mounted: false,
          clears: [],
        }
        scope.discarding = reset
        try {
          const conflictCheck = resetForm(form)
          // Capture the cells read by the form while its original owners are known.
          const capture = form && formRebases.get(form)
          const values = new Map<Signal<unknown>, unknown>()
          const readers = new Set<Signal<unknown>>()
          const reconcile = capture && withDefaults(values, capture, readers)
          // Snapshot every original field before a setter can edit a sibling.
          const previous = new Map<DraftField, string | undefined>()
          for (const field of reset.fields) previous.set(field, field.read())
          for (const field of reset.fields) field.discard(previous.get(field))
          // When reset already restored every field, no incoming defaults can
          // supersede the accepted form. Avoid sampling later plain edits.
          if (reconcile && (reset.restored || reset.mounted)) {
            // Keep ordinary inputs frozen, including sibling edits made by
            // a setter. Only the restored fields change in the incoming view.
            const incoming = new Map(values)
            const original = new Map<Signal<unknown>, unknown>()
            const adapters: AdapterResets = new Map()
            reset.restored?.forEach(({ name, previous, value }, cell) => {
              incoming.set(cell, value)
              if (values.has(cell)) {
                original.set(cell, values.get(cell))
              } else {
                const prior: unknown = JSON.parse(previous, snapshotValue)
                values.set(cell, prior)
                original.set(cell, prior)
                // A reader can supply a derived property alongside a raw
                // one. Isolate its contribution only for matching raw keys.
                if (adapters.has(name)) adapters.set(name, undefined)
                else
                  adapters.set(name, {
                    previous: prior,
                    value,
                    conflicts: readers.has(cell)
                      ? conflictCheck?.(cell, name, prior, value, original)
                      : undefined,
                  })
              }
            })
            if (adapters.size) withDefaults(original, () => reconcile(adapters))
            new Rebase(() => {
              if (!active) return
              for (const field of scope.fields) field.project(incoming)
              withDefaults(incoming, () => reconcile((read) => withDefaults(values, read)))
            }).invalidate()
            flushSync()
          }
          // Third-party adapters also need their baseline before storage callbacks.
          if (form && !formTickets.has(form) && !reset.mounted) form.markSaved(form.snapshot())
        } finally {
          try {
            for (const clear of reset.clears) clear()
          } finally {
            scope.discarding = undefined
          }
        }
        if (form) flushSync()
      })
    },
  }
}

function scrollPosition(settings: Settings, selector: boolean | string) {
  const slot = slots(settings, 'scroll', 'scroll')
  const target = () => (typeof selector === 'string' ? document.querySelector(selector) : window)
  const saved = slot.load()
  let frame: number | undefined
  let last: string | undefined
  if (saved && window.requestAnimationFrame) {
    try {
      const coords: unknown = JSON.parse(saved)
      if (Array.isArray(coords) && coords.length === 2 && coords.every(Number.isFinite))
        frame = window.requestAnimationFrame(() => {
          frame = undefined
          target()?.scrollTo(coords[0], coords[1])
        })
    } catch {
      /* Ignore malformed snapshots. */
    }
  }
  function capture(event: Event) {
    const node = target()
    if (!node) return
    if (
      typeof selector === 'string'
        ? event.target !== node
        : event.target !== document && event.target !== event.currentTarget
    )
      return
    // A user scroll before the next paint takes precedence over a saved position.
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    frame = undefined
    last = JSON.stringify(
      'scrollX' in node ? [node.scrollX, node.scrollY] : [node.scrollLeft, node.scrollTop],
    )
  }
  window.addEventListener('scroll', capture, true)
  onCleanup(() => {
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    window.removeEventListener('scroll', capture, true)
    if (last !== undefined && last !== saved) slot.save(last)
  })
}

/** Capture primitive local state in the subtree. No mounted view is cached. */
export function Remember(props: RememberProps): Child {
  if (typeof window === 'undefined') return props.children
  const parent = parentSettings()
  // A scope change must dispose the old subtree and its pending writes
  // before any fields are read under the new identity.
  return () => {
    const settings = {
      scope: { fields: new Set<DraftField>() },
      // Append one complete JSON token per wrapper. Escaping the entire
      // parent path again at each level makes nested keys grow exponentially.
      id: (parent?.id ?? '') + identity(JSON.stringify([null, props.id]), props),
      storage: props.storage ?? parent?.storage ?? 'memory',
      ttl: props.ttl ?? parent?.ttl,
    }
    const include = props.include
    const scroll = props.scroll
    // Capture the provider on a child reader. Conditional children must be
    // evaluated with tracking enabled, even when they return another reader.
    return untrack((view: RememberProps) => {
      provide(scopeKey, settings)
      // Keep the hook on this reader's frame, separate from user-provided keys.
      draftContext({
        ...scopeContext()!,
        remember(name, cell) {
          if (
            include
              ? include.includes(name.slice(name.lastIndexOf(':') + 1))
              : settings.storage === 'memory'
          )
            restore(cell, settings, name, undefined, true)
        },
      })
      if (scroll) scrollPosition(settings, scroll)
      return () => view.children
    }, props)
  }
}
