# Form bindings

The [1.8.1 starter](getting-started.md#create-an-app) includes [numeric and currency inputs, custom codecs, delayed writes and URL parameters](interactive-state.md#input-bindings-and-query-parameters). Use [form state](#track-form-state) to track changes, show errors and reset a group of controls.

Use one binding per control. Give each control a label. For checkbox state use `bind:checked`. For a single choice or immediate text updates use `bind:value`. Two additional bindings handle multiple selections and input method editors (IMEs).

```tsx
function Filters() {
  let regions = ['north']
  let query = ''

  return (
    <fieldset>
      <legend>Filter products</legend>
      <label>
        Regions
        <select multiple bind:values={regions}>
          <option value="north">North</option>
          <option value="south">South</option>
        </select>
      </label>
      <label>
        Search
        <input type="search" bind:committed={query} />
      </label>
      <output>{regions.join(', ')} / {query}</output>
      <button type="button" onClick={() => { regions = []; query = '' }}>
        Clear filters
      </button>
    </fieldset>
  )
}
```

The compiler imports the optional `bingox/forms` helper for these bindings in client-rendered views. A single select shares the option observer with multiple selects. Text inputs using `bind:value` and checkboxes using `bind:checked` use only the scalar path. When calling DOM helpers directly for a dynamic select, use `formElement` from `bingox/forms`. The server and hydration compilers support both `bind:values` and `bind:committed`. A component-local `let`, a writable signal property or a writable field on a `reactive()` proxy can hold the model. Omit any competing `value`, `checked` or other binding on the control.

A single `<select bind:value={choice}>` keeps its selected value when options load or change later. If no option matches, the model keeps the requested value and the browser omits the field from the submitted form. A matching option can restore the selection without a synthetic change event. A model value of `""` selects a matching `<option value="">`. If both the named control and that option are enabled, the form submits the empty string. After replacing options, wait for `nextTick()` before reading the control.

A binding updates the model before the same control’s JSX handler, in either attribute order. To normalize an edit, update the model in that handler. For example, with a numeric `quantity`, use `onInput={() => (quantity = Math.max(0, quantity))}` alongside `bind:value={quantity}`. Read the updated model in `onChange` for selects and checkboxes or in `onInput` for text fields bound with `bind:value`. Other DOM updates still run on the next flush.

## Multiple selections

Use `bind:values` with a static `multiple` attribute and a string array. Give options stable, unique string values. A change writes a fresh array in DOM order. The empty selection is `[]`. Disabled options and disabled groups retain their model membership when other selections change. Duplicate values refer to one choice. To change a shallow array from code, assign a new array. For a form reset, set the model explicitly.

The server marks matching options as selected. Hydration adopts an edited selection, including an empty selection, by option value from a matching multiple select. Missing options are discarded from the draft. A pristine control takes its selection from the client model. A DOM observer refreshes newly added and renamed options after mutation delivery. Unmounting releases both the observer and event listeners.

## Committed text

Use `bind:committed` with a string and a textarea or a plain text input. Supported literal input types are `text`, `search`, `tel`, `url`, `email` and `password`. Do not serialize credentials into server HTML.

Outside a composition session, ordinary input events update the model immediately. When an outer capture handler changes focus, a pending edit stays with the original record. Delayed bindings preserve deletions, including Backspace and Delete. From `compositionstart` through `compositionend`, the browser owns the visible draft. Model changes during this period leave it in place. When composition ends on the same field, the control's current value wins. A final composition echo does not write twice. Replacing a selected digit with the same digit is a separate edit. Currency formatting waits for that edit even when an input listener moves focus. An explicit `onInput` handler still receives intermediate events. If a blur handler causes another composition end, a pending delayed edit keeps its original deadline. Reusing a control for another record must not forward the old completion to that record. Read the model for committed text. Hydration preserves edits made to a matching control before activation. If a keyboard closes without sending `compositionend`, refocusing restores the last model value so the next edit can commit. A late end event before refocus still commits the text.

In BingoX 1.8.0, a compiled binding such as `bind:committed={row.value.name}` checks the record and property key when composition ends. If either changed, the input restores the current field and ignores the old text's trailing input event. This applies even when both records started with identical text. After composition ends, successive model writes take effect at the usual flush, including when the form is submitted in the same task. A selection made before a new edit can receive that edit. Refreshing a list during capture keeps the edit when the computed row still points to the same object and data property. Changing records during input capture must not transfer the edit to the newly selected record, including when a shadow host receives the event or a nested listener changes the selection. A composing query parameter also follows its original route. Older getter/setter pairs lack receiver metadata, so a change to their reactive dependencies cancels a pending composition even if the text is unchanged. If a custom getter hides a switch in nonreactive state, key the editor by record ID so the old control unmounts.

For a deferred editor, [start the island observer](./server.md#replay-interactions-while-loading) before users can edit. An unfinished composition can then continue across hydration. A standalone `hydrate()` call cannot distinguish an ordinary early edit from a composition whose events it missed.

## Component models

In **1.9 development builds**, import `useModel` from `bingox/forms` to connect a component's [parent model](communication.md#models-and-events) to a native field. Keep the original props object so the adapter can see new values and listeners.

```tsx
import { useModel } from 'bingox/forms'

type InputProps = {
  recordId: string
  type?: 'text' | 'search' | 'email'
  onUpdateValue?: (next: string) => void
} & (
  | { value: string; defaultValue?: never }
  | { value?: never; defaultValue?: string }
)

function Input(props: InputProps) {
  const model = useModel(props, 'value', {
    defaultValue: '',
    key: () => props.recordId,
  })
  return <input name="title" type={props.type} bind:committed={model.value} />
}
```

- **Controlled** — `<Input recordId="a" bind:value={title} />` supplies a value and an update listener. Passing `value` and `onUpdateValue` separately lets the parent transform or reject an edit. After `await nextTick()`, the field and `FormData` reflect the accepted value. An active composition keeps its draft until it ends.
- **Uncontrolled** — `<Input recordId="b" defaultValue="First" />` starts with local state. An optional listener observes changes. Later changes to the default leave the current draft alone.
- **Ownership** — `model.controlled` is fixed at setup by the presence of an own `value` prop, even for `false`, `''` or explicit `undefined`. Omit the prop for local state. The option `defaultValue` supplies a fallback for an undefined value or a missing initial default. A controlled field ignores the component's `defaultValue` prop.
- **Record changes** — if a component can edit different records without remounting, pass a stable identity getter as `key`. A changed key samples a fresh local default and invalidates pending committed or delayed edits, even if both records have identical text.
- **Reset** — call `model.reset()` in your reset handler. This silently restores the current record's initial local value or rereads the parent value. To reset controlled data, update the parent too. The adapter does not register a native form reset handler.

Use `bind:checked={model.value}` for a checkbox or switch and `bind:value={model.value}` for a select whose options arrive later. A model named `checked` uses `checked`, `defaultChecked` and `onUpdateChecked`. Binding to a prop directly remains a compile error.

A dynamic `type={props.type}` on a committed input accepts the [supported text types](#committed-text) and a nullish default. The compiler rejects known incompatible types and competing writes. Other unsupported values fail at runtime. Use a fixed non-password type for automatic draft persistence. Keep credentials out of serialized data and server HTML.

## Track form state

Starting with the 1.3.1 fixes included in 1.5.0, inserting or removing a required control or changing its form owner refreshes validity and errors after the DOM changes. This includes external controls linked with `form`. On 1.3.0, check native validity at submission and avoid relying solely on the disabled state of a Save button for dynamic fields.

In the 1.5.0 release, validation also follows changes to option values, option text, select size and the first legend of a disabled fieldset. Controls named `elements`, `checkValidity` or `noValidate` can shadow native properties on a form. The controller uses the browser’s form prototype to read these properties.

Create one controller per form during component setup. Import `createForm` from `bingox/forms`. Return a flat object of strings, numbers, booleans, `null` or `undefined` from the reader. Give each corresponding control a matching `name`. The restore callback writes accepted values back to the model.

This example accepts a valid submission locally. Replace `src/main.tsx` in the 1.8.1 starter with the following code.

```tsx
import { mount } from 'bingox'
import { createForm } from 'bingox/forms'

function Quote() {
  let limit = 10
  let units = 9
  const form = createForm(
    () => ({ limit, units }),
    saved => {
      limit = saved.limit
      units = saved.units
    },
  )

  return (
    <form
      ref={form.ref}
      onSubmit={event => {
        event.preventDefault()
        const submitted = form.snapshot()
        form.markSaved(submitted)
      }}
    >
      <label>Limit <input name="limit" bind:number={limit} debounce={500} min="1" /></label>
      <label>Units <input name="units" bind:number={units} min="1" max={limit} /></label>
      <p role="alert">{form.errors.limit ?? form.errors.units}</p>
      <output>{form.pending ? 'Editing' : form.dirty ? 'Changed' : 'Saved'}</output>
      <button type="submit">Accept quote</button>
      <button type="reset">Reset</button>
    </form>
  )
}

mount(Quote, '#app')
```

Change the limit to 5 and press Enter immediately. The pending limit commits before the submit handler and the form blocks the invalid quantity of 9. Change units to 4 and accept the quote. Edit again, then press **Reset**. The form returns to a limit of 5 and a quantity of 4.

| Task | `FormState<T>` API |
| --- | --- |
| Identify unsaved input | `dirty` and `edited` include changed model values, added or removed keys (even for `undefined`) and named smart controls with pending, composing or rejected edits. |
| Show a pending edit | `pending` covers a delayed write or active composition tracked by a smart binding. For network activity use [`save.pending`](interactive-state.md#run-an-action) on the save handle. |
| Display validation | `valid` reads current validity. `errors` maps names to validation messages. Use `setError('units', message)` for a server error. The next input or change on that control clears it, including edits to controls outside the form associated through the HTML `form` attribute. Pass an empty string to clear it manually. |
| Validate outside submission | Call `validate()` on the mounted form before saving. It rejects unfinished composition, flushes delayed edits and checks the updated constraints and custom errors. `snapshot()` alone reads the current model. |
| Accept a save | Capture `const sent = form.snapshot()` before sending. After success call `form.markSaved(sent)` with the same frozen object. Newer edits stay in the editor. The form ignores a snapshot older than one it already accepted and rejects a copy or a snapshot from another form. |
| Reset changes | `form.reset()` and the form's reset button cancel delayed edits, clear errors and restore the last accepted values. A save captured before reset cannot move the baseline afterward. |

By default the initial baseline comes from the first reader call. If the model may already contain a restored draft, pass the accepted record as the third argument to `createForm`. See [save or discard a draft](interactive-state.md#save-or-discard-a-draft) for that pattern.

Changing a bound value through the model updates rendered validity and errors even without a user input event. The form also observes changes to native constraints such as `required` and `pattern` on its descendants. A disabled outer fieldset can affect even a form without an ID. Controls linked by `form` must share the form’s document tree or shadow root. Reassigning a linked field refreshes both affected forms after mutation delivery. A form that remains detached after the mount microtask can temporarily contain an invisible, non-control child. Its connection callback detects attachment to a shadow root even when the form is hidden or its contents have no layout box. This also keeps an anonymous form in sync when an outer fieldset is disabled or re-enabled. The helper registers a private custom element lazily when supported, avoids existing tag names and removes the child on attachment or cleanup. Layout observation also tracks detached wrappers and controls.

### Submit dependent fields

BingoX settles smart controls in the submitting form before a bubbling JSX submit handler runs. A delayed edit that changes another field's `min`, `max` or `step` can block submission even when the dependent control comes first. This also works without a form controller. Use a submit button or `requestSubmit()` to run submission checks. Direct calls to the native `HTMLFormElement.submit()` bypass the submit event.

For a draft, set `novalidate` on the form or `formnovalidate` on the submit button. Delayed writes still settle before submission, but native checks such as a missing required field are skipped. Unfinished composition, rejected smart edits and errors set on the controller still block submission. An explicit `form.validate()` always runs native validation.

## Nested records and arrays

In 1.9 development builds, `createNestedForm` from `bingox/forms` projects a JSON record onto ordinary named controls. A nested field such as `address.city` or `members.0.name` uses that exact dotted name for editing, native validity and server errors.

```tsx
import { createNestedForm } from 'bingox/forms'
import { signal } from 'bingox'

function Address() {
  const data = signal({ address: { country: 'US', city: '' }, roles: ['editor'] })
  const form = createNestedForm(() => data.value, saved => { data.value = saved }, {
    validate: ({ address }) => address.country === 'US' && !address.city
      ? { 'address.city': 'Enter a city' }
      : {},
  })
  return <form ref={form.ref}>
    <input name="address.city" value={data.value.address.city} onInput={e => {
      data.value = { ...data.value, address: { ...data.value.address, city: e.currentTarget.value } }
    }} />
    <span>{form.errors['address.city']}</span>
  </form>
}
```

Use plain records and dense arrays of JSON values. Replace immutable data or use a reactive store for in-place edits. Empty and dotted keys, reserved prototype keys, cycles and non-JSON values are rejected. A snapshot is deeply frozen. Pass that same snapshot to `markSaved` after success. Reset restores a fresh mutable copy. Supply `options.initial` if the reader starts with a restored draft.

Use a pure synchronous `validate` function for cross-field errors. Use `action` with `mode: 'latest'` for remote validation and check `this.isCurrent()` before calling `form.setError`. Cancel work on reset or row removal. Array paths address positions. Clear an error explicitly when assigning an identical value to a different record at that position. Use stable row IDs for independently running requests, as in the repeatable order editor.

## Validate repeatable order lines

The [repeatable order editor](../examples/order-editor/RepeatableOrder.tsx) uses the existing `bingox/forms`, `bingox/async` and `bingox/memory` modules. Copy it into a 1.8.1 starter and pass its default export to `mount`. The example expects two relative endpoints.

| Request | Response |
| --- | --- |
| `GET /api/products?account=A&code=ABC` | Return JSON such as `{"valid":true}`. A negative result marks that row. A network or server error offers Retry. |
| `POST /api/orders` | Accept `{"account":"A","lines":[{"id":"1","code":"ABC"}]}` and return a 2xx status on success. Validate ownership, codes and quantities on the server in a real application. |

A line keeps the same ID when its label, product code or position changes. The editor uses that ID for the list key, input name and remote check. The flat form snapshot also records the ordered IDs so removing or moving a line counts as an edit. The session draft belongs to one account. The example stores the last accepted order separately in session storage and falls back to memory if storage is unavailable. For a production order, reload the accepted values from the server and use an idempotent save operation. Account switching, reset and discard are disabled while a post is in flight. Editing remains available.

- `bind:committed` waits for composition to finish. `form.pending` describes unfinished input. Each line reports its own lookup status, and the form reports saving separately.
- Each row owns a latest-wins action. A newer code supersedes the old request. Reset, discard, removal and leaving an account cancel the corresponding work. The completion checks the request, account and current value before changing the error.
- `form.validate()` stays synchronous. A submit joins outstanding checks for the exact codes, confirms the model is unchanged, then takes a snapshot and a save receipt before posting. Repeated submits share the pending save. Only a successful, current receipt advances the accepted values. Typing during a save leaves the newer draft dirty.

### Edit an order during validation

In the 1.8.0 order editor, changing the order while product checks are in flight releases the pending submission. Submit again to check the new order. Unchanged rows share their pending requests. An active POST continues even if the user edits a line. Its receipt acknowledges only the submitted values.

The editor indexes accepted codes by stable line ID. A late event from a deleted draft line cannot target a newly added line with the same ID. A rejected code stays invalid across blur, repeated input and canceled composition that leaves the text unchanged. Changing the code, retrying a failed lookup or resetting the line clears its custom error. When a POST accepts a code, a redundant lookup for that same code can no longer override the accepted result.

## Measure form updates

Run `npm run bench:forms` with the pinned browsers installed. To compare an earlier installation archive, pass `-- --baseline=/path/to/bingox-1.3.0.tgz`. Repeat the flag for additional trusted local archives. Use `-- --smoke` for a quick Chromium check.

The runner measures dirty-only, full-status and mixed smart-input forms with 50 and 1,000 controls. It counts model reads, status effect runs and JavaScript visits through the form’s control iterator separately from timing. `work` reports the first edit and `work.repeat` reports the next one. Iterator counts exclude the browser’s internal selector work. JSON lines include median and p95 times through the reactive flush and to the next animation-frame callback. The callback precedes presentation. Chromium also records post-collection heap and DOM counters around repeated mounting and disposal. Compare multiple runs before interpreting small heap or timing changes.

For short operations, run both orders against one trusted archive and add two copies of that same archive as a control pair.

```sh
npm run bench:forms -- --baseline=/path/to/bingox.tgz --control --browser=webkit --large-only --batch=8 --samples=12 --invalid-last
```

Omit `--invalid-last` to test a valid form, omit `--browser` to run all three engines, and use `--batch=1` for individual edits. Each edit waits for its own reactive flush. For a batch, `settleMs` reports elapsed time per edit and `batchToNextRafMs` covers the whole batch through the next frame callback. Single edits keep `inputToNextRafMs`. Compare both run orders and the same-build control. Short single edits may round to zero on a coarse clock.

### Measure repeated edits

To isolate the cost of reading only `dirty`, edit the first and last fields of a 1,000-control form in separate pages. With one trusted baseline, run both individual edits and sustained batches.

```sh
npm run bench:forms -- --baseline=/path/to/bingox.tgz --control --large-only --dirty-pairs=12 --select=internal --browser=webkit --batch=1 --samples=24
npm run bench:forms -- --baseline=/path/to/bingox.tgz --control --large-only --dirty-pairs=12 --select=internal --browser=webkit --batch=96 --samples=8
```

Use a multiple of four between 12 and 200 for `--dirty-pairs`. Each round pairs the baseline with the candidate and compares two copies of the baseline. The runner rotates the edit position, build order and which pair runs first. Each timing page starts with 64 warm-up edits. A separate page collects work counters. Each input waits for its own reactive flush, including inside a batch.

Group the JSON lines by engine, position and round. Compare each page's mean `settleMs` with its paired page and check the median paired change against the same-build control. Samples within one page share a warm runtime. Short single edits may round to zero. Batch times measure throughput and cannot predict the latency of an individual input.

### Compare forms on the same page

Add `--unrelated=2000` to put 2,000 empty required fields in an adjacent form. Every twentieth field is a select. The measured form keeps its own field count. Add `--anonymous` to omit its ID and compare a form that cannot receive explicit external controls.

```sh
npm run bench:forms -- --baseline=/path/to/bingox.tgz --control --large-only --browser=firefox --unrelated=2000 --invalid-last --batch=8 --samples=24
```

On each instrumented edit, `treeQueries` and `treeMatches` count calls to `querySelectorAll` outside the measured form and the total number of elements returned. `formQueries` and `formMatches` count the same work inside the form. Repeated results count each time. `selectCollectionReads` counts requests for the document’s live select collection. These counters exclude selector-engine internals and are disabled during timing.

### Measure a required select

Use `--select=internal` to replace one unbound text field with a required select inside the form. Use `--select=external` to place the same control outside the form and link it by ID. External placement requires a form ID and cannot be combined with `--anonymous`. The field count and the number of smart bindings stay the same. Outside the timed loop, the runner changes the selected option value to empty and back, then checks validity and the field message without dispatching an input event.

```sh
npm run bench:forms -- --baseline=/path/to/bingox.tgz --control --browser=webkit --large-only --select=external --invalid-last --batch=8 --samples=24
```

### Read validity without a submit

In BingoX 1.8.0, a controller that only tracks changes such as `dirty` skips an extra model read. The first reactive read of `valid` or `errors` enables model tracking for the controller so validity can update after bindings write to the DOM. Reading these properties outside a reactive computation does not enable this tracking. The reader can return a flat reactive record directly. When the application updates a field programmatically, the rendered save button and field messages follow the bound control.

For repeated changes to one field, `dirty` checks the last known changed field against the current baseline. A match, removal or reset can require a full comparison. Keep the reader and its field getters free of side effects because the field order can change between checks. The reader still runs on every access, so building a new large object there has a cost. Use `edited` when you need every changed key in order.

The controller checks form and select selectors separately on a detached form. A reliable form selector can confirm validity even if an individual select has a stale selector after an option changes. In that case the controller double-checks select controls against their live validity when collecting errors. If the form selector itself can be stale, the controller checks the current validity of selects and controls matching `:invalid`. In a document without selects, a live tag lookup lets the controller use the form selector directly. Detached trees and shadow roots keep the field lookup because the document’s collection cannot describe their contents. Environments that fire `invalid` when matching selectors use the control list.

Error collection searches inside the current form first. A form with an ID can also own fields elsewhere in the same tree through the `form` attribute. The controller checks current ownership and preserves tree order so the last invalid field with a given name supplies its message. A form inside a table keeps the broader lookup because the HTML parser can associate fields outside its subtree. A direct value change or `setCustomValidity()` is visible on the next read, even before another event. Changing the `checked` attribute on an untouched required checkbox also refreshes rendered status.

Custom server messages and active composition still participate in the result. Forms with invalid controls retain per-control validation messages. Use `validate()` for an explicit validation attempt. It settles pending edits and can dispatch native `invalid` events.

## Verification

Run `npm run build:lib` followed by `node scripts/forms-smoke.mjs` with Chromium, Firefox and WebKit installed. This checks direct mounting, HTML snapshots, edited controls during hydration and synthetic composition events in browser engines. Run `npm run test:interactions` for additional form state, dependent limits, guarded navigation and composition checks on mount and hydration. Follow the [physical validation checklist](mobile.md#physical-validation) for operating system keyboards and real device behavior.
