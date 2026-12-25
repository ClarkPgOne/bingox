import { afterEach, expect, it, vi } from 'vitest'
import { signal } from 'bingox'
import { smartInput } from 'bingox/forms'
import { hydrate, element } from 'bingox/hydrate'
import { activateWhenVisible, type Island } from 'bingox/island'

afterEach(() => {
  vi.unstubAllGlobals()
})

function visibility() {
  const observe = vi.fn()
  const disconnect = vi.fn()
  let notify!: (entries: Partial<IntersectionObserverEntry>[]) => void
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe = observe
      disconnect = disconnect
      constructor(callback: typeof notify) {
        notify = callback
      }
    },
  )
  return {
    observe,
    disconnect,
    emit(target: Element, isIntersecting = true) {
      notify([{ target, isIntersecting }])
    },
  }
}

function fixture() {
  const host = document.createElement('section')
  host.innerHTML = '<p>Static content</p>'
  const stop = vi.fn()
  const mount = vi.fn((el: Element) => {
    el.textContent = 'Interactive'
    return stop
  })
  const load = vi.fn(async () => ({ default: mount }))
  return { host, mount, stop, load }
}

it('preserves the original nodes until a visible island mounts, then tears down exactly once', async () => {
  const view = visibility()
  const { host, load, mount, stop } = fixture()
  const original = host.firstChild
  const island = activateWhenVisible(host, load)
  expect(view.observe).toHaveBeenCalledWith(host)
  view.emit(host, false)
  view.emit(document.body)
  expect(load).not.toHaveBeenCalled()
  view.emit(host)
  view.emit(host)
  expect(view.disconnect).toHaveBeenCalledOnce()
  expect(host.firstChild).toBe(original)
  await expect(island.ready).resolves.toBe('active')
  await island.activate()
  expect(host.textContent).toBe('Interactive')
  expect(load).toHaveBeenCalledOnce()
  expect(mount).toHaveBeenCalledExactlyOnceWith(host)
  island.dispose()
  island.dispose()
  await island.activate()
  expect(stop).toHaveBeenCalledOnce()
  expect(load).toHaveBeenCalledOnce()
  expect(await island.ready).toBe('active')
})

it('joins manual requests and ignores a queued observer notification', async () => {
  const view = visibility()
  const { host, load, mount } = fixture()
  const island = activateWhenVisible(host, load)
  const started = island.activate()
  expect(island.activate()).toBe(started)
  view.emit(host)
  await started
  expect(load).toHaveBeenCalledOnce()
  expect(mount).toHaveBeenCalledOnce()
  island.dispose()
})

it('activates eagerly without IntersectionObserver', async () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  const { host, load, stop } = fixture()
  const island = activateWhenVisible(host, load)
  expect(await island.ready).toBe('active')
  expect(host.textContent).toBe('Interactive')
  island.dispose()
  expect(stop).toHaveBeenCalledOnce()
})

it('cancels before visibility even if a stale callback or manual request arrives', async () => {
  const view = visibility()
  const { host, load } = fixture()
  const island = activateWhenVisible(host, load)
  island.dispose()
  view.emit(host)
  await island.activate()
  expect(await island.ready).toBe('disposed')
  expect(view.disconnect).toHaveBeenCalledOnce()
  expect(load).not.toHaveBeenCalled()
  expect(host.textContent).toBe('Static content')
})

it('settles immediately on disposal and ignores a late module', async () => {
  visibility()
  const { host, mount } = fixture()
  let finish!: (module: { default: typeof mount }) => void
  const pending = new Promise<{ default: typeof mount }>((resolve) => {
    finish = resolve
  })
  const island = activateWhenVisible(host, () => pending)
  const started = island.activate()
  island.dispose()
  expect(await island.ready).toBe('disposed')
  await started
  finish({ default: mount })
  await pending
  expect(mount).not.toHaveBeenCalled()
  expect(host.textContent).toBe('Static content')
})

it('releases a mount that synchronously disposes itself', async () => {
  visibility()
  const { host, stop } = fixture()
  const island: Island = activateWhenVisible(host, async () => ({
    default: () => {
      island.dispose()
      return stop
    },
  }))
  await island.activate()
  expect(await island.ready).toBe('disposed')
  island.dispose()
  expect(stop).toHaveBeenCalledOnce()
})

it.each(['throw', 'reject', 'mount'])(
  'reports %s failures on ready and manual activation without retrying',
  async (kind) => {
    const view = visibility()
    const { host } = fixture()
    const reason = new Error('Island failed')
    const fail = (): never => {
      throw reason
    }
    const load = vi.fn(() => {
      if (kind === 'throw') fail()
      return kind === 'reject' ? Promise.reject(reason) : Promise.resolve({ default: fail })
    })
    const island = activateWhenVisible(host, load)
    view.emit(host)
    // There is no consumer when automatic activation fails.
    await new Promise((resolve) => setTimeout(resolve, 0))
    await expect(island.ready).rejects.toBe(reason)
    await expect(island.activate()).rejects.toBe(reason)
    expect(load).toHaveBeenCalledOnce()
    expect(host.textContent).toBe('Static content')
    expect(view.disconnect).toHaveBeenCalledOnce()
    island.dispose()
  },
)

function replayFixture() {
  const host = document.createElement('section')
  host.innerHTML = '<button type="button"><span>Add</span></button><input type="text">'
  const button = host.querySelector('button')!
  const label = host.querySelector('span')!
  const input = host.querySelector('input')!
  const events: string[] = []
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const stop = vi.fn()
  const load = vi.fn(async () => {
    await pending
    return {
      default: (root: Element) => {
        root.addEventListener('click', (event) =>
          events.push('click ' + (event as MouseEvent).detail),
        )
        root.addEventListener('input', () => events.push('input ' + input.value))
        root.addEventListener('change', () => events.push('change ' + input.value))
        return stop
      },
    }
  })
  const island = activateWhenVisible(host, load, { replay: true })
  return { host, button, label, input, load, events, island, finish, stop }
}

it('activates on interaction, buffers clicks and field events in order and preserves a live draft', async () => {
  const view = visibility()
  const { host, label, input, events, load, island, finish, stop } = replayFixture()
  label.dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true, cancelable: true }))
  input.value = 'Draft'
  input.setSelectionRange(2, 4)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
  label.click()
  view.emit(host)
  expect(load).toHaveBeenCalledOnce()
  expect(events).toEqual([])
  finish()
  expect(await island.ready).toBe('active')
  expect(events).toEqual(['click 2', 'input Draft', 'change Draft', 'click 0'])
  expect(input.value).toBe('Draft')
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 4])
  label.click()
  expect(events).toHaveLength(5)
  island.dispose()
  expect(stop).toHaveBeenCalledOnce()
})

it('removes capture listeners before mount, ignores repaired targets and never replays on disposal', async () => {
  visibility()
  const { button, events, island, finish, host } = replayFixture()
  button.click()
  button.replaceWith(button.cloneNode(true))
  finish()
  await island.ready
  expect(events).toEqual([])
  host.querySelector('button')!.click()
  expect(events).toHaveLength(1)
  island.dispose()
  const other = replayFixture()
  other.button.click()
  other.island.dispose()
  other.finish()
  await other.island.ready
  expect(other.events).toEqual([])
  const own = vi.fn()
  other.button.addEventListener('click', own)
  other.button.click()
  expect(own).toHaveBeenCalledOnce()
})

it('does not intercept links, submitting buttons, composing text or sensitive form controls', () => {
  visibility()
  const { host, input, load, island } = replayFixture()
  host.insertAdjacentHTML('beforeend', '<form><button>Submit</button></form><a href="#next">Go</a>')
  for (const el of host.querySelectorAll('form button, a')) {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    el.addEventListener('click', (e) => e.preventDefault(), { once: true })
    el.dispatchEvent(event)
  }
  input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }))
  for (const type of ['password', 'file']) {
    input.type = type
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }
  expect(load).not.toHaveBeenCalled()
  island.dispose()
})

it('keeps an outer island dormant while its nested island activates and handles clicks', async () => {
  visibility()
  const outer = replayFixture()
  const inner = replayFixture()
  outer.host.appendChild(inner.host)
  inner.label.click()
  inner.finish()
  await inner.island.ready
  inner.label.click()
  expect(inner.events).toHaveLength(2)
  expect(outer.load).not.toHaveBeenCalled()
  inner.island.dispose()
  outer.island.dispose()
})

it.each(['failure', 'dispose'])(
  'keeps nested replay ownership after a duplicate registration ends by %s',
  async (reason) => {
    visibility()
    const outer = replayFixture()
    const inner = replayFixture()
    outer.host.appendChild(inner.host)
    const duplicate = activateWhenVisible(
      inner.host,
      async () => {
        throw Error('failed import')
      },
      { replay: true },
    )
    if (reason === 'failure') await expect(duplicate.activate()).rejects.toThrow('failed import')
    duplicate.dispose()
    duplicate.dispose()
    inner.label.click()
    expect(outer.load).not.toHaveBeenCalled()
    expect(inner.load).toHaveBeenCalledOnce()
    inner.finish()
    await inner.island.ready
    expect(inner.events).toHaveLength(1)
    inner.island.dispose()
    inner.label.click()
    expect(outer.load).toHaveBeenCalledOnce()
    outer.island.dispose()
    outer.finish()
  },
)

it('stops replay immediately if the first handler disposes its own island', async () => {
  visibility()
  const { button, events, island, finish, stop } = replayFixture()
  button.addEventListener('click', () => island.dispose())
  button.click()
  button.click()
  finish()
  expect(await island.ready).toBe('disposed')
  expect(events).toHaveLength(1)
  expect(stop).toHaveBeenCalledOnce()
})

it('clears capture on rejection and bounds an outstanding replay queue', async () => {
  visibility()
  const { button, island, finish, events } = replayFixture()
  for (let i = 0; i < 70; i++)
    button.dispatchEvent(new MouseEvent('click', { detail: i, bubbles: true }))
  finish()
  await island.ready
  expect(events).toEqual(Array.from({ length: 64 }, (_, i) => 'click ' + (i + 6)))
  island.dispose()
  const { host } = fixture()
  const reason = new Error('load failed')
  const bad = activateWhenVisible(
    host,
    async () => {
      throw reason
    },
    { replay: true },
  )
  const fallback = vi.fn()
  host.addEventListener('click', fallback)
  host.click()
  await expect(bad.ready).rejects.toBe(reason)
  expect(fallback).not.toHaveBeenCalled()
  host.click()
  expect(fallback).toHaveBeenCalledOnce()
})

it('releases inactive event listeners when visibility observation fails during setup', () => {
  const observer = visibility()
  const host = document.createElement('div')
  const button = host.appendChild(document.createElement('button'))
  const loader = vi.fn()
  observer.observe.mockImplementationOnce(() => {
    throw Error('observe failed')
  })
  expect(() => activateWhenVisible(host, loader, { replay: true })).toThrow('observe failed')
  const click = vi.fn()
  button.addEventListener('click', click)
  button.click()
  expect(click).toHaveBeenCalledOnce()
  expect(observer.disconnect).toHaveBeenCalledOnce()
  expect(loader).not.toHaveBeenCalled()
})

it.each(['observe', 'replay', 'move', 'refocus', 'edit'] as const)(
  'keeps unfinished input out of the hydrated model (%s)',
  async (mode) => {
    visibility()
    const host = document.createElement('div')
    host.innerHTML = '<form><input value="kept"></form>'
    document.body.append(host)
    const field = host.querySelector('input')!
    const model = signal('kept')
    const submit = vi.fn((event: Event) => event.preventDefault())
    const island = activateWhenVisible(
      host,
      async () => ({
        default: () =>
          hydrate(
            () =>
              element('form', { onSubmit: () => submit }, [
                element(
                  'input',
                  smartInput({ 'bind:value': model, debounce: () => 60000 }, 'value', null, false),
                  [],
                ),
              ]),
            host,
          ),
      }),
      { replay: mode !== 'observe' },
    )
    try {
      field.focus()
      const boot = island.activate()
      if (mode === 'replay') field.dispatchEvent(new Event('input', { bubbles: true }))
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      field.value = 'draft'
      field.dispatchEvent(new InputEvent('input', { isComposing: true, bubbles: true }))
      if (mode === 'refocus' || mode === 'edit') {
        field.blur()
        field.focus()
        if (mode === 'edit') {
          field.value = 'new edit'
          field.dispatchEvent(new Event('input', { bubbles: true }))
        }
        await boot
        expect(model.value).toBe(mode === 'edit' ? 'new edit' : 'kept')
        expect(field.value).toBe(model.value)
        field.form!.requestSubmit()
        expect(submit).toHaveBeenCalledOnce()
        return
      }
      await boot
      if (mode === 'move') {
        const container = document.createElement('div')
        container.attachShadow({ mode: 'open' }).append(host)
      }
      expect(host.querySelector('input')).toBe(field)
      expect(model.value).toBe('kept')
      expect(field.value).toBe('draft')
      field.form!.requestSubmit()
      expect(submit).not.toHaveBeenCalled()
      field.value = 'final'
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      field.form!.requestSubmit()
      expect(model.value).toBe('final')
      expect(submit).toHaveBeenCalledOnce()
    } finally {
      island.dispose()
      host.remove()
    }
  },
)

it.each(['end', 'input', 'before'] as const)(
  'preserves committed textarea input across activation (%s)',
  async (mode) => {
    visibility()
    const host = document.createElement('div')
    host.innerHTML = '<textarea>old</textarea>'
    const field = host.querySelector('textarea')!
    const text = signal('old')
    const island = activateWhenVisible(
      host,
      async () => ({
        default: () => hydrate(() => element('textarea', { 'bind:committed': text }, []), host),
      }),
      { replay: true },
    )
    if (mode !== 'input')
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    field.value = 'draft'
    field.dispatchEvent(new InputEvent('input', { isComposing: true, bubbles: true }))
    if (mode === 'before') {
      field.value = 'done'
      field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    }
    await island.activate()
    expect(text.value).toBe(mode === 'before' ? 'done' : 'old')
    expect(field.value).toBe(mode === 'before' ? 'done' : 'draft')
    field.value = 'done'
    field.dispatchEvent(
      mode === 'end'
        ? new CompositionEvent('compositionend', { bubbles: true })
        : new InputEvent('input', { bubbles: true }),
    )
    expect(text.value).toBe('done')
    island.dispose()
  },
)

it.each(['before', 'after'])(
  'recovers a committed field when composition stops without an end event %s hydration',
  async (timing) => {
    visibility()
    const host = document.createElement('div')
    host.innerHTML = '<textarea>kept</textarea>'
    document.body.append(host)
    const field = host.querySelector('textarea')!
    const text = signal('kept')
    const island = activateWhenVisible(host, async () => ({
      default: () => hydrate(() => element('textarea', { 'bind:committed': text }, []), host),
    }))
    try {
      field.focus()
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      field.value = 'unfinished'
      field.dispatchEvent(new InputEvent('input', { isComposing: true, bubbles: true }))
      if (timing === 'before') field.blur()
      await island.activate()
      if (timing === 'after') field.blur()
      field.focus()
      expect(field.value).toBe('kept')
      field.value = 'new edit'
      field.dispatchEvent(new InputEvent('input'))
      expect(text.value).toBe('new edit')
    } finally {
      island.dispose()
      host.remove()
    }
  },
)

it('drops queued interactions moved under another island before activation', async () => {
  visibility()
  const outer = replayFixture()
  const inner = replayFixture()
  outer.host.appendChild(inner.host)
  outer.label.click()
  outer.input.dispatchEvent(new Event('input', { bubbles: true }))
  inner.host.append(outer.button, outer.input)
  outer.finish()
  expect(await outer.island.ready).toBe('active')
  expect(outer.events).toEqual([])
  expect(inner.load).not.toHaveBeenCalled()
  outer.label.click()
  inner.finish()
  expect(await inner.island.ready).toBe('active')
  expect(inner.events).toEqual(['click 0'])
  inner.island.dispose()
  outer.island.dispose()
})

it('does not replay a descendant click when the button becomes disabled by a fieldset', async () => {
  visibility()
  const { host, button, label, events, finish, island } = replayFixture()
  const fieldset = host.appendChild(document.createElement('fieldset'))
  fieldset.appendChild(button)
  label.click()
  fieldset.disabled = true
  finish()
  expect(await island.ready).toBe('active')
  expect(events).toEqual([])
  island.dispose()
})
