import { effect, onCleanup, type Child } from 'bingox'
import { createElementRef, onMounted } from 'bingox/components'

// A source-level example for non-modal panels that must live in a different host.
// Compile it with the caller for SSR and hydration. Native dialogs do not need this.
interface PortalProps {
  target: HTMLElement | null
  returnFocus?: HTMLElement | null
  children?: Child
}

export function Portal(props: PortalProps) {
  const slot = createElementRef<HTMLDivElement>()
  const content = createElementRef<HTMLDivElement>()

  onMounted(() => {
    const home = slot.current!
    const panel = content.current!
    const doc = home.ownerDocument
    onCleanup(() => {
      const inside = panel.contains(doc.activeElement)
      panel.remove()
      if (inside) {
        const previous = props.returnFocus
        if (previous?.isConnected && doc.activeElement === doc.body)
          previous.focus({ preventScroll: true })
      }
    })
    effect(() => {
      const target = props.target
      const host =
        target?.isConnected && target.ownerDocument === doc && !panel.contains(target)
          ? target
          : home
      if (panel.parentNode === host) return
      const active = doc.activeElement
      const restore = active instanceof HTMLElement && panel.contains(active)
      host.append(panel)
      if (restore && doc.activeElement === doc.body) active.focus({ preventScroll: true })
    })
  })

  // Keep the insertion point in the original tree. Only the inner node travels.
  return (
    <div ref={slot} style="display:contents">
      <div ref={content} style="display:contents">
        {props.children}
      </div>
    </div>
  )
}
