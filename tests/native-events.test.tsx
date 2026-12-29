import { expect, it } from 'vitest'
import { mount } from 'bingox'

it('maps multi-word HTML and SVG listeners to DOM events and removes them on disposal', () => {
  const host = document.createElement('section')
  const calls: [string, EventTarget | null][] = []
  const record = (event: Event) => calls.push([event.type, event.currentTarget])
  const stop = mount(
    () => (
      <form onFormData={record}>
        <input onBeforeInput={record} onCompositionEnd={record} onKeyDown={record} />
        <button onDoubleClick={record} />
        <svg>
          <circle onLostPointerCapture={record} onTransitionEnd={record} onAnimationEnd={record} />
        </svg>
      </form>
    ),
    host,
  )
  const events: [string, Element][] = [
    ['formdata', host.querySelector('form')!],
    ['beforeinput', host.querySelector('input')!],
    ['compositionend', host.querySelector('input')!],
    ['keydown', host.querySelector('input')!],
    ['dblclick', host.querySelector('button')!],
    ['lostpointercapture', host.querySelector('circle')!],
    ['transitionend', host.querySelector('circle')!],
    ['animationend', host.querySelector('circle')!],
  ]
  const dispatch = () => {
    for (const [name, target] of events) target.dispatchEvent(new Event(name, { bubbles: true }))
  }
  dispatch()
  expect(calls).toEqual(events)
  stop()
  dispatch()
  expect(calls).toEqual(events)
})
