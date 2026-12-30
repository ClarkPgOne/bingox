import { scopeContext, type Signal } from './index.js'

// Only the compiler and the optional draft-aware entries use this field.
// Keep the public provider contract compatible with 1.1.
type DraftFrame = NonNullable<ReturnType<typeof scopeContext>> & {
  remember?(name: string, cell: Signal<unknown>): void
}

export const draftContext = scopeContext as (frame?: DraftFrame | null) => DraftFrame | undefined

// An acknowledgement must be current in both the editor and its form.
// Keep the relationship private and avoid retaining released form owners.
export const formTickets = new WeakMap<object, (snapshot: object) => boolean>()

// Only a form initialized from its reader can accidentally adopt restored
// draft values as defaults. Reconcile its model around the field resets.
type ReadOriginal = <T>(read: () => T) => T
// A raw accessor has no draft reader. Only an unambiguous matching key
// with the exact old and restored values can identify its form property.
export type AdapterResets = Map<
  string,
  | {
      previous: unknown
      value: unknown
      project?: ReadOriginal
      direct: boolean
    }
  | undefined
>
export const formRebases = new WeakMap<
  object,
  () => (original: ReadOriginal | AdapterResets) => void
>()

// During discard the flat and nested controllers share a single reset function.
export const resetReads = new WeakMap<() => void, (values: object, restore: () => void) => void>()

// Reset, disposal and accepting a newer snapshot also release an outstanding
// save, even when the transport keeps its acknowledgement indefinitely.
export const formSaves = new WeakMap<object, Set<() => void>>()
export function revokeFormSave(form: object) {
  formSaves.get(form)?.forEach((revoke) => revoke())
}
