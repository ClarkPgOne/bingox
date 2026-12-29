import type { DOMAttributes } from 'bingox'
import { TransitionGroup } from 'bingox/components'

const attributes: DOMAttributes<HTMLDivElement> = {
  onPointerMove(event) {
    event.currentTarget.dataset.x = String(event.clientX)
  },
  onPointerEnter: (event) => event.pointerType,
  onPointerLeave: (event) => event.pointerId,
  onPointerCancel: (event) => event.pressure,
  onGotPointerCapture: (event) => event.pointerId,
  onAnimationStart: (event) => event.animationName,
  onAnimationIteration: (event) => event.elapsedTime,
  onAnimationEnd: (event) => event.animationName,
  onAnimationCancel: (event) => event.pseudoElement,
  onTransitionRun: (event) => event.propertyName,
  onTransitionStart: (event) => event.elapsedTime,
  onTransitionCancel: (event) => event.propertyName,
  onTransitionEnd(event) {
    event.currentTarget.align = event.propertyName
    // @ts-expect-error Pointer properties must not appear on a TransitionEvent.
    event.pointerId
  },
}
const svg = (
  <svg
    onPointerMove={(event) => event.currentTarget.createSVGPoint()}
    onAnimationEnd={(event) => event.animationName}
    onTransitionEnd={(event) => event.propertyName}
  />
)
const rows = (
  <TransitionGroup each={[{ id: 1 }]} by={(row) => row.id}>
    {(item, index) => <div>{item().id + index()}</div>}
  </TransitionGroup>
)
void [attributes, svg, rows]
