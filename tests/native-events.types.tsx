// Compile this fixture with the workspace and with the packed runtime.
import type { DOMAttributes } from 'bingox'

type OriginalHandlers = {
  onClick: MouseEvent
  onDoubleClick: MouseEvent
  onSubmit: SubmitEvent
  onInput: Event
  onChange: Event
  onKeyDown: KeyboardEvent
  onKeyUp: KeyboardEvent
  onFocus: FocusEvent
  onBlur: FocusEvent
  onPointerDown: PointerEvent
  onPointerUp: PointerEvent
}
type Published = {
  [K in keyof OriginalHandlers]?: (
    event: OriginalHandlers[K] & { currentTarget: HTMLButtonElement },
  ) => void
}
type Current = Pick<DOMAttributes<HTMLButtonElement>, keyof OriginalHandlers>
declare const published: Published
declare const current: Current
// Both directions matter when applications keep, forward and invoke handlers.
published satisfies Current
current satisfies Published

const fields = (
  <form
    onSubmit={(e) => e.currentTarget.requestSubmit(e.submitter ?? undefined)}
    onFormData={(e) => e.formData.has(e.currentTarget.name)}
  >
    <input
      onBeforeInput={(e) => e.currentTarget.setRangeText(e.data ?? e.inputType)}
      onCompositionStart={(e) => e.data}
      onCompositionUpdate={(e) => e.data}
      onCompositionEnd={(e) => {
        e.currentTarget.value = e.data
        // @ts-expect-error CompositionEvent is distinct from InputEvent.
        e.inputType
      }}
      onKeyDown={(e) => e.isComposing && e.key === 'Enter'}
      onKeyUp={(e) => e.code}
      onSelectStart={(e) => e.currentTarget.selectionStart}
      onSelectionChange={(e) => e.currentTarget.selectionEnd}
      onFocusIn={(e) => e.relatedTarget}
    />
    <button
      onClick={(e) => {
        e.currentTarget.disabled = e.button === 1
        // @ts-expect-error 1.8 callers may supply ordinary mouse events.
        e.pointerId
      }}
      onDoubleClick={(e) => e.currentTarget.name}
      onDblClick={(e) => e.button}
      onPointerRawUpdate={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
    />
  </form>
)
const graphic = (
  <svg onAnimationEnd={(e) => e.currentTarget.getElementById(e.animationName)}>
    <circle
      onLostPointerCapture={(e) => e.currentTarget.releasePointerCapture(e.pointerId)}
      onPointerMove={(e) => {
        e.currentTarget.cx.baseVal.value = e.clientX
        // @ts-expect-error This target is a circle, not the SVG root.
        e.currentTarget.createSVGPoint()
      }}
      onTransitionEnd={(e) => e.currentTarget.hasAttribute(e.propertyName)}
    />
  </svg>
)
void [fields, graphic]
