import type { NavigationStateOptions } from './index.js'

type Snapshot = {
  scroll?: { x: number; y: number }
  focus?: {
    id?: string
    name?: string
    tag?: string
    type?: string
    start?: number
    end?: number
    direction?: 'forward' | 'backward' | 'none' | null
  }
}

function eligible(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement && !element.matches('input[type=password],input[type=file]')
}

function captureFocus(): Snapshot['focus'] {
  const node = document.activeElement
  if (!eligible(node)) return
  const id = node.id || undefined
  const name = node.getAttribute('name') || undefined
  if (!id && (!name || document.getElementsByName(name).length !== 1)) return
  const field = node as HTMLInputElement
  return {
    id,
    name,
    tag: node.tagName,
    type: field.type,
    start: field.selectionStart ?? undefined,
    end: field.selectionEnd ?? undefined,
    direction: field.selectionDirection,
  }
}

function restoreFocus(saved: NonNullable<Snapshot['focus']>) {
  const { id, name, tag, type, start, end, direction } = saved
  // A missing ID must never fall through to an unrelated same-name control.
  const byName = !id && typeof name === 'string' && name && document.getElementsByName(name)
  const node =
    typeof id === 'string' && id
      ? document.getElementById(id)
      : byName && byName.length === 1
        ? byName[0]
        : null
  if (!eligible(node)) return
  const field = node as HTMLInputElement
  // Older history entries omit element kind and selection direction.
  if (
    (tag && tag !== node.tagName) ||
    (type && type !== field.type) ||
    (name && name !== node.getAttribute('name'))
  )
    return
  node.focus({ preventScroll: true })
  if (
    node === document.activeElement &&
    typeof start === 'number' &&
    typeof end === 'number' &&
    Number.isSafeInteger(start) &&
    Number.isSafeInteger(end) &&
    start >= 0 &&
    end >= start
  )
    field.setSelectionRange?.(start, end, direction ?? undefined)
}

export function createNavigationState(setting?: boolean | NavigationStateOptions) {
  const scroll = setting === true || (setting && setting.scroll === true)
  const focus = setting === true || (setting && setting.focus === true)
  if (!scroll && !focus) return

  return {
    capture() {
      try {
        const state = history.state
        // A host may use a primitive, array or structured value as its state.
        // Wrapping or spreading it would change its shape on the next traversal.
        if (state !== null && Object.getPrototypeOf(state) !== Object.prototype) return
        if (
          state &&
          '__bxNav' in state &&
          !(
            state.__bxNav &&
            typeof state.__bxNav === 'object' &&
            ('focus' in state.__bxNav || 'scroll' in state.__bxNav)
          )
        )
          return
        const snapshot: Snapshot = {
          scroll: scroll ? { x: window.scrollX, y: window.scrollY } : undefined,
          focus: focus ? captureFocus() : undefined,
        }
        history.replaceState({ ...state, __bxNav: snapshot }, '', location.href)
      } catch {
        // Snapshot failures never block a navigation.
      }
    },
    restore(state: unknown) {
      try {
        const saved = (state as { __bxNav?: Snapshot } | null)?.__bxNav
        const point = saved?.scroll
        if (scroll && point && Number.isFinite(point.x) && Number.isFinite(point.y))
          window.scrollTo(point.x, point.y)
        if (focus && saved?.focus) restoreFocus(saved.focus)
      } catch {
        // An old entry or a host control may reject focus or selection changes.
      }
    },
  }
}
