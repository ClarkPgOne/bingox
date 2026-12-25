import { claimPreedits, preeditEvents, trackPreedit, type Preedits } from './preedit.js'

type Unmount = () => void
type Loader = () => Promise<{ default: (host: Element) => Unmount }>

export interface Island {
  /** Start immediately, or join the existing activation. */
  activate(): Promise<void>
  /** Cancel a pending mount or unmount the active island. Safe to call repeatedly. */
  dispose(): void
  /** Resolves at the first mount or cancellation. Loading and mounting failures reject it. */
  readonly ready: Promise<'active' | 'disposed'>
}

export interface IslandOptions {
  /** Activate on interaction and replay eligible clicks, input and change after hydration. */
  replay?: boolean
}

// An outer inactive island must leave its nested islands in charge of their own events.
const islands = new WeakMap<Element, number>()
const synthetic = new WeakSet<Event>()
const interactions = [...preeditEvents, 'click', 'change']

function action(target: Element) {
  // Replaying a native activation could follow a link, submit twice or toggle a control.
  if (
    target.closest(
      'a, area, label, input, select, textarea, summary, audio[controls], video[controls], [contenteditable]',
    )
  )
    return false
  const button = target.closest('button')
  return (
    !button ||
    (!button.matches(':disabled') &&
      (!button.form || button.type === 'button') &&
      !button.hasAttribute('popovertarget') &&
      !button.hasAttribute('commandfor'))
  )
}

// Never retain an original Event or a serialized field value. Hydration recovers the
// live draft and selection. Discard targets that were replaced during local repair.
function record(host: Element, activate: () => void, replay: boolean) {
  const fields: Preedits = new WeakMap()
  const events = replay ? interactions : preeditEvents
  const queue: (() => void)[] = []
  function capture(event: Event) {
    const target = event.target
    if (!(target instanceof Element) || event.defaultPrevented || synthetic.has(event)) return
    for (const node of event.composedPath()) {
      if (node === host) break
      if (node instanceof Element && islands.has(node)) return
    }
    const { type, bubbles, cancelable, composed } = event
    trackPreedit(fields, target, event)
    if (
      !replay ||
      fields.has(target) ||
      (type !== 'input' && type !== 'click' && type !== 'change')
    )
      return
    const init = { bubbles, cancelable, composed }
    let dispatch: () => void
    if (type === 'click') {
      if (!action(target)) return
      const { button, detail, ctrlKey, altKey, shiftKey, metaKey, clientX, clientY } =
        event as MouseEvent
      const click = {
        ...init,
        button,
        detail,
        ctrlKey,
        altKey,
        shiftKey,
        metaKey,
        clientX,
        clientY,
      }
      dispatch = () => {
        if (!action(target)) return
        const copy = new MouseEvent(type, click)
        synthetic.add(copy)
        target.dispatchEvent(copy)
      }
      event.preventDefault()
    } else {
      if (
        !target.matches('input, textarea, select') ||
        target.matches('input[type=password], input[type=file]')
      )
        return
      dispatch = () => {
        if (target.matches('input[type=password], input[type=file]')) return
        const copy = new Event(type, init)
        synthetic.add(copy)
        target.dispatchEvent(copy)
      }
    }
    event.stopImmediatePropagation()
    if (queue.length === 64) queue.shift()
    queue.push(() => {
      // A surviving target may have moved under a different island during the import.
      for (let node: Element | null = target; node !== host; node = node.parentElement) {
        if (!node || islands.has(node)) return
      }
      if (!target.matches(':disabled') && !fields.has(target)) dispatch()
    })
    activate()
  }
  for (const type of events) host.addEventListener(type, capture, true)
  return () => {
    for (const type of events) host.removeEventListener(type, capture, true)
    return { queue, fields }
  }
}

/** Leave the existing HTML alone until the island's own mount function takes over. */
export function activateWhenVisible(host: Element, load: Loader, options?: IslandOptions): Island {
  let target: Element | undefined = host
  let loader: Loader | undefined = load
  let observer: IntersectionObserver | undefined
  let unmount: Unmount | undefined
  let takeEvents: ReturnType<typeof record> | undefined
  let resolve!: (state: 'active' | 'disposed') => void
  let reject!: (error: unknown) => void
  const ready = new Promise<'active' | 'disposed'>((yes, no) => {
    resolve = yes
    reject = no
  })
  const activation = ready.then(() => {})
  // Visibility can trigger without a caller. Keep both original promises rejectable.
  activation.catch(() => {})

  function disconnect() {
    loader = undefined
    observer?.disconnect()
    observer = undefined
  }

  function releaseHost() {
    if (!target) return
    const count = islands.get(target)!
    if (count === 1) islands.delete(target)
    else islands.set(target, count - 1)
    target = undefined
  }

  async function start(fetchModule: Loader) {
    try {
      const { default: mount } = await fetchModule()
      if (!target) return
      const { queue, fields } = takeEvents!()
      takeEvents = undefined
      const host = target
      const stop = claimPreedits(fields, () => mount(host))
      if (typeof stop !== 'function')
        throw new TypeError('BingoX: island mount must return a disposer')
      // A mount callback can dispose its own island before returning.
      if (!target) stop()
      else {
        unmount = stop
        for (const replay of queue) {
          if (!unmount) return
          replay()
        }
        resolve('active')
      }
    } catch (error) {
      takeEvents?.()
      takeEvents = undefined
      releaseHost()
      const stop = unmount
      unmount = undefined
      try {
        stop?.()
      } catch (cleanup) {
        reject(new AggregateError([error, cleanup], 'BingoX: island activation and cleanup failed'))
        return
      }
      reject(error)
    }
  }

  function activate() {
    if (loader) {
      const fetchModule = loader
      disconnect()
      void start(fetchModule)
    }
    return activation
  }

  function dispose() {
    disconnect()
    takeEvents?.()
    takeEvents = undefined
    releaseHost()
    resolve('disposed')
    const stop = unmount
    unmount = undefined
    stop?.()
  }

  islands.set(host, (islands.get(host) ?? 0) + 1)
  try {
    takeEvents = record(host, activate, !!options?.replay)
    if (typeof IntersectionObserver === 'function') {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.target === target && entry.isIntersecting))
          void activate()
      })
      observer.observe(host)
    } else void activate()
  } catch (error) {
    dispose()
    throw error
  }
  return { activate, dispose, ready }
}
