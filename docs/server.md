# Server rendering and hydration

See [Search metadata and static pages](seo.md) to collect a page title during rendering and serve canonical URLs with the correct HTTP status.

From the [framework repository](../README.md#run-the-playground), run `npm run dev:server` and open the local address. The [product page](../examples/server/src/entry-server.tsx) renders a different cover for `/?finish=clay` and `/?finish=ink`. Each choice works through an ordinary link with JavaScript disabled. Only the calculator needs the interactive code. Its loader waits for the estimate to enter the viewport.

## Build the example

```sh
npm run build:server
npm run preview:server
```

The build writes a client manifest and hashed browser assets under `examples/server/dist/client`. The bundled Node renderer lives in `dist/server/entry-server.mjs` inside the example. The [preview](../examples/server/preview.mjs) binds to loopback on port 5175, renders each request and serves only manifest-listed styles and scripts. The development server uses Vite's module loader. The local preview leaves deployment, public routing, caching policy and monitoring to the host application.

## Generate HTML

Pass `{ server: true, hydrate: true }` to the Vite plugin for an app with separate client and SSR entries. Vite selects the string renderer during SSR. The matching browser transform emits hydration helpers. You can limit `hydrate` to matching filenames with a predicate. Include every JSX module in the interactive subtree. For direct compilation use `compile(source, { server: true })` on the server and `compile(source, { hydrate: true })` on the client.

```tsx
import { renderToString } from 'bingox/server'

export function render(name: string) {
  return renderToString(() => (
    <main>
      <h1>{name}</h1>
    </main>
  ))
}
```

Create request-specific state inside the render callback. Each call disposes its reactive scope on success and failure. The renderer escapes text and attribute values, omits event handlers and refs, and supports fragments, keyed lists, simple bindings and ordinary HTML elements. Place the result in an HTML body context. Use trusted application styles and validate context-sensitive data such as URLs.

## Hydrate a component library

Start with a shared view and two entries. The [Node entry](../tests/fixtures/ui-server/server.jsx) renders a fresh view for each request. The [browser entry](../tests/fixtures/ui-server/client.jsx) claims the existing elements. Compile every JSX dependency for the chosen target. A browser bundle that already calls DOM helpers cannot be turned into server HTML by importing it from Node.

The [UI fixture](../tests/fixtures/ui-server/view.jsx) builds Button, Input, Select and Dialog from the independent UI sources with the starter's compiler and runtime. It passes an explicit locale through ConfigProvider so labels agree even if the host document uses another language. Both builds use the same [HTML icons](../tests/fixtures/ui-server/icon.jsx) because the server renderer excludes inline SVG. The fixture is a source integration example. It does not add a server export to the published UI package.

Run `npm run test:ui -- --project=../bingox-ui` from the framework checkout. The [compatibility check](../scripts/check-ui-server.mjs) renders twice in Node without a DOM and verifies node identity, form submissions, event counts and focus in three browsers. It also exercises native dialogs and popovers.

### Render a panel in another host

Use a native dialog for a modal and a popover for a menu when possible. These stay in their original DOM subtree and can appear above clipping ancestors. For a panel that must occupy a separate host, compile the [Portal example](../examples/server/src/Portal.tsx) with the view. It uses only existing APIs.

```tsx
const target = signal<HTMLElement | null>(null)
onMounted(() => {
  target.value = document.getElementById('inspector')
})
return (
  <div>
    <Portal target={target.value}>
      <Inspector />
    </Portal>
  </div>
)
```

The server renders the content inline. After mount the example moves the same inner element. A new target reference moves it again. A missing, disconnected or invalid target falls back to the original slot on the next target update. When a host is replaced, pass the new node explicitly. The example does not observe arbitrary DOM removals. It supports ordinary same-document HTML containers.

Keep the trigger outside the changing branch. Pass its element as `returnFocus` to restore focus on dismissal when the panel held focus. Component context follows the owner. CSS inheritance and native event bubbling follow the physical DOM. The fixture places a second ConfigProvider inside the moving panel to apply the inherited UI settings there. Disposal removes only the moved content and leaves host siblings alone.

## Hand off route loader data

Route loaders can run once during SSR and hand their JSON-safe results to the first client router navigation. Use `loadRouteData` with the same route table and URL that the server renders. Put `loaderPayloadScript` in the HTML response and read it before creating the browser router.

```ts
// Server entry
import { loadRouteData, loaderPayloadScript } from '@bingox/router'

const payload = await loadRouteData(routes, request.url, request.signal)
const dataScript = loaderPayloadScript(payload)
// Include dataScript inside the document body.

// Browser entry
import { createRouter, readLoaderPayload } from '@bingox/router'

const router = createRouter(routes, {
  loaderData: readLoaderPayload(document),
})
```

The inert `application/json` script body is limited to 64 KiB (65,536 UTF-8 bytes), including the JSON envelope and escapes for HTML-sensitive characters. The surrounding script tags are excluded. Serialization and parsing accept the exact limit and throw `RangeError` above it. Parsing checks the supplied text before decoding JSON.

Earlier builds counted UTF-16 code units, so some previously accepted multilingual payloads can now exceed the limit. Use `new TextEncoder().encode(serializeLoaderPayload(payload)).byteLength` to measure an accepted body. For larger results, send only the data needed for the first render and load the rest separately.

The router validates the route URL and includes layout results before the page result. A matching `loaderData` value is consumed only by the initial browser navigation. Later navigations run loaders normally. If the URL or route shape does not match, the router ignores the payload and loads fresh data. Keep private request values out of the payload because it is sent to the browser.

The synchronous renderer rejects deferred children. Both renderers reject raw promise children, SVG, MathML, script and style elements, embedded documents and several other special HTML contexts. Keep browser APIs and browser-only side effects out of server setup.

## Nest asynchronous server components

Use `asyncComponent(load, view)` in a server JSX module. The loader receives props and the request signal. Once its promise resolves, the synchronous view receives the data and props in a new reactive scope. Use `renderToStringAsync` to await the finished HTML.

```tsx
import { asyncComponent, renderToStringAsync } from 'bingox/server'

const Stock = asyncComponent(
  async (props: { sku: string }, signal) => {
    const path = 'https://example.com/stock/' + encodeURIComponent(props.sku)
    const response = await fetch(path, { signal })
    if (!response.ok) throw new Error('Stock unavailable')
    return response.text()
  },
  (count, props) => (
    <strong>
      {props.sku} has {count} units
    </strong>
  ),
)

export function productPage(sku: string, signal: AbortSignal) {
  return renderToStringAsync(
    () => (
      <main>
        <h1>Inventory</h1>
        <Stock sku={sku} />
      </main>
    ),
    { signal, keyed: true },
  )
}
```

- Components can nest inside other components, fragments and list rows. Loads start in document order. A stream waits for the current section's children before yielding that section. This keeps the output ordered and requires no patch scripts in the browser.
- The parent scope stays alive until its children finish. Register effects or cleanups in the synchronous view. Use `try` and `finally` for resources in loaders. Request options such as `keyed` carry across loads without sharing a reactive owner between concurrent requests.
- A failed load or view rejects that render. Aborting skips late data and remaining sibling loads. Pass the signal through to the underlying I/O. Already delivered stream sections remain valid.
- Keep loaders and server-only imports out of client components. Hydrate a matching synchronous view with the same resolved data, using the route loader payload when the client router owns the region. For a noninteractive region, leave the server HTML in place. Avoid exposing private request data to the browser. Raw promises and bare async JSX functions are unsupported. Use the loader and view pair for asynchronous components.

## Render form controls

```tsx
function Editor() {
  let size = 2
  let note = 'Line one\nLine two'
  return (
    <>
      <select name="size" bind:value={size}>
        <optgroup label="Sizes">
          <option value="1">Small</option>
          <option value="2">Large</option>
        </optgroup>
      </select>
      <textarea name="note" bind:value={note} />
    </>
  )
}
```

- A single select accepts `value` or `bind:value`. The server marks the first matching option as selected, including through groups, fragments and keyed lists. Without an explicit option value, matching uses the label with HTML whitespace collapsed. Choose distinct, stable option values and include the initial value in the options. With no match the browser can choose a default before activation.
- Hydration compares the live selection with the parsed default. An edited choice seeds a two-way binding only if the choice is still present and enabled. A pristine control follows client state. For a multiple select, bind a string array with [`bind:values`](forms.md#multiple-selections). To handle changes yourself, set `selected` on individual options.
- Textarea and option children must be text. A textarea preserves an initial newline and uses LF for both CRLF and CR line endings. Use `bind:value` to preserve edits made before activation. Text children set the default text.

## Stream independent sections

```tsx
import { defer, renderToStream } from 'bingox/server'

export function stream(signal: AbortSignal) {
  return renderToStream(
    [
      () => <h1>Inventory</h1>,
      defer(
        async (requestSignal) => {
          const response = await fetch('https://example.com/count', { signal: requestSignal })
          if (!response.ok) throw new Error('Unable to load the product count')
          return response.text()
        },
        (count) => <p>{count} products</p>,
      ),
    ],
    signal,
  )
}
```

The heading is ready on the first pull. The second pull starts the loader. Each `defer(load, view)` runs its asynchronous loader outside the reactive scope, passes the stream's optional signal to it and renders the result inside a fresh synchronous scope. The renderer escapes text, applies that request's options and disposes the scope before yielding the chunk. Register reactive cleanups in the view. Use `try` and `finally` inside the loader for its own resources.

`renderToStream` also accepts synchronous and asynchronous iterables of views. An asynchronous producer can await data before yielding a view. A synchronous producer can yield a promise that resolves to a view. Prefer `defer` for fallible I/O. A promise created ahead of time can reject before the stream reads that section, so its creator must handle early rejections.

An early break closes the producer. To interrupt a pending pull or data load, abort the stream signal. The stream stops waiting, skips late results and requests producer cleanup. Pass the signal through to I/O so the underlying operation can stop as well. A failed section rejects the current pull and leaves earlier chunks intact. Sections arrive in source order. A section may contain nested `asyncComponent` views or values produced by `defer`. Use `renderToString` only for fully synchronous views.

For a WHATWG response adapter, use `pipeToWritable` to preserve the same pull-based backpressure at the adapter boundary.

```ts
import { pipeToWritable } from 'bingox/server'

async function writeResponse(destination: WritableStream<string>, request: Request) {
  await pipeToWritable(stream(request.signal), destination, {
    signal: request.signal,
    onEvent: (event) => metrics.observe('ssr_pipe', event),
  })
}
```

The helper waits for the destination writer before pulling the next section, so a slow client cannot accumulate an unbounded chunk queue. It closes the destination after the final section by default. Set `close: false` when the adapter owns the response lifetime. `onEvent` receives `write` with a zero-based section index and string length, `close` after a normal close, or `abort` with the original error. Observer failures are ignored. Cancellation stops the source and asynchronously aborts a blocked destination while preserving the original request error.

When piping a `renderToStream` iterator directly, the loader signal also covers destination failure. Forward that signal to the underlying I/O. A broken destination cancels in-flight rendering and releases its scopes even if a loader ignores cancellation. A late result cannot render or trigger a fallback. For a custom async iterable, the pipe calls its `return()` method when available. The iterable controls how its pending work stops.

The example sends the product and estimate as two sections. Its [HTTP adapter](../examples/server/respond.mjs) waits for socket capacity, aborts when the client disconnects and keeps the trusted document shell separate. After the response starts, a rendering failure closes the response.

## Recover independent stream boundaries

Use the same build on the server and client. The [stable starter](getting-started.md#create-an-app) uses BingoX 1.9.0. Ordinary ordered sections produce the same HTML as in 1.7. Add a named boundary only for a region that can activate independently. Render it directly inside a flow container such as `<main id="orders">`. Keep the document shell in the application adapter.

```tsx
// Server entry compiled for SSR.
import { defer, renderToStream, streamBoundary } from 'bingox/server'

export function orders(signal: AbortSignal) {
  return renderToStream([
    () => <h1>Orders</h1>,
    streamBoundary('counter', () => <button type="button">0</button>),
    streamBoundary(
      'notice',
      () => defer(async () => 'Ready', (text) => <p>{text}</p>),
      () => <p>Temporarily unavailable</p>,
    ),
  ], signal, {
    onError({ boundary, error }) {
      console.warn('Server section failed', boundary, error)
    },
  })
}
```

Each boundary returns one escaped, ordered chunk with a `div` host and an inert completion comment. The next loader starts on the next pull. Use a unique public ID of up to 128 characters, beginning with an ASCII letter and continuing with letters, digits or `_.:-`. Never put sensitive data in the ID. Preserve the completion comment and the adjacency to its host in HTML transforms. Keep boundaries out of table, select and text-only contexts.

A failed render reports the boundary ID and uses the optional fallback in a fresh scope. No error text is serialized automatically. Omit the fallback to fail the pull. Cancellation, cleanup errors and a throwing fallback still end the stream. Forward the request signal to both rendering and piping and pass the loader signal to the underlying I/O.

```tsx
// Client entry compiled for hydration. Start after the stream container opens.
import { signal } from 'bingox'
import { hydrateStream } from 'bingox/hydrate'

const count = signal(0)
const regions = hydrateStream(document.querySelector('#orders')!, {
  counter: () => <button type="button" onClick={() => count.value++}>{count.value}</button>,
  notice: () => <p>Ready</p>,
}, {
  onError({ boundary, kind }) {
    console.warn('Region needs attention', boundary, kind)
  },
})

function finish() {
  const unresolved = regions.finish()
  if (unresolved.length) console.warn('Inactive regions', unresolved)
}
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', finish, { once: true })
} else {
  finish()
}
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) regions.dispose()
})
```

- Start the client while the document is arriving to activate early regions, or attach after parsing to reuse complete HTML. Only registered, direct children followed by a parsed completion comment are claimed. The comment establishes that the preceding host has closed, even if the browser finalizes the comment at end of input. Static siblings and truncated regions keep their markup. Use one controller per container. Do not also hydrate the parent.
- Provide synchronous client views and the same public data as the server. A client view can replace server fallback content through ordinary mismatch repair. If data is unavailable, throw before changing the view and call `regions.retry('notice')` after the data arrives. A retry returns `true` for a successful or already active region. Missing, incomplete, disposed and still-failing regions return `false`. Retries leave active siblings alone.
- While observation is active, replacing a host or changing its boundary ID releases the old subscriptions. A replacement next to the original completion comment can activate without a new comment. Moving a host and its marker within the same container retains the existing view.
- An input keeps its original boundary ID, even before the completion comment arrives. Use fresh control nodes when reusing a host for another record. A retry with the same ID can recover the edit. Changing the ID does not transfer the old control's value to the next record. The client checks ownership again before adopting a field moved by a synchronous callback during a retry. If that callback changes the host boundary ID, the old render stops before it can replace the successor's field. A synchronous retry in a different region keeps its own lifetime. Disposing the old controller leaves a replacement fallback intact. When a sibling callback renames a moved boundary, the client rechecks the previous owner before mounting the replacement. Finalization follows new hosts even when their boundary IDs stay the same. It stops cyclic handoffs and limits repeated host creation to a finite number of passes. A completed host left at that limit can be retried explicitly.
- Fields created in a live region after `finish()` keep their owner, including controls inserted by a compiled `<For>` list, a DOM node or a document fragment. Field tracking continues while any complete region awaits activation. Sibling views inherit the providers in scope when you attached the stream. A retry or error callback that activates a sibling keeps its own providers private.
- If another mount takes over a complete host with the same ID, that region becomes pending again. Release the temporary mount before retrying. Field tracking resumes even if all regions had activated. It includes existing controls in registered hosts and subsequent edits, but cannot reconstruct a composition that occurred while tracking was idle. It stops again after the last successful retry or on disposal. After `finish()`, a pending host that is still detached or renamed when changes are processed is no longer retryable. A takeover never restarts marker discovery.
- Call `finish()` after the last HTML chunk, including on a truncated response. It processes pending markers, stops looking for new markers and returns unresolved IDs in registration order. Calling it from a render error handler also processes the remaining sibling markers. Completed regions can still be retried, including those with an ongoing text composition. Call `dispose()` before replacing or permanently removing the container.
- If an error handler calls `finish()` during activation, the nested call returns a provisional snapshot. If the handler replaces the busy host with another complete host of the same ID, activation gets one follow-up attempt after the original call unwinds. It can include a later sibling that is ready but has yet to run. Use the outer call's result or call `finish()` again after the outer call returns to get the updated list.
- Avoid calling `finish()` from a cleanup callback. A cleanup that replaces a sibling host during finalization can invalidate a region already checked by the outer call. Wait for cleanup and the outer call to return before checking unresolved IDs again.
- Use matching `keyed: true` options for editable lists. A failed claim retains server key markers for retry. This protects matching drafts and selection but does not roll back arbitrary DOM mutations or application side effects. The controller tracks ongoing text composition for committed and smart inputs without replaying events. Use an island for [interaction replay](#replay-interactions-while-loading).

## Reuse a region

The [browser entry](../examples/server/src/boot.ts) observes the host with `activateWhenVisible` from `bingox/island`. The [loaded module](../examples/server/src/activate.tsx) uses the same [quantity component](../examples/server/src/Quantity.tsx) as the server.

```tsx
import { hydrate } from 'bingox/hydrate'
import { Quantity } from './Quantity'

export default function activate(host: Element) {
  return hydrate(() => <Quantity active={true} />, host, {
    onMismatch: ({ kind }) => console.warn('Hydration repair', kind),
  })
}
```

`hydrate(view, host, options)` accepts a host element or selector and returns an idempotent disposer. Mount and hydration share container ownership. Disposing a root removes its listeners, subscriptions and content. A later root can take over the container.

Use `onError` when the application needs structured telemetry for server or hydration failures. The callback receives `{ phase, kind, error, target, difference }`. Server rendering reports `phase: 'server'` with `kind: 'render'` or `kind: 'cleanup'`. Hydration reports `phase: 'hydrate'` with `kind: 'render'` for a thrown view and `kind: 'mismatch'` for each structural repair. A mismatch has no thrown `error`. Inspect its `difference` or keep using `onMismatch` for repair-specific handling. Observer exceptions are ignored so the original rendering failure remains the thrown error.

```ts
const html = renderToString(() => <Page />, {
  onError: ({ phase, kind, error }) => logger.warn('BingoX render failure', { phase, kind, error }),
})
const stop = hydrate(() => <Page />, '#app', {
  onError: ({ kind, difference }) => reportHydration({ kind, difference }),
})
```

- Matching HTML elements are reused in document order. The runtime can split a merged text node, attach dynamic bindings, update attributes, insert missing elements and remove unexpected content. The optional callback reports structural and text repairs with `kind`, `parent`, `actual` and an optional `expected`. Normal attribute updates do not trigger it.
- An edited two-way text field, textarea or checkbox seeds its binding from the live control. A matching field keeps its focus and selection. A replaced control starts fresh. Use stable IDs, names and ordinary input types. Changes to these fields between server output and activation prevent draft reuse, including when they come from reactive expressions. File inputs cannot use `bind:value`.
- By default, the renderer omits row keys. Send the same initial data in the same order on both sides, especially for editable lists. After activation, inserted rows and reorders use the normal key identity contract. Duplicate keys throw.
- By default, keep action buttons disabled until activation. Opt into [interaction replay](#replay-interactions-while-loading) to enable earlier interaction. Views compiled for ordinary DOM creation can create fresh nodes. Enable the hydration transform throughout the subtree you want to reuse.

`island.activate()` starts loading immediately. Repeated calls share the same attempt. `island.ready` resolves to `'active'` or `'disposed'` and rejects on load or mount errors. `island.dispose()` stops observation, prevents late activation and releases a mounted view. Browsers without `IntersectionObserver` start loading immediately.

## Replay interactions while loading

Pass `{ replay: true }` to activate an island on the first eligible interaction or when it enters the viewport, whichever happens first. Start this small observer as soon as the host exists. Nothing can capture events before it runs.

```ts
import { activateWhenVisible } from 'bingox/island'

const host = document.querySelector('#cart')!
const cart = activateWhenVisible(host, () => import('./activate-cart'), { replay: true })
cart.ready.catch(() => {
  host.setAttribute('data-load-failed', 'true')
})
```

For editable server markup, install the observer before users can start composing text. With or without replay it tracks the composition phase on the original control while the import is pending. The loaded module must hydrate synchronously in its default function, using the same BingoX runtime. Committed and smart bindings then wait for confirmation. The observer does not copy the draft. An earlier queued field notification is skipped if the control is still composing when replay starts.

For an editor that should start loading immediately, call `void cart.activate()` after registering the observer. A later standalone `hydrate()` cannot reconstruct composition events it missed. If the observer cannot start early enough, keep the fields disabled until the editor is ready. Use an explicit button type or block native submission while loading if submitting the server form would be unsafe.

The loaded module should export a default function that hydrates the host and returns a disposer. The observer buffers up to the most recent 64 eligible interactions in arrival order, then removes its capture listeners before mounting. After hydration each queued event is dispatched once on its original surviving element. The ready promise settles after dispatch. Disposing, failing to load, or replacing a target during repair discards pending events for that target.

- Use enabled `<button type="button">` controls for replayable actions. Normal links, labels, controls with native activation, form submission and composing input keep their browser behavior. Replay never grants trusted user activation for browser permissions.
- The observer also captures `input` and `change` on inputs, selects and textareas, excluding password and file fields. Replayed field handlers read the current live draft. The buffer stores neither earlier text nor selection snapshots. Use two-way bindings to preserve pre-activation edits.
- Replay creates synthetic DOM events. A click includes its original mouse coordinates, detail and modifier keys. Field notifications are ordinary events. Handlers that require the original event, per-keystroke history or native default actions should load eagerly. Event capture outside the island can observe both the original and the replayed event.
- Each nested island handles its own targets. Repaired or removed targets are never located by their old DOM position. If activation fails, `ready` rejects and that registration stops intercepting interactions. A parent leaves an inner host alone until its last registration ends.

## Match rows when the initial order changes

An inventory editor might receive an updated product list before its client code loads. Enable `keyed` on the server and client so each draft follows its product even if another product appears first.

```tsx
// Server entry
const html = renderToString(() => <Inventory rows={snapshot} />, { keyed: true })

// Browser entry
const dispose = hydrate(() => <Inventory rows={latest} />, '#inventory', { keyed: true })
```

Use a stable, unique public string or number for each `<For by={item => item.id}>` or keyed JSX map. Numeric `1` and string `'1'` are distinct. Symbols have no portable identity, so their rows mount fresh. The streaming equivalent is `renderToStream(sections, signal, { keyed: true })`.

**Treat every serialized key as public.** The option covers every keyed list created inside the render callback. It emits HTML comments with reversible key encodings. Keep secrets and private identifiers out of keys. Preserve comments during HTML minification and use valid nesting.

For direct `<tr>` children of a table, browsers insert a `<tbody>` when parsing the first row. Hydration keeps that body in place and reconnects split list markers without detaching the rows. Use an explicit `<tbody>` for initially empty lists, conditional groups or mixed table sections so each list has a stable parent. Other browser repairs of invalid table markup can move content outside the table and prevent reuse.

Hydration detects intact comments automatically. It matches rows within their list, including nested lists and rows with multiple nodes. Matching controls can retain drafts, focus and selection. Missing rows mount fresh and deleted rows lose their drafts. The runtime clears key metadata after matching. A changed row sequence or malformed markers produce a `list` mismatch report.

Setting `keyed: true` on the client also protects against stripped markers. If the list boundaries survive but the row markers are ambiguous, the runtime recreates only that list. Without reliable boundaries it recreates the remaining siblings inside the nearest marked row or parent element. A dedicated list container limits the extent of this repair.

Run `npm run test:server` to exercise both builds in three engines. Checks include nested asynchronous server components and pre-activation event replay, separate requests, no-script navigation, deferred downloads, element identity, an edited input with a selection, keyed table row moves before and after activation, textarea line endings, a grouped select, local repair and subsequent reactive updates.
