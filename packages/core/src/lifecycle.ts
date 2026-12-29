import { onCleanup, untrack } from './index.js'
import { deferMount, hasOwner, Reaction } from './mount-context.js'

// An async server render can hold a root open across several client flushes,
// including when rendering a snapshot in a browser.
let rendering = false
export function serverSnapshot<T>(read: () => T) {
  const previous = rendering
  rendering = true
  try {
    return read()
  } finally {
    rendering = previous
  }
}

type MountCallback = () => void | (() => void)

// Use the ordinary queue, owner and boundary. A discarded branch cancels
// its job before it can run. Reads in the callback never subscribe it.
class Mounted extends Reaction {
  constructor(private callback: MountCallback | undefined) {
    super()
    if (!this.parent) throw Error('BingoX: onMounted needs a component or root')
    this.invalidate()
  }
  override run() {
    // flushSync inside setup (even in a ref) can drain the queue before insertion.
    if (hasOwner()) deferMount(this)
    else super.run()
  }
  protected execute() {
    const callback = this.callback!
    this.callback = undefined
    const dispose = untrack(callback)
    if (typeof dispose === 'function') onCleanup(dispose)
  }
}

/** Run once after insertion or hydration. A returned cleanup belongs to the mounted scope. */
export function onMounted(callback: MountCallback) {
  if (!rendering && typeof document !== 'undefined') new Mounted(callback)
}
