import { effect, onCleanup, signal } from './index.js'
import { onMounted } from './lifecycle.js'

export interface ElementRef<T extends Element> {
  (element: T): void
  readonly current: T | null
}

/** A callback ref for one live element. Ownership follows the rendering branch. */
export function createElementRef<T extends Element>(): ElementRef<T> {
  const current = signal<T | null>(null)
  let owner: object | undefined
  function assign(element: T) {
    const token = {}
    onCleanup(() => {
      if (owner === token) {
        current.value = null
        owner = undefined
      }
    })
    owner = token
    current.value = element
  }
  return Object.defineProperty(assign, 'current', { get: () => current.value }) as ElementRef<T>
}

type EventMap<T> = T extends Window
  ? WindowEventMap
  : T extends Document
    ? DocumentEventMap
    : T extends HTMLElement
      ? HTMLElementEventMap
      : T extends SVGElement
        ? SVGElementEventMap
        : ElementEventMap
type Target = Window | Document | Element

export interface DOMScope {
  readonly signal: AbortSignal
  listen<T extends Target, K extends keyof EventMap<T> & string>(
    target: T,
    name: K,
    handler: (event: EventMap<T>[K]) => void,
    options?: boolean | Omit<AddEventListenerOptions, 'signal'>,
  ): void
  resize(target: Element, callback: ResizeObserverCallback): void
  timeout(callback: () => void, delay: number): void
}

function domScope(): DOMScope {
  const controller = new AbortController()
  const abort = controller.signal
  onCleanup(() => controller.abort())
  return {
    signal: abort,
    listen(target, name, handler, options) {
      if (abort.aborted) return
      const listener = handler as EventListener
      const capture = typeof options === 'boolean' ? options : !!options?.capture
      target.addEventListener(name, listener, options)
      abort.addEventListener('abort', () => target.removeEventListener(name, listener, capture), {
        once: true,
      })
    },
    resize(target, callback) {
      if (abort.aborted) return
      const observer = new ResizeObserver((entries, source) => {
        if (!abort.aborted) callback(entries, source)
      })
      observer.observe(target)
      abort.addEventListener('abort', () => observer.disconnect(), { once: true })
    },
    timeout(callback, delay) {
      if (abort.aborted) return
      const id = setTimeout(() => {
        abort.removeEventListener('abort', cancel)
        if (!abort.aborted) callback()
      }, delay)
      function cancel() {
        clearTimeout(id)
      }
      abort.addEventListener('abort', cancel, { once: true })
    },
  }
}

/** Watch only the read function. Scope resources to each DOM update, including the first mount. */
export function onDOMUpdate<T>(
  read: () => T,
  apply: (value: T, scope: DOMScope) => void | (() => void),
) {
  onMounted(() => {
    effect(() => {
      const value = read()
      onMounted(() => apply(value, domScope()))
    })
  })
}
