# Interactive state

Use the [1.8.1 starter](getting-started.md#create-an-app) for actions, smart bindings, [form state](forms.md#track-form-state), [draft controls](#save-or-discard-a-draft) and incremental calculations. For an existing app, [preview the upgrade](starter-upgrade.md) before replacing its four local packages.

From the [v1.8.1 checkout](https://github.com/ClarkPgOne/bingox/tree/v1.8.1), run `npm run dev` and select **Quote** to edit a print order. Change the poster price to 14.50 and the quantity to 3. The total becomes $58.50. Switch examples and return to restore the draft. **Save in tab** writes a separate snapshot to session storage after a simulated delay.

## Edit an order

The [complete order editor](../examples/order-editor/Orders.tsx) combines two line items, account switching, back navigation, draft recovery and retry. Copy it to `src/Orders.tsx` in the generated project, import its default export and call `mount(Orders, '#app')`. Supply a POST handler at `/api/orders`. The server must authenticate the account and verify prices and quantities independently of the client.

```tsx
import { mount } from 'bingox'
import { action } from 'bingox/async'
import { Remember, remember } from 'bingox/memory'
import { sumBy } from 'bingox/compute'

function Order() {
  let lines = remember([{ cents: 1205, units: 2 }], {
    key: 'order-draft', storage: 'session', ttl: '30m'
  })
  const total = sumBy(lines, line => line.cents * line.units)
  const save = action(async function () {
    const response = await fetch('/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(lines),
      signal: this.signal,
    })
    if (!response.ok) throw new Error('Save failed')
    if (this.isCurrent()) return response.status
  })
  return (
    <section>
      <label>Unit price <input bind:money={lines[0].cents} currency="USD" /></label>
      <label>Units <input bind:number={lines[0].units} min="1" step="1" /></label>
      <output>{(total / 100).toFixed(2)}</output>
      <button action={save} pending="Saving...">Save</button>
      {save.error != null && <button onClick={() => save.retry()}>Retry</button>}
    </section>
  )
}

function Editor() {
  return (
    <Remember id="order-14" account="demo" version={2}>
      <Order />
    </Remember>
  )
}

mount(Editor, '#app')
```

Supply your own POST endpoint for this example. Replace the example account and record IDs with stable, non-secret identifiers. The [Playground version](../examples/playground/src/demos/Quote.tsx) runs locally. All JSX macros below use named imports and component-level declarations. Import aliases work.

## Restore a view

Wrap the page under its owning route. Each mount creates fresh DOM and subscriptions.

```tsx
import { Remember, remember } from 'bingox/memory'

function Inventory() {
  let page = 1
  let search = remember('')
  return (
    <section>
      <input bind:value={search} debounce={200} />
      <button onClick={() => page++}>Page {page}</button>
    </section>
  )
}

function InventoryRoute() {
  return <Remember id="stock" include={['page']} ttl="10m" scroll><Inventory /></Remember>
}
```

- `<Remember>` captures local `let` declarations initialized with string, number or boolean literals. Use `include` to select field names. For session and local storage only listed fields and explicit `remember()` declarations are persisted. Set `scroll` to true for the window or pass a CSS selector for a scroll container.
- `let field = remember(initial, options)` also works independently. Array and object literals use deep tracking. Use JSON-compatible data. Generated identifiers use the module, component and variable name. The Vite plugin uses project-relative paths under its root. External modules use a distinct digest of the path and the filename. A move to a different location or drive may change this identity. See [draft compatibility](migration.md#moving-from-rc2) before upgrading. When calling the compiler directly, supply a unique project-relative filename. Simultaneous instances receive separate slots in mount order. Supply a stable `key` per record or a distinct wrapper `id` when identity must survive reordering.
- The default `memory` mode stores snapshots at disposal, retaining up to 1,024 entries per page. `session` and `local` save changes during reactive flushes and at disposal. Options on a field override the wrapper. TTL accepts positive milliseconds or strings such as `'30s'`, `'10m'`, `'2h'` and `'1d'`. Expiration is checked on restore. When persistent writes fail, the current tab keeps a bounded in-memory fallback. It cannot restore those failed writes after a reload. If storage was readable at the time of failure, clearing or replacing the persisted draft in another tab supersedes the fallback on the next restore. An expired fallback cannot delete a newer draft first seen after read access resumes.
- Give the wrapper a record `id`, an optional string `account` and a string or numeric schema `version`. A change to any part disposes the old subtree, including its pending actions, before restoring the matching draft. Nested wrappers inherit the outer identity. Each account, record and version has its own storage key. This separates drafts on the same device and provides no encryption or access control.
- Standalone `remember()` calls also accept `account` and `version`. These options are read during setup. Use the wrapper when the identity can change while the page is open. Server rendering uses initial values. A user scroll before the first restoration frame takes precedence over the saved position.
- Treat stored data as untrusted input. By default, restoration checks primitive types and required nested fields against the initializer. Nonempty arrays use their initial entries as samples, with the first entry as the fallback for additional rows. Empty arrays provide no item schema. Supply `validate(value: unknown)` to replace the shape check with application-specific validation, including allowed ranges and collection sizes. A failed or throwing check leaves the initial state intact. Snapshot data containing non-finite numbers or keys named `__proto__`, `constructor` or `prototype` is rejected. Unserializable changes are skipped.
- Keep secrets out of remembered data and URLs. Use a separate local `let` for passwords. The compiler excludes fields directly bound to a recognizable password input from automatic capture, debug state events and hot restoration. It rejects direct password bindings to `remember` or `queryParam`. Custom inputs, indirect assignments and runtime-only input types require the application to enforce this separation. Server HTML omits password input values.

### Verify storage fallback

Reopening an editor in the same page can recover an edit that will disappear on reload. To reproduce this without filling your browser's storage, run the focused test from the framework repository after installing dependencies.

```sh
npm test -- tests/draft-storage.test.ts
```

The test uses `remember.cell(signal('initial'), 'order-note', { storage })` with both `'session'` and `'local'`. It makes `setItem` throw `QuotaExceededError` while editing and reopening. Then it restores write access and creates a fresh runtime with the same Web Storage, simulating a reload in the same tab.

| Previously stored note | Latest edit | Reopen in the same runtime | Fresh runtime |
| --- | --- | --- | --- |
| None | `unsaved` | `unsaved` | `initial` |
| `stored` | `unsaved` | `unsaved` | `stored` |

The second case first verifies that a successful write survives a fresh runtime. An in-memory restore alone does not confirm storage or a server save. If leaving the page could lose work, keep the unsaved warning until your application confirms a successful save.

## Save or discard a draft

In the 1.3.1 fixes included in the 1.5.0 release, `discard()` clears the current draft and keeps tracking later edits in the same editor. On 1.3.0, reopen the editor with a fresh `Remember` boundary immediately after discarding and before typing again. If you already typed, copy the new text elsewhere before leaving the page.

Call `useDraft(form)` during setup in a **child** of `Remember`. It returns a `DraftController` for the closest boundary. Keep one boundary per independently saved record. The controller works with the live remembered fields in that boundary, including fields outside the form. Nested boundaries remain independent.

Keep serializers free of side effects. If a callback flushes another edit during acknowledgement, that edit remains a draft relative to the submitted values. With local or session storage, reload the page before discarding to check that the edit can be recovered.

The example below loads an order with one accepted unit. In a real app, set `initial` to the record fetched for the current account. Pass it both to the field initializer and to [`createForm`](forms.md#track-form-state). A restored draft can change the field during setup. Without the third argument, the form would use that restored value as its baseline and initially appear clean.

```tsx
import { mount } from 'bingox'
import { action } from 'bingox/async'
import { createForm } from 'bingox/forms'
import { Remember, remember, useDraft } from 'bingox/memory'

function OrderFields() {
  const initial = { units: 1 }
  let units = remember(initial.units)
  const form = createForm(
    () => ({ units }),
    saved => { units = saved.units },
    initial,
  )
  const draft = useDraft(form)
  const save = action(async function () {
    if (!form.validate()) return
    const accept = draft.beginSave()
    const sent = form.snapshot()
    const response = await fetch('/api/orders/A', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sent),
      signal: this.signal,
    })
    if (!response.ok) throw new Error('Save failed')
    if (this.isCurrent()) accept()
  })

  return (
    <form ref={form.ref} onSubmit={event => {
      event.preventDefault()
      void save()
    }}>
      <label>Units <input name="units" bind:number={units} min="1" step="1" /></label>
      <output>{form.dirty ? 'Unsaved' : 'Saved'}</output>
      {save.error != null && <p role="alert">Save failed. Try again.</p>}
      <button type="submit" disabled={save.pending}>Save</button>
      <button type="button" disabled={save.pending} onClick={() => draft.discard()}>
        Discard
      </button>
    </form>
  )
}

function OrderPage() {
  return (
    <Remember account="North" id="A" version={1} storage="session">
      <OrderFields />
    </Remember>
  )
}

mount(OrderPage, '#app')
```

Supply the POST endpoint and validate each request on the server. Enter 3 and reload the page before saving. The restored 3 should show **Unsaved**. Discard it to return to 1. Then submit 4 and enter 5 while the request is in flight. On success, 5 stays visible and unsaved. Discard now restores 4. On a later mount, load the accepted value from the server again.

- `beginSave()` captures the current serializable fields and the attached form snapshot. If a captured field unmounts or a newer save starts while a getter runs, the older acknowledgement returns `false` without advancing any baseline. Call the returned function once, only after the server accepts that request. It advances the baseline to the submitted values and clears matching drafts. Edits made during the request survive. A newer save attempt, discard, disposal, attached form reset, form remount or removal of a captured field makes the earlier callback return `false`. A reset invalidates the pending acknowledgement even if the request has already reached the server. A failed request leaves the draft intact when you skip the callback. Invalidating or consuming the callback releases its snapshot even if the caller keeps the callback.
- `discard()` restores the last accepted values and clears the active draft. Passing the form also resets pending edits and validation errors. Calling `useDraft()` without a form controls only remembered fields. Keep independent edits in separate boundaries. A discard cannot cancel a write already accepted by a server.
- With `storage="local"`, two tabs may share a key. Before clearing a draft on reset or discard, or persisting a follow-up edit on acknowledgement, the controller checks whether the stored value has changed since this editor last read or wrote it. If another tab has replaced it, the controller leaves that entry alone. A failed comparison read is retried once. If both attempts fail, the tab can retain the follow-up edit in memory while the last observed stored value still matches. A newer value from a peer takes precedence. Ordinary edits still write the current value. This check does not make simultaneous storage operations atomic or merge edits. Use server-side version checks to resolve concurrent saves.
- In BingoX 1.8.0, a failed storage write can leave a draft in this tab's memory while another tab has written the same key. Restoring the local fallback does not give it permission to erase a previously unseen stored value. Acknowledging or discarding the fallback leaves that stored value intact. A later change from another tab takes precedence. An empty or expired slot can accept a new edit made in the same task as a save.
- A save or discard acts on mounted fields. In 1.8.0, discard includes fields mounted when it starts, even if resetting a checkbox removes a conditional input. A field already hidden and unmounted before discard keeps its own draft. If reset makes that field visible again, its restored edits remain dirty relative to the last accepted form values. This also applies after repeated show and hide cycles and when an effect triggers discard during a flush. When conditional fields share a display position, a released field’s default must not replace the next field’s baseline. This also applies to automatically remembered local values. A newer edit to a sibling during storage cleanup survives discard, including when reset unmounts the first field.
- For aliases or transformed values, read through the adapter returned by `remember.cell()`. This also works through computed values. If its storage key names another form property, a simultaneous edit to that sibling stays dirty even when the two values change identically. A raw accessor can be matched only when its field name and both scalar values agree with the stored transition. Unrelated computed defaults retain their cached values.
- When reset replaces the entire `Remember` boundary with the same storage key, the new editor skips the discarded draft even before removal completes. If it acknowledges a save and the user makes another edit during removal, reopening uses the newer edit. Discard does not erase all stored keys for an account. Persistent writes and removals can fail if storage is unavailable. When a removal throws, a bounded, tab-local fallback hides the stale entry while retained. Reloading, losing that fallback or restoring access to previously unavailable storage can reveal the older persisted data. Do not use discard as a secure deletion mechanism.

**Reset after discard.** Suppose `const reader = remember.cell(source, 'text')` wraps a reactive object and the form reads `{ text: source.value, label: reader.value.trim() }`. In 1.8.1, `draft.discard()` updates the inferred defaults even when trimming leaves the text unchanged. A later `form.reset()` keeps the accepted text. On 1.8.0, read both values through `reader` or pass explicit defaults as the third argument to `createForm`.

If a field setter needs to replace its own editor, schedule the remount after `discard()` returns. Replacing the editor synchronously inside the setter can restore the draft before cleanup finishes.

### Guard navigation

The [guarded order editor](../examples/order-editor/GuardedOrder.tsx) uses [`beforeEach`](router.md) to check `form.dirty`. Copy it to `src/GuardedOrder.tsx` in a 1.8.0 app. In `src/main.tsx`, import its default export and call `mount(GuardedOrder, '#app')`. Serve the app at `/edit/A`, support direct visits to history routes and handle POST requests at `/api/orders`. The example keeps accepted records in a map for this mount. A production app should load them from its own service.

Edit the note, then choose **Switch record**. **Stay** leaves the editor open. **Discard** restores the accepted fields and allows the switch. **Save and leave** waits for success and checks that no newer edits remain. If saving fails, the editor restores focus and lets you retry. See the [packaged editor checks](application-checks.md#guarded-order-editor) for the test sequence.

## Run an action

Create an action during setup or inside `createRoot`. Call it with normal arguments. The returned promise resolves to the result on success and to `undefined` on failure or cancellation. Read `pending`, `data`, `success` and `error` in JSX. Starting a request clears the previous outcome.

| Mode | Behavior |
| --- | --- |
| `exclusive` | The default. Concurrent calls share the active promise. |
| `latest` | Abort the previous job before invoking its replacement. Only the newest result is published. |
| `queue` | Start jobs in call order, including after a failure. |
| `parallel` | All callers receive their own results. The latest start owns the displayed outcome. Pending stays true until all runs finish. |

Pass the policy as the second argument, for example `action(search, { mode: 'latest' })`. Use an ordinary function to pass `this.signal` to cancellable work. `cancel()` aborts active calls, discards queued jobs and ignores late completions. `retry()` reuses the most recent accepted arguments. `reset()` also clears this history. Disposal resets and disables the handle. Tasks must honor the signal to stop their own side effects. Cancelling a call cannot undo an operation a server has already accepted.

In BingoX 1.8.0, directly returning the active promise from its own exclusive callback reports a `TypeError` through `error` and clears `pending`. Normalize arguments before starting the action. For ordinary concurrent callers the shared promise still resolves once.

For a manual write after an `await`, call `this.isCurrent()` first. The check is true only during the invocation that owns the displayed result. A newer parallel call takes ownership even while earlier work continues. For queued work, ownership changes when the next job starts. Cancellation, completion and disposal end ownership. The framework can discard a late result but cannot reverse a write made by application code.

A button with `action={save}` invokes the handle without arguments. The compiler adds a default button type, tracks `aria-busy`, combines any disabled condition with the pending state and can replace the label via `pending`. A second click in the same turn checks the live pending state before a DOM update runs. Use an explicit click handler to supply arguments.

## Incremental calculations

Import `sumBy`, `countBy`, `avgBy` and `groupBy` from `bingox/compute`. Declare each result as a component-level `const`. Use pure selectors over reactive rows. Empty sums and counts return zero. An empty average returns `NaN`. Groups are a read-only map in input order.

```tsx
const units = sumBy(lines, line => line.units)
const large = countBy(lines, line => line.units > 10)
const average = avgBy(lines, line => line.cents)
const byPrice = groupBy(lines, line => line.cents)
```

The first read observes the array and each distinct item. Editing a tracked field invalidates only the affected selectors. Equal references share one selector and contribute once per occurrence. Structural changes reconcile membership by identity and release removed items on the next read. Use [automatic mode](automatic.md), `remember` with a literal array, or a reactive proxy for in-place edits.

Safe integer totals use deltas. Fractions and unsafe totals use ordered addition over cached contributions. A shared dependency can dirty many rows but only notifies consumers once until the next read. If membership is stable and all affected rows keep their group keys, the existing map and buckets are reused. Structural edits and rebuilding groups can scan the collection. Standard `reduce` keeps its original semantics. For plain TypeScript, use `sumBy.track(() => rows, select)` in a root and read the returned signal's `.value`.

## Input bindings and query parameters

If a server-rendered form is editable during a deferred import, [register the island observer](./server.md#replay-interactions-while-loading) before the first edit. This lets committed and smart bindings distinguish an unfinished composition from an ordinary early edit. A plain text `bind:value` without debounce still updates immediately. Keep the form disabled until hydration if you cannot observe the start of editing.

Use one binding per field. Invalid drafts keep the last valid model and set native custom validity. For a native form, `reportValidity()` displays validation messages. Before saving outside submission, call the [form controller's `validate()`](forms.md#track-form-state) to settle delayed writes as well. Validate incoming values on the server as well.

Number and money fields check `min`, `max` and `step` when the field mounts, the model changes or a reactive limit changes. For example, if stock falls from 10 to 5 while an order shows 9 units, the form blocks submission. Correct the quantity or raise the limit to make the field valid again. Express all constraints in model units. For a USD price, `min={125}` means $1.25.

- `bind:number` accepts finite decimal input and rejects integers outside the safe integer range. Since 1.3, the safe-integer check also runs at mount, hydration and on external assignments. A text input with `inputmode="decimal"` can display incomplete values.
- `bind:money` stores integer minor units. The currency defaults to USD. Display uses the English (US) currency format. Focus shows the decimal editing value. Blur restores formatting. For USD the integer 1205 displays as $12.05.
- Add `debounce={300}` to text `bind:value` for a 300 ms delay. Validation runs as soon as text is entered. Only the model write is delayed. Composition pauses updates. Blur and submit flush a pending edit before the submit handler runs. If a separator moves focus and cancels the next keystroke, the previously typed text still belongs to the original record. Submitting during composition cancels the native submission and keeps the form’s bubbling `onSubmit` handler from saving the previous value. The next valid submit flushes the finished text. A composition ending after blur commits once. If no end event arrives before the field regains focus, it restores the last model value and discards the unfinished preedit. Changing the bound record, property or external value discards an older draft. Disposal cancels the timer.
- Declare a custom codec with a named import of `defineBinding` from `bingox/forms` in the same module. The variable name supplies the binding name. Return `undefined` from `parse` for an invalid draft. A thrown parse error also marks the field invalid. An optional `edit` function controls the focused value.
- `queryParam` reads a string, number or boolean from the URL. Assigning the default removes the parameter. Writes replace the current history entry unless `push: true` is set. Back and Forward restore the model and cancel delayed edits, even when two records have the same search text. In 1.3, a matching router holds guarded edits out of browser history until acceptance. Back and Forward cannot return to a rejected query from that pending edit. The default mode recognizes hash routes starting with `#/`. Specify `mode: 'hash'` or `mode: 'history'` to override detection. For a hash router starting with an empty fragment, explicitly select `mode: 'hash'`. See [editing query parameters](router.md#editing-query-parameters) for guard and focus behavior.

```tsx
import { defineBinding, queryParam } from 'bingox/forms'

const percent = defineBinding({
  format: (value: number) => Math.round(value * 100) + '%',
  parse: (text: string) => /^\d+%?$/.test(text) ? parseInt(text, 10) / 100 : undefined,
})

function Filters() {
  let keyword = queryParam('q', '')
  let page = queryParam('page', 1, { push: true })
  let rate = 0.85
  return (
    <section>
      <input aria-label="Search" bind:value={keyword} debounce={300} />
      <input aria-label="Rate" bind:percent={rate} />
      <button onClick={() => page++}>Page {page}</button>
    </section>
  )
}
```

## Verify the editor

In the framework checkout, run `npm run test:interactions` after installing the locked Playwright browsers. The test edits a real form before hydration, submits a pending draft, switches accounts during a save, resolves stale work and retries a failed save. It also tests browser Back and Forward with both hash and history URLs. Run `npm run test:delivery` for the [packaged editor workflows](application-checks.md#guarded-order-editor). The composition tests use synthetic events. For device-specific checks, follow the [physical validation checklist](mobile.md#physical-validation).
