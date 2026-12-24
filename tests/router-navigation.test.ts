import { afterEach, expect, it, vi } from 'vitest'
import { createRoot, flushSync } from 'bingox'
import { createRouter, route, type Router, type RouterOptions } from '@bingox/router'

const disposers: Array<() => void> = []

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  history.replaceState(null, '', '/')
})

function setup(options: RouterOptions, load?: () => Promise<void>) {
  return createRoot((dispose) => {
    disposers.push(dispose)
    return createRouter(
      { '/': () => 'Home', '/next': route(() => 'Next', load) },
      { mode: 'history', ...options },
    )
  })
}

async function revisit(router: Router, state: unknown) {
  history.replaceState(state, '', '/next')
  window.dispatchEvent(new PopStateEvent('popstate', { state }))
  await router.ready
  flushSync()
  await Promise.resolve()
}

it('leaves the accepted history entry untouched on rejected, failed or same-URL navigation', async () => {
  const state = { session: 'kept' }
  history.replaceState(state, '', '/')
  const router = setup(
    { restoreState: true, beforeEach: ({ path }) => path !== '/denied' },
    async () => {
      throw Error('loader')
    },
  )
  await router.ready
  const replace = vi.spyOn(history, 'replaceState')
  expect(router.navigate('/denied')).toBe(false)
  expect(router.navigate('/')).toBe(true)
  await expect(router.navigate('/next')).rejects.toThrow('loader')
  expect(replace).not.toHaveBeenCalled()
  expect(history.state).toEqual(state)
})

it('captures the last selection and scroll at commit after a slow loader', async () => {
  history.replaceState({ session: { draft: 3 } }, '', '/')
  const control = document.createElement('textarea')
  control.id = 'note'
  control.value = 'private text'
  document.body.append(control)
  const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  let resolve!: () => void
  const loading = new Promise<void>((done) => {
    resolve = done
  })
  const router = setup({ restoreState: true }, () => loading)
  await router.ready
  const navigation = router.navigate('/next')
  expect(history.state).toEqual({ session: { draft: 3 } })
  control.focus()
  control.setSelectionRange(1, 5, 'backward')
  vi.stubGlobal('scrollX', 13)
  vi.stubGlobal('scrollY', 94)
  resolve()
  await expect(navigation).resolves.toBe(true)
  control.blur()
  control.setSelectionRange(0, 0)
  const popped = new Promise<void>((resolve) =>
    window.addEventListener('popstate', () => resolve(), { once: true }),
  )
  history.back()
  await popped
  await router.ready
  flushSync()
  await Promise.resolve()
  expect(scrollTo).toHaveBeenCalledWith(13, 94)
  expect(document.activeElement).toBe(control)
  expect([control.selectionStart, control.selectionEnd, control.selectionDirection]).toEqual([
    1,
    5,
    'backward',
  ])
  expect(history.state.session).toEqual({ draft: 3 })
  expect(JSON.stringify(history.state)).not.toContain(control.value)
})

it('leaves non-record and unrelated host state intact', async () => {
  const router = setup({ restoreState: true })
  await router.ready
  for (const state of [false, 'history', [1, 2], new Date(0), { __bxNav: 'owned' }]) {
    history.replaceState(state, '', '/')
    const replace = vi.spyOn(history, 'replaceState')
    router.navigate('/next')
    expect(replace).not.toHaveBeenCalled()
    replace.mockRestore()
    router.navigate('/', true)
  }
})

it('skips sensitive controls and ambiguous names at capture', async () => {
  const router = setup({ restoreState: { focus: true } })
  await router.ready
  for (const type of ['password', 'file', 'text']) {
    history.replaceState({ host: 1 }, '', '/')
    const field = document.createElement('input')
    field.type = type
    field.name = 'token'
    document.body.replaceChildren(field)
    if (type === 'text') document.body.append(field.cloneNode())
    field.focus()
    const replace = vi.spyOn(history, 'replaceState')
    router.navigate('/next')
    expect(JSON.stringify(replace.mock.calls)).not.toContain('token')
    replace.mockRestore()
    router.navigate('/', true)
  }
})

it('can restore an older name-only snapshot without accepting malformed coordinates', async () => {
  const control = document.createElement('input')
  control.name = 'query'
  control.value = 'saved'
  document.body.append(control)
  const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
  const router = setup({ restoreState: true })
  await revisit(router, {
    __bxNav: {
      scroll: { x: 1, y: Number.NaN },
      focus: { name: 'query', start: 1, end: 3 },
    },
  })
  expect(scrollTo).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(control)
  expect([control.selectionStart, control.selectionEnd]).toEqual([1, 3])
})

it.each([
  { kind: 'missing ID', focus: { id: 'gone', name: 'editor' } },
  { kind: 'ambiguous name', focus: { name: 'editor' } },
  { kind: 'changed type', focus: { id: 'a', type: 'search' } },
  { kind: 'changed name', focus: { id: 'a', name: 'previous' } },
  { kind: 'invalid ID', focus: { id: ['a'] } },
  { kind: 'password', focus: { id: 'secret' } },
])('does not transfer focus to the wrong field for a $kind snapshot', async ({ focus }) => {
  document.body.innerHTML =
    '<input id="a" name="editor"><input name="editor"><input id="secret" type="password">'
  const router = setup({ restoreState: { focus: true } })
  await revisit(router, { __bxNav: { focus } })
  expect(document.activeElement).toBe(document.body)
  expect(router.url).toBe('/next')
})

it.each(['hash', 'history'] as const)(
  'restores only the latest same-URL entry in %s mode',
  async (mode) => {
    const router = setup({ mode, restoreState: { scroll: true } })
    await router.ready
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    for (const y of [104, 205]) {
      history.replaceState({ __bxNav: { scroll: { x: 0, y } } }, '', location.href)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }
    await router.ready
    expect(scroll).toHaveBeenCalledTimes(1)
    expect(scroll).toHaveBeenCalledWith(0, 205)
  },
)
