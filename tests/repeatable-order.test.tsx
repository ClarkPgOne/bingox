import { afterEach, expect, it, vi } from 'vitest'
import { mount, nextTick } from 'bingox'
import RepeatableOrder from '../examples/order-editor/RepeatableOrder'

const requests: Array<{ url: string; init: RequestInit; reply: (answer: Response) => void }> = []
let stop: (() => void) | undefined
function open() {
  vi.stubGlobal(
    'fetch',
    (url: string, init: RequestInit) =>
      new Promise<Response>((reply) => requests.push({ url, init, reply })),
  )
  stop = mount(RepeatableOrder, document.body)
}
afterEach(() => {
  stop?.()
  sessionStorage.clear()
  requests.length = 0
  vi.unstubAllGlobals()
})

async function click(text: string) {
  Array.from(document.querySelectorAll('button'))
    .find((b) => b.textContent === text && !b.disabled)!
    .click()
  await nextTick()
}
function input(id = '1') {
  return document.querySelector<HTMLInputElement>('[name="code-' + id + '"]')!
}
async function edit(code: string, id = '1') {
  const field = input(id)
  field.value = code
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}
async function settle(index: number, valid = true, status = 200) {
  requests[index].reply(new Response(JSON.stringify({ valid }), { status }))
  await new Promise((done) => setTimeout(done, 0))
  await nextTick()
}
it('joins a pending check once and acknowledges only submitted rows', async () => {
  open()
  expect(requests.length).toBe(0)
  await edit('ABC')
  expect(requests[0].url).toBe('/api/products?account=A&code=ABC')
  const form = input().form!
  form.requestSubmit()
  form.requestSubmit()
  expect(requests).toHaveLength(1)
  await settle(0)
  expect(requests).toHaveLength(2)
  expect(JSON.parse(String(requests[1].init.body)).lines[0].code).toBe('ABC')
  await edit('NEW')
  await settle(1)
  expect(document.querySelector('output')!.textContent).toBe('Edited')
  await click('Discard')
  expect(input().value).toBe('ABC')
  expect(requests[2].init.signal!.aborted).toBe(true)
})
it('cancels stale lookups and drops errors with their keyed row', async () => {
  open()
  await edit('A', '2')
  await edit('B', '2')
  expect(requests[0].init.signal!.aborted).toBe(true)
  await settle(1, false)
  await settle(0)
  await click('Move up')
  expect(document.querySelector('[data-row]')!.textContent).toContain('Unknown product')
  await click('Remove')
  await click('Save')
  await nextTick()
  expect(requests.at(-1)!.url).toBe('/api/orders')
})
it('isolates checks by account and cancels them on native reset or composition', async () => {
  open()
  await edit('FIRST')
  await click('Account B')
  expect(requests[0].init.signal!.aborted).toBe(true)
  expect(input().value).toBe('PRINT')
  await click('Account A')
  expect(input().value).toBe('FIRST')
  expect(requests).toHaveLength(2)
  input().dispatchEvent(new CompositionEvent('compositionstart'))
  expect(requests[1].init.signal!.aborted).toBe(true)
  await edit('UNCOMMITTED')
  input().form!.requestSubmit()
  expect(requests).toHaveLength(2)
  input().dispatchEvent(new CompositionEvent('compositionend'))
  await nextTick()
  expect(requests).toHaveLength(3)
  input().form!.reset()
  expect(requests[2].init.signal!.aborted).toBe(true)
  await nextTick()
  expect(input().value).toBe('PRINT')
  expect(sessionStorage.length).toBe(0)
})

it('blocks a superseded save and retries a failed check', async () => {
  open()
  await click('Add item')
  await edit('AAA', '3')
  await click('Save')
  await edit('BBB', '3')
  await settle(0)
  await settle(1, false, 503)
  expect(document.body.textContent).toContain('Check failed')
  await click('Retry')
  await settle(2)
  expect(requests.map((r) => r.url)).toEqual(
    ['AAA', 'BBB', 'BBB'].map((code) => '/api/products?account=A&code=' + code),
  )
  await click('Save')
  await nextTick()
  expect(requests[3].url).toBe('/api/orders')
})

it('protects the posted order and restores its accepted values separately from later drafts', async () => {
  open()
  await edit('KEPT')
  await click('Save')
  await settle(0)
  expect(requests[1].url).toBe('/api/orders')
  await edit('LATER')
  for (const button of document.querySelectorAll('button')) {
    if (['Reset', 'Discard', 'Account B'].includes(button.textContent!)) {
      expect(button.disabled).toBe(true)
      button.click()
    }
  }
  input().form!.reset()
  expect(input().value).toBe('LATER')
  expect(requests[1].init.signal!.aborted).toBe(false)
  await settle(1)
  stop!()
  open()
  expect(input().value).toBe('LATER')
  await click('Discard')
  expect(input().value).toBe('KEPT')
  await click('Account B')
  expect(input().value).toBe('PRINT')
  await click('Account A')
  expect(input().value).toBe('KEPT')
})

it.each(['A\nB', 'A\rB'])('ignores line breaks in stored product codes %j', async (code) => {
  open()
  await edit('valid')
  stop!()
  const key = sessionStorage.key(0)!
  const lines = [{ id: '1', code }]
  sessionStorage.setItem(key, JSON.stringify({ data: JSON.stringify(lines), expires: 0 }))
  sessionStorage.setItem(
    'bingox-example:repeatable:v1:accepted:A',
    JSON.stringify({ account: 'A', lines }),
  )
  open()
  expect(input().value).toBe('PRINT')
  await click('Discard')
  expect(input().value).toBe('PRINT')
  expect(requests).toHaveLength(1)
})

it('keeps the accepted order in memory when the session cache rejects a newer save', async () => {
  const key = 'bingox-example:repeatable:v1:accepted:A'
  sessionStorage.setItem(
    key,
    JSON.stringify({ account: 'A', lines: [{ id: '1', code: 'OLD', price: 42 }] }),
  )
  open()
  expect(input().value).toBe('OLD')
  await edit('KEPT')
  const draftKey = Object.keys(sessionStorage).find((k) => k !== key)!
  expect(JSON.parse(JSON.parse(sessionStorage.getItem(draftKey)!).data)).toEqual([
    { id: '1', code: 'KEPT' },
  ])
  await click('Save')
  await settle(0)
  const original = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    name: string,
    value: string,
  ) {
    if (name === key) throw new Error('quota')
    return original.call(this, name, value)
  })
  await settle(1)
  expect(sessionStorage.getItem(key)).toBeNull()
  await click('Account B')
  await click('Account A')
  expect(input().value).toBe('KEPT')
})

function rowButton(id: string, label: string) {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>('[data-row="' + id + '"] button'),
  ).find((button) => button.textContent === label)!
}

it.each(['before', 'after'])(
  'rechecks the old code when restored %s the save completes',
  async (when) => {
    open()
    await edit('NEW')
    await click('Save')
    await settle(0)
    expect(requests[1].url).toBe('/api/orders')
    if (when === 'before') {
      await edit('PRINT')
      expect(requests).toHaveLength(2)
    }
    await settle(1)
    if (when === 'after') await edit('PRINT')
    expect(document.querySelector('output')!.textContent).toBe('Edited')
    await click('Save')
    await nextTick()
    expect(requests[2].url).toBe('/api/products?account=A&code=PRINT')
    await settle(2, false)
    expect(requests).toHaveLength(3)
    expect(document.body.textContent).toContain('Unknown product')
  },
)

it.each(['PRINT', 'NEW'])(
  'submits the final input %s delivered in the same task as compositionend',
  async (code) => {
    open()
    const node = input()
    node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    node.value = 'INTERMEDIATE'
    node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await edit(code)
    expect(node.value).toBe(code)
    expect(requests[0].init.signal!.aborted).toBe(true)
    await settle(0, false)
    await click('Save')
    if (code === 'NEW') await settle(1)
    await nextTick()
    expect(requests).toHaveLength(code === 'NEW' ? 3 : 2)
    expect(JSON.parse(String(requests.at(-1)!.init.body)).lines[0]).toEqual({ id: '1', code })
  },
)

it('keeps focus and validation on the twice-moved row before reconciliation', async () => {
  open()
  await click('Add item')
  await edit('INVALID', '3')
  await settle(0, false)
  const field = input('3')
  field.focus()
  const up = rowButton('3', 'Move up')
  up.click()
  up.click()
  await nextTick()
  const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-row]'))
  expect(rows.map((row) => row.dataset.row)).toEqual(['3', '1', '2'])
  expect(rows[0].textContent).toContain('Unknown product')
  expect(document.activeElement).toBe(field)
})

it('preserves the last line and ignores input from a synchronously removed row', async () => {
  open()
  const removed = input()
  rowButton('1', 'Remove').click()
  rowButton('2', 'Remove').click()
  removed.value = 'LATE'
  removed.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  expect(requests).toHaveLength(0)
  expect(document.querySelectorAll('[data-row]')).toHaveLength(1)
  expect(input('2').value).toBe('FRAME')
  await click('Save')
  await nextTick()
  expect(JSON.parse(String(requests[0].init.body)).lines).toEqual([{ id: '2', code: 'FRAME' }])
})

it.each([
  [200, 'Unknown product'],
  [503, 'Check failed'],
] as const)(
  'keeps a %i lookup failure on unchanged input and blur until a real edit',
  async (status, message) => {
    open()
    await edit('BAD')
    await settle(0, false, status)
    const field = input()
    await edit('BAD')
    field.dispatchEvent(new Event('change', { bubbles: true }))
    field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await nextTick()
    expect(document.body.textContent).toContain(message)
    if (status === 503) expect(document.body.textContent).toContain('Retry')
    expect(field.validationMessage).toBe(message)
    expect(field.form!.checkValidity()).toBe(false)
    field.form!.requestSubmit()
    await nextTick()
    expect(requests).toHaveLength(1)
    await edit('GOOD')
    expect(field.validity.valid).toBe(true)
    await settle(1)
    await click('Save')
    await nextTick()
    expect(requests[2].url).toBe('/api/orders')
  },
)

it.each(['edit', 'add', 'move', 'remove'])(
  'allows a fresh submit after %s without restarting a pending check on another line',
  async (mutation) => {
    open()
    await edit('SLOW', '2')
    await click('Save')
    expect(document.querySelector('output')!.textContent).toBe('Checking')
    if (mutation === 'edit') await edit('REVISED')
    if (mutation === 'add') await click('Add item')
    if (mutation === 'move') await click('Move up')
    if (mutation === 'remove') await click('Remove')
    expect(document.querySelector('output')!.textContent).toBe('Edited')
    if (mutation === 'add') await edit('ADDED', '3')
    const order = [...document.querySelectorAll('input')].map((node) => node.value)
    const extra = mutation === 'edit' || mutation === 'add'
    await click('Save')
    expect(requests).toHaveLength(extra ? 2 : 1)
    expect(requests[0].init.signal!.aborted).toBe(false)
    if (extra) await settle(1)
    await settle(0)
    expect(requests.filter((request) => request.url === '/api/orders')).toHaveLength(1)
    const posted = JSON.parse(String(requests.at(-1)!.init.body))
    expect(posted.lines.map((row: { code: string }) => row.code)).toEqual(order)
  },
)

it.each(['before', 'after'])(
  'does not let a repeated lookup rejected %s the POST invalidate the accepted code',
  async (when) => {
    open()
    await edit('NEW')
    await click('Save')
    await settle(0)
    expect(requests[1].url).toBe('/api/orders')
    await edit('TEMP')
    await edit('NEW')
    expect(requests[3].url).toBe('/api/products?account=A&code=NEW')
    if (when === 'before') await settle(3, false)
    await settle(1)
    if (when === 'after') {
      expect(requests[3].init.signal!.aborted).toBe(true)
      await settle(3, false)
    }
    expect(document.body.textContent).not.toContain('Unknown product')
    expect(input().form!.checkValidity()).toBe(true)
    await click('Save')
    await nextTick()
    expect(requests[4].url).toBe('/api/orders')
  },
)

it('reserves restored draft IDs against late input after a same-task remove and add', async () => {
  open()
  await click('Add item')
  await edit('DRAFT', '3')
  stop!()
  open()
  const removed = input('3')
  expect(removed.value).toBe('DRAFT')
  rowButton('3', 'Remove').click()
  Array.from(document.querySelectorAll('button'))
    .find((node) => node.textContent === 'Add item')!
    .click()
  removed.value = 'LATE'
  removed.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  expect(requests.some((request) => request.url.includes('LATE'))).toBe(false)
  expect(removed.isConnected).toBe(false)
  expect(input('4').value).toBe('')
})
