import { expect, it } from 'vitest'
import { effect, mount, nextTick, signal } from 'bingox'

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

it('isolates synchronous blur and input handlers from the render that triggered them', async () => {
  const host = document.createElement('div')
  const layout = signal(0)
  const quantity = signal(1)
  const reads: number[] = []
  const layouts: number[] = []
  const stop = mount(
    () => (
      <input onBlur={() => reads.push(quantity.value)} onInput={() => reads.push(quantity.value)} />
    ),
    host,
  )
  const field = host.querySelector('input')!
  const cancel = effect(() => {
    layouts.push(layout.value)
    // Moving a focused field between table and card layouts can synchronously
    // fire a native event while the parent render is still tracking reads.
    field.dispatchEvent(new Event('blur'))
    field.dispatchEvent(new Event('input'))
  })
  try {
    quantity.value = 2
    await nextTick()
    expect(layouts).toEqual([0])
    layout.value++
    await nextTick()
    expect(layouts).toEqual([0, 1])
    expect(reads).toEqual([1, 1, 2, 2])
  } finally {
    cancel()
    stop()
  }
})
