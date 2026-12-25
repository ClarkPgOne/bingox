import { For, onCleanup, signal, type Signal } from 'bingox'
import { action } from 'bingox/async'
import { createForm } from 'bingox/forms'
import { Remember, remember, useDraft } from 'bingox/memory'

type Line = { id: string; code: string }
type Fields = Record<string, string>
type Check = {
  run(code: string): Promise<boolean | undefined>
  reset(): void
  accept(code: string): void
}

function validLines(value: unknown): value is Line[] {
  const ids = new Set<string>()
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((line) => {
      if (
        !line ||
        typeof line.id !== 'string' ||
        !/^[1-9]\d{0,8}$/.test(line.id) ||
        typeof line.code !== 'string' ||
        /[\r\n]/.test(line.code) ||
        ids.has(line.id)
      )
        return false
      ids.add(line.id)
      return true
    })
  )
}

// Include order so deletion and reordering count as edits even if every code is unchanged.
function fields(lines: Line[]): Fields {
  const values: Fields = { order: lines.map((line) => line.id).join(',') }
  for (const line of lines) values['code-' + line.id] = line.code
  return values
}
function unpack(values: Readonly<Fields>) {
  return values.order.split(',').map((id) => ({ id, code: values['code-' + id] }))
}

// A production application would reload accepted values from its order service.
// This demo keeps the baseline separate from unsubmitted changes in Remember.
const storageKey = (account: string) => 'bingox-example:repeatable:v1:accepted:' + account
const copyLines = (items: Line[]) => items.map(({ id, code }) => ({ id, code }))
function loadOrder(account: string) {
  if (typeof window === 'undefined') return
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(storageKey(account)) ?? 'null')
    if (
      saved?.account === account &&
      validLines(saved.lines) &&
      saved.lines.every((item: Line) => item.code)
    )
      return copyLines(saved.lines)
  } catch {
    // The session cache is optional and may contain damaged data.
  }
}
function cacheOrder(account: string, lines: Line[]) {
  try {
    window.sessionStorage.setItem(storageKey(account), JSON.stringify({ account, lines }))
  } catch {
    // Keep the in-memory copy and avoid restoring an older cached save.
    try {
      window.sessionStorage.removeItem(storageKey(account))
    } catch {
      /* Storage is unavailable. */
    }
  }
}
function Editor(props: { account: string; orders: Map<string, Line[]>; posting: Signal<boolean> }) {
  const account = props.account
  const orders = props.orders
  const initial = orders.get(account) ??
    loadOrder(account) ?? [
      { id: '1', code: 'PRINT' },
      { id: '2', code: 'FRAME' },
    ]
  let lines = remember(initial, { key: 'lines', validate: validLines })
  lines = copyLines(lines)
  // Look up saved codes by ID instead of rescanning the order once per row.
  const accepted = new Map(initial.map(({ id, code }) => [id, code]))
  // Reserve both saved and restored IDs. A removed input can still emit an
  // event before the list reconciles. Fresh IDs increase throughout this mount.
  const reserved = new Set([...initial, ...lines].map((line) => line.id))
  const ids = { next: 2 }
  function add() {
    do ids.next++
    while (reserved.has(String(ids.next)))
    revise([...lines, { id: String(ids.next), code: '' }])
  }
  const checks = new Map<string, Check>()
  const form = createForm(
    () => fields(lines),
    (saved) => {
      lines = unpack(saved)
    },
    fields(initial),
  )
  const draft = useDraft(form)
  const posting = props.posting
  const save = action(async function () {
    if (account !== props.account || !form.validate()) return
    const submitted = lines
    if (!validLines(submitted) || submitted.some((line) => !line.code)) return
    const results = await Promise.all(submitted.map((line) => checks.get(line.id)?.run(line.code)))
    if (
      !this.isCurrent() ||
      account !== props.account ||
      !results.every(Boolean) ||
      !form.validate() ||
      submitted !== lines
    )
      return

    const values = copyLines(submitted)
    const accept = draft.beginSave()
    posting.value = true
    try {
      const response = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: this.signal,
        body: JSON.stringify({ account, lines: values }),
      })
      if (!response.ok) throw new Error('Save failed')
      if (this.isCurrent() && account === props.account && accept()) {
        accepted.clear()
        for (const { id, code } of values) {
          accepted.set(id, code)
          checks.get(id)?.accept(code)
        }
        orders.set(account, values)
        cacheOrder(account, values)
      }
    } finally {
      if (this.isCurrent()) posting.value = false
    }
  })

  function revise(next: Line[]) {
    // A changed order can no longer pass the current submission check. Let a new
    // submit join unchanged rows immediately, but never interrupt an active POST.
    if (save.pending && !posting.value) save.reset()
    lines = next
  }

  function attach(node: HTMLFormElement) {
    // Guard form.reset() as well as the visible reset button. Register before form.ref.
    function guard(event: Event) {
      if (!posting.value) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    node.addEventListener('reset', guard, true)
    onCleanup(() => node.removeEventListener('reset', guard, true))
    form.ref(node)
  }

  function cancelWork() {
    save.reset()
    posting.value = false
    for (const check of checks.values()) check.reset()
  }

  function row(line: () => Line, index: () => number) {
    const id = line().id
    const name = 'code-' + id
    // Native validity survives a blur or trailing input echo for the same code.
    const control: { input?: HTMLInputElement } = {}
    // A second event can arrive before For reconciles the row and its index.
    function current() {
      const item = lines[index()]
      return item?.id === id ? item : lines.find((entry) => entry.id === id)
    }
    const lookup = action(
      async function (code: string) {
        const params = new URLSearchParams({ account, code })
        try {
          const response = await fetch('/api/products?' + params, { signal: this.signal })
          if (!response.ok) throw new Error('Check failed')
          const valid = (await response.json()).valid === true
          if (this.isCurrent() && props.account === account && current()?.code === code)
            control.input?.setCustomValidity(valid ? '' : 'Unknown product')
          return valid
        } catch (error) {
          if (this.isCurrent() && props.account === account && current()?.code === code)
            control.input?.setCustomValidity('Check failed')
          throw error
        }
      },
      { mode: 'latest' },
    )
    // A submit joins the check already running for this exact field value.
    const cache: { code?: string; task?: Promise<boolean | undefined> } = {}
    function run(code: string) {
      if (cache.code === code && cache.task) return cache.task
      control.input?.setCustomValidity('')
      if (!code || accepted.get(id) === code) {
        // An exemption for the current saved code expires when another POST succeeds.
        cache.task = undefined
        lookup.reset()
        return Promise.resolve(!!code)
      }
      cache.code = code
      return (cache.task = lookup(code))
    }
    function clear() {
      lookup.reset()
      cache.task = undefined
      control.input?.setCustomValidity('')
    }
    checks.set(id, {
      run,
      reset: clear,
      accept(code) {
        // An edit away and back during the POST can start a redundant lookup.
        // Only a matching accepted code supersedes that pending or failed check.
        if (cache.code === code && cache.task && !lookup.data) clear()
      },
    })
    onCleanup(() => {
      checks.delete(id)
      clear()
    })
    if (typeof window !== 'undefined') void run(line().code)
    const field = {
      get value() {
        return current()?.code ?? ''
      },
      set value(code: string) {
        if (!current()) return
        revise(lines.map((item) => (item.id === id ? { id, code } : item)))
        void run(code)
      },
    }
    function move() {
      const i = lines.findIndex((item) => item.id === id)
      if (i <= 0) return
      const next = lines.slice()
      next.splice(i - 1, 0, ...next.splice(i, 1))
      revise(next)
    }
    return (
      <div data-row={id}>
        <label>
          Product code{' '}
          <input
            name={name}
            required
            bind:committed={field.value}
            onCompositionStart={() => {
              // Cancel an in-flight check without losing a settled failure
              // when the user cancels composition and keeps the same code.
              if (lookup.pending) clear()
            }}
            ref={(node) => {
              control.input = node
            }}
          />
        </label>
        <span role="status">
          {lookup.pending
            ? 'Checking'
            : lookup.error
              ? 'Check failed'
              : lookup.data === false
                ? 'Unknown product'
                : lookup.data
                  ? 'Verified'
                  : ''}
        </span>
        {lookup.error ? (
          <button
            type="button"
            onClick={() => {
              const item = current()
              if (!item) return
              clear()
              void run(item.code)
            }}
          >
            Retry
          </button>
        ) : null}
        <button
          type="button"
          disabled={!index()}
          onMouseDown={(e: MouseEvent) => e.preventDefault()}
          onClick={move}
        >
          Move up
        </button>
        <button
          type="button"
          disabled={lines.length < 2}
          onClick={() => {
            if (lines.length < 2 || !current()) return
            clear()
            revise(lines.filter((item) => item.id !== id))
          }}
        >
          Remove
        </button>
      </div>
    )
  }

  return (
    <form
      aria-label={'Order ' + account}
      ref={attach}
      onReset={cancelWork}
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <For each={lines} by={(line) => line.id}>
        {(line, index) => row(line, index)}
      </For>
      <button type="button" onClick={add}>
        Add item
      </button>
      <button type="reset" disabled={posting.value}>
        Reset
      </button>
      <button
        type="button"
        disabled={posting.value}
        onClick={() => {
          if (posting.value) return
          cancelWork()
          draft.discard()
        }}
      >
        Discard
      </button>
      <button type="submit" disabled={save.pending}>
        Save
      </button>
      <output>
        {save.pending
          ? posting.value
            ? 'Saving'
            : 'Checking'
          : save.error
            ? 'Save failed'
            : form.dirty
              ? 'Edited'
              : 'Clean'}
      </output>
    </form>
  )
}

export default function RepeatableOrder() {
  const orders = new Map<string, Line[]>()
  const posting = signal(false)
  let account = 'A'
  function select(next: string) {
    if (!posting.value) account = next
  }
  return (
    <main>
      <button disabled={posting.value} onClick={() => select('A')}>
        Account A
      </button>
      <button disabled={posting.value} onClick={() => select('B')}>
        Account B
      </button>
      <Remember id="repeatable" account={account} storage="session" version={1}>
        <Editor account={account} orders={orders} posting={posting} />
      </Remember>
    </main>
  )
}
