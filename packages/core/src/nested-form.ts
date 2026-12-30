import { formRebases, formSaves, formTickets, resetReads } from './draft-context.js'
import { createForm, type FormState } from './forms.js'
import { onCleanup } from './index.js'

export type NestedSnapshot<T> = { readonly [K in keyof T]: NestedSnapshot<T[K]> }
type Errors = Partial<Record<string, string>>
export interface NestedFormOptions<T> {
  /** Supply the accepted record when the reader can already contain restored edits. */
  initial?: T
  /** Pure synchronous validation. Return dotted paths and messages, or an empty record. */
  validate?(values: NestedSnapshot<T>): Errors
}

export interface NestedFormState<T> extends Omit<
  FormState<Record<string, string>>,
  'snapshot' | 'markSaved'
> {
  snapshot(): NestedSnapshot<T>
  markSaved(snapshot: NestedSnapshot<T>): void
}

// JSON leaves never contain undefined or NaN. These two scalar markers
// preserve container identity, including an empty array vs an empty object.
// Names stay identical to their native control names, even for array indices.
type Flat = Record<string, string | number | boolean | null | undefined>
function project(root: object): Flat {
  const fields: Flat = Object.create(null)
  const stack = new Set<object>()
  function visit(value: unknown, path: string) {
    if (value === null || typeof value !== 'object') {
      if (
        path &&
        (value === null ||
          typeof value === 'string' ||
          typeof value === 'boolean' ||
          (typeof value === 'number' && Number.isFinite(value)))
      ) {
        fields[path] = value
        return
      }
      throw new TypeError('BingoX: expected a JSON value at ' + (path || 'form root'))
    }
    const array = Array.isArray(value)
    if (array ? !path : Object.getPrototypeOf(value) !== Object.prototype)
      throw new TypeError('BingoX: expected a plain record at ' + (path || 'form root'))
    if (stack.has(value)) throw new TypeError('BingoX: cyclic form value at ' + path)
    stack.add(value)
    if (path) fields[path] = array ? NaN : undefined
    const keys = Object.keys(value)
    if (array && (keys.length !== value.length || keys.some((key, index) => key !== String(index))))
      throw new TypeError('BingoX: expected a dense array at ' + path)
    if (
      Object.getOwnPropertySymbols(value).some((key) =>
        Object.prototype.propertyIsEnumerable.call(value, key),
      )
    )
      throw new TypeError('BingoX: symbol keys are not supported in forms')
    for (const key of keys) {
      if (!key || key.includes('.') || ['__proto__', 'prototype', 'constructor'].includes(key))
        throw new TypeError('BingoX: invalid form path segment ' + key)
      visit((value as Record<string, unknown>)[key], path ? path + '.' + key : key)
    }
    stack.delete(value)
  }
  visit(root, '')
  return fields
}

// Read only paths produced by project(), never paths supplied to setError.
// Containers precede their children in the flat snapshot.
function unpack<T>(fields: Flat, freeze: boolean): T {
  const root = {}
  const parents = new Map<string, object>([['', root]])
  for (const [path, value] of Object.entries(fields)) {
    const dot = path.lastIndexOf('.')
    const owner = parents.get(dot < 0 ? '' : path.slice(0, dot))!
    const child = value === undefined ? {} : Number.isNaN(value) ? [] : value
    if (child && typeof child === 'object') parents.set(path, child)
    Object.defineProperty(owner, path.slice(dot + 1), {
      value: child,
      enumerable: true,
      configurable: true,
      writable: true,
    })
  }
  if (freeze) for (const parent of parents.values()) Object.freeze(parent)
  return root as T
}

/** Track a JSON record through the same native controls and save tickets as createForm. */
export function createNestedForm<T extends object>(
  read: () => T,
  restore: (values: T) => void,
  options: NestedFormOptions<NoInfer<T>> = {},
): NestedFormState<T> {
  const fields = () => project(read())
  const messages = new Map<string, Flat[string]>()
  const form = createForm(
    fields,
    (values) => {
      messages.clear()
      const record = unpack<T>(values, false)
      const observe = resetReads.get(state)
      if (observe) observe(record, () => restore(record))
      else restore(record)
    },
    options.initial === undefined ? undefined : project(options.initial),
  )
  const tickets = new WeakMap<object, Readonly<Flat>>()

  // A deleted field, or a different value shifted into its index, must not
  // keep the form blocked by a server message for the previous value.
  function prune() {
    if (!messages.size) return
    const current = fields()
    for (const [name, value] of messages) {
      if (Object.hasOwn(current, name) && Object.is(current[name], value)) continue
      messages.delete(name)
      form.setError(name, '')
    }
  }
  function errors() {
    const result: Errors = Object.create(null)
    if (options.validate) {
      const values = unpack<NestedSnapshot<T>>(fields(), true)
      for (const [name, message] of Object.entries(options.validate(values))) {
        if (message) result[name] = message
      }
    }
    return result
  }
  function submit(event: Event) {
    let allowed = false
    try {
      allowed = !Object.keys(errors()).length
    } finally {
      if (!allowed) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    }
  }
  const state: NestedFormState<T> = {
    ref(node) {
      // Drop removed rows before checking native messages. Run cross-field
      // rules after createForm has committed pending writes and effects.
      // Each attachment attempt needs its own listener. Retrying on the
      // same node must leave the first attachment intact.
      const before = () => prune()
      node.addEventListener('submit', before, true)
      try {
        form.ref(node)
      } catch (error) {
        node.removeEventListener('submit', before, true)
        throw error
      }
      if (options.validate) node.addEventListener('submit', submit, true)
      onCleanup(() => {
        node.removeEventListener('submit', before, true)
        node.removeEventListener('submit', submit, true)
        messages.clear()
      })
    },
    get dirty() {
      return form.dirty
    },
    get edited() {
      // Omit container markers when the changed leaves already identify the edit.
      const names = form.edited
      const parents = new Set<string>()
      for (const name of names) {
        for (let dot = name.indexOf('.'); dot !== -1; dot = name.indexOf('.', dot + 1))
          parents.add(name.slice(0, dot))
      }
      return names.filter((name) => !parents.has(name))
    },
    get pending() {
      return form.pending
    },
    get valid() {
      prune()
      return form.valid && !Object.keys(errors()).length
    },
    get errors() {
      prune()
      return Object.assign(errors(), form.errors)
    },
    validate() {
      prune()
      return form.validate() && !Object.keys(errors()).length
    },
    setError(name, message) {
      if (message) {
        const current = fields()
        if (!Object.hasOwn(current, name)) return
        messages.set(name, current[name])
      } else messages.delete(name)
      form.setError(name, message)
    },
    snapshot() {
      const ticket = form.snapshot()
      const result = unpack<NestedSnapshot<T>>(ticket, true)
      tickets.set(result, ticket)
      return result
    },
    markSaved(values) {
      const ticket = tickets.get(values)
      if (!ticket) throw new TypeError('BingoX: markSaved expects a snapshot from this form')
      form.markSaved(ticket)
      if (!formRebases.has(form)) formRebases.delete(state)
    },
    reset: form.reset,
  }
  // Discard must adjust the same implicit baseline that reset() reads.
  // Explicit initial records and accepted snapshots are authoritative.
  const rebase = formRebases.get(form)
  if (rebase) formRebases.set(state, rebase)
  // Draft receipts must observe the underlying ticket's lifetime on reset,
  // disposal and newer acknowledgements.
  formTickets.set(state, (snapshot) => {
    const ticket = tickets.get(snapshot)
    return !!ticket && formTickets.get(form)!(ticket)
  })
  const saves = new Set<() => void>()
  formSaves.set(state, saves)
  formSaves.set(form, saves)
  return state
}
