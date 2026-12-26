// Preserve only the composition phase of a control until its host hydrates.
// The weak keys never hold on to removed controls or copy user input.
export type Preedits = WeakMap<Element, 'explicit' | 'implicit' | 'abandoned'>

export const preeditEvents = ['compositionstart', 'compositionend', 'input', 'focus']

// A composition can straddle an import, a stream boundary or a failed claim.
// An explicit session stays open until confirmation, even for a plain input event.
export function trackPreedit(fields: Preedits, target: Element, event: Event) {
  switch (event.type) {
    case 'compositionstart':
      fields.set(target, 'explicit')
      break
    case 'compositionend':
      fields.delete(target)
      break
    case 'focus':
      // An interrupted session can leave the unfinished text in the DOM.
      if (fields.has(target)) fields.set(target, 'abandoned')
      break
    case 'input':
      if (fields.get(target) === 'abandoned') fields.delete(target)
      if ((event as InputEvent).isComposing) {
        if (!fields.has(target)) fields.set(target, 'implicit')
      } else if (fields.get(target) === 'implicit') fields.delete(target)
      break
  }
}

// Observe composition only. The stream never intercepts or replays user events.
export function observePreedits(root: Element, reportCleanup: (error: unknown) => void) {
  const fields: Preedits = new WeakMap()
  let disposed = false
  function capture(event: Event) {
    if (!disposed && event.target instanceof Element && !event.defaultPrevented)
      trackPreedit(fields, event.target, event)
  }
  // Controls named addEventListener or removeEventListener shadow form methods.
  function dispose() {
    if (disposed) return
    disposed = true
    for (const type of preeditEvents) {
      try {
        Element.prototype.removeEventListener.call(root, type, capture, true)
      } catch (error) {
        reportCleanup(error)
      }
    }
  }
  try {
    for (const type of preeditEvents)
      Element.prototype.addEventListener.call(root, type, capture, true)
  } catch (error) {
    dispose()
    throw error
  }
  return { fields, dispose }
}

let active: Preedits | undefined

export function preedit(node: Element) {
  return active?.get(node)
}

export function claimPreedits<T>(fields: Preedits, mount: () => T): T {
  const previous = active
  active = fields
  try {
    return mount()
  } finally {
    active = previous
  }
}
