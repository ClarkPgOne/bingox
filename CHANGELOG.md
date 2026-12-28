# Changelog

## BingoX 1.8.0-rc.13 (local release candidate)

- Preserve the recipient of a text edit through shadow capture, synchronous updates and reactive forwarding. Accept a completed selection before a new composition.
- Reconcile raw and derived values during draft discard. Preserve newer sibling writes regardless of field registration order.
- Capture outgoing field ownership before a streamed region is cleared and before disconnecting its observer.
- Exercise duplicate file notifications, reverts and intentional retries in the development hot update test. The filter is local to the fixture.

## BingoX 1.8.0-rc.12 (local release candidate)

- Keep implicit composition edits with their original record across shadow roots and nested event dispatch. Allow list refreshes that preserve the same record and field.
- Keep sibling edits dirty when a storage key matches another field name. Prevent discarded values from returning during a synchronous remount of the same draft.
- Keep field tracking active while a completed stream region awaits another hydration attempt.

## BingoX 1.8.0-rc.11 (local release candidate)

- Apply successive model writes after composition and keep edits with the displayed record when selection or focus changes during input.
- Restore draft baselines for custom cells, preserve newer acknowledgements during storage removal and avoid recomputing unrelated defaults.
- Keep late controls with their original stream region after `finish()`. Retry a replacement host when a busy activation returns.
- Avoid allocating an unused context slot on list observers. Keep the active-reader shortcut for large forms.

## BingoX 1.8.0-rc.10 (local release candidate)

- Keep late composition edits with the displayed record across window capture and focus changes.
- Preserve later edits to ordinary fields during discard. Keep unrelated computed values cached and prevent a synchronous remount from restoring deleted storage.
- Keep projected list controls with their original stream region. Restore the controller context across manual retries and document the provisional result of a nested `finish()`.
- Check for an active observer before consulting draft defaults on repeated signal reads.

## BingoX 1.8.0-rc.9 (local release candidate)

- Preserve same-digit currency edits when focus moves during input. Keep new edits with the active record after a binding changes.
- Separate conditional draft defaults by field and record. Preserve restored edits and changes made while clearing a sibling.
- Preserve control ownership across stream retries after the last chunk. Finish processing sibling markers before releasing composition tracking.
- Refresh validity when a hidden form without an ID joins a shadow root inside a fieldset.

## BingoX 1.8.0-rc.8 (local release candidate)

- Preserve a pending edit when a separator moves focus before cancellation. Keep committed edits with the original record when the target misses `beforeinput`. Preserve native and currency edits across focus changes.
- Keep restored conditional drafts dirty after repeated mounts and preserve newer edits made during storage cleanup.
- Check ownership between streamed boundary callbacks. Follow replacement hosts during finalization while stopping cyclic handoffs.
- Refresh linked controls when a hidden or boxless form enters a shadow root. Preserve synchronous navigation types when loader metadata is assigned in groups.

## BingoX 1.8.0-rc.7 (local release candidate)

- Preserve accepted form values when discarding drafts. Reconcile conditional fields after resets triggered inside an effect.
- Keep edits on their original record when an outer capture handler moves focus. Retain deletions in delayed bindings.
- Isolate retries between stream regions, preserve a successor's fallback on disposal and check for new boundaries during final hydration.
- Refresh linked controls when an initially isolated form joins a shadow root without a layout box.
- Preserve synchronous navigation types when adding metadata to a loader in separate steps.

## BingoX 1.8.0-rc.6 (local release candidate)

- Preserve the original owner through input capture, blur and focus transfer. Release listeners when a focused input moves between the document and a shadow root.
- Stop stale stream hydration when a synchronous callback changes the host's boundary ID. Keep the incoming field, draft and selection.
- Keep a restored conditional draft dirty when discard remounts it. Detect linked submit controls beside a boxless form during shadow attachment.
- Include possible asynchronous results when a loader's context overload can return data or a promise.

## BingoX 1.8.0-rc.5 (local release candidate)

- Keep an input's text on its original record when a capture handler selects another row during editing. Preserve partial replacements and canceled compositions across committed and delayed bindings.
- Recheck streamed fields at the point of adoption. Release listeners and claim ownership even when controls shadow event methods on a form root.
- Include mounted draft fields that disappear during discard while preserving unrelated fields and newer storage writes.
- Refresh layout observations when detached forms replace controls before entering a shadow root.
- Account for overloaded route and layout loaders and uncertain thenable results in the navigation return type.

## BingoX 1.8.0-rc.4 (local release candidate)

- Preserve draft ownership across stream retries, detached controls, moves from static content and reentrant callbacks. Forms with controls named `matches` or `querySelectorAll` can activate normally.
- Keep composition updates with their original record, including legacy accessors and repeated completion events. Accept new edits after a reset and refresh delayed inputs when replacing selected text.
- Refresh validation for late-mounted shadow forms with a hidden first button. Stop equal-value storage feedback during draft acknowledgement without losing subsequent edits.
- Account for callback-style thenables when inferring whether page or layout navigation may suspend.

## BingoX 1.8.0-rc.3 (local release candidate)

- Keep edits on the original stream boundary even if the host changes identity before the DOM observer runs or the completion marker arrives.
- Preserve a delayed edit across repeated composition events and ignore late input from a previous record after focus returns.
- Refresh external field validity when a form without a layout box joins a shadow root. Keep synchronous follow-up edits when acknowledging a saved draft.
- Release preloaded route data on disposal and check packaged TypeScript consumers with exact optional properties enabled and disabled.

## BingoX 1.8.0-rc.2 (local release candidate)

- Keep streamed controls with their original boundary, preserve replacement markup and retry completion markers after a gap closes.
- Separate input method echoes from new edits, refresh late-mounted form controls in shadow roots and keep storage callbacks from advancing an obsolete save.
- Release removed route refreshes after navigation cancellation. Restore route builder compatibility, account for optional loaders and avoid duplicate notifications during recovery.
- Refuse unverified dependency directories and private packages with no usable version before upgrading a starter.

## BingoX 1.8.0-rc.1 (local release candidate)

- Preserve single-argument preload callbacks, discard unused SSR handoffs and keep newer navigations authoritative during rollback.
- Release cancelled loader and stream state, even when the underlying operation is still pending. Recover replaced stream hosts and retain nested island ownership.
- Protect saved draft baselines against reentrant reads, keep input with its original record and refresh validation for associated controls.
- Flag unverified installed links and mismatched private package names before changing vendor files.

### Earlier 1.8 development changes

- The development CLI recognizes the four vendor directories from the published 1.7.0 starter. Run `doctor` and `upgrade --dry-run` on an application copy before applying the [upgrade](docs/starter-upgrade.md).
- Upgrade checks now catch conflicting installed packages, invalid lockfile identities and incompatible peer ranges hidden by private dependencies.
- Compatibility tests cover the 1.7.0 runtime, default starter and large two-entry starter, including clean installs and rollback.
- Ordered SSR supports [named stream boundaries](docs/server.md#recover-independent-stream-boundaries), optional server fallbacks and independent hydration retries. Plain sections keep their existing markup.
- Stream piping observes initial backpressure and releases the writer after cancellation or producer failure. Nested renders report the original failure once.
- Retrying a failed keyed hydration preserves matching draft identities. Interaction replay respects updated island ownership and disabled controls.
- Cancel a [route preload](docs/router.md#route-preloading) or cache read independently. Shared work continues for the remaining callers and cancelled results cannot replace newer data.
- Navigating to the same URL refreshes layout and page data in place. Accepted pushes capture the latest scroll position and selection for Back, including edits made while a loader was pending.
- The [warehouse build](docs/application-checks.md#what-gets-built) loads editor-specific events, refs and slots with the editor while keeping context in the initial module. Existing `bingox/components` imports work unchanged.
- Text updates share a primitive conversion across direct bindings and projected rows. First string mounts keep their direct insertion path. Route matching classifies exact paths and parameter patterns during setup.
- [Form state](docs/forms.md#read-validity-without-a-submit) can skip JavaScript control scans for valid and invalid forms. Dirty-only subscriptions avoid redundant model reads. Direct native changes remain visible and reading validity does not dispatch validation events.
- Editing an order during product checks releases the obsolete submission and keeps unchanged lookups available. A rejected code stays invalid through blur. An exclusive action that directly returns its own promise reports a recoverable error.
- [Draft recovery](docs/interactive-state.md#save-or-discard-a-draft) preserves follow-up edits after transient storage failures and protects previously unseen drafts written by other tabs.
- Form validity responds to `checked` attribute changes and follows live control state when browsers retain outdated validity selectors after option edits.
- [Large forms](docs/forms.md#compare-forms-on-the-same-page) check form and select validity separately. Error collection limits unrelated matches while preserving the order of internal and external fields, even when controls mask native form properties.
- On browsers with stale form selectors, [select validation](docs/forms.md#measure-a-required-select) now checks live select values and other potentially invalid fields without iterating every control. The benchmark supports internal and externally linked selects.
- [Repeated form edits](docs/forms.md#measure-repeated-edits) recheck a changed field before scanning the model. Programmatic updates to reactive records refresh rendered validity, and unmounting an editor clears stale status in parent views.

## [BingoX 1.7.0](https://github.com/ClarkPgOne/bingox/releases/tag/v1.7.0)

Create an app with `npm create bingox@1.7.0 my-app` or install the standalone runtime with `npm install bingox@1.7.0`.

### Streaming, diagnostics and accessibility

- `pipeToWritable` consumes ordered SSR sections with backpressure, request cancellation and write, close and abort observers while preserving original errors.
- The optional `@bingox/language-service` package combines TypeScript syntax and semantic diagnostics with BingoX compiler diagnostics over an in-memory file set.
- `connectDevtools` can publish bounded versioned snapshots to a transport. Adapter failures stay isolated from application tracing and the built-in Chromium panel remains available.
- Route cache bounds, cancellable lazy loading, route prefetch and navigation-state restoration are covered by the v1.7 compatibility inventory.
- The pinned accessibility audit checks keyboard order, focus retention, accessible names, live and busy states, invalid fields and narrow layouts in Chromium, Firefox and WebKit.

The release passed 975 unit tests, upgrade and rollback checks, delivery checks, long application checks, pinned browser checks and the 4,608-byte core budget. Physical Android and iOS input-method validation remains a separate device task.

## [BingoX 1.6.0](https://github.com/ClarkPgOne/bingox/releases/tag/v1.6.0)

Create an app with `npm create bingox@1.6.0 my-app` or install the standalone runtime with `npm install bingox@1.6.0`.

### Large application foundations

- Route preload requests are deduplicated, cancellable and retryable, with explicit route cache policies.
- Route and module failures expose recovery views and retry callbacks while preserving the last accepted route state.
- SSR and hydration report structured error context without changing the original thrown-error behavior.
- The Vite plugin has typed lifecycle hooks, API version checks and isolated observer failures.
- The optional large starter provides app, route, feature, service, store and shared directories with index and admin entries that share a BingoX runtime chunk.

The release passed 956 tests, pinned Chromium, Firefox and WebKit checks, historical upgrade and rollback checks, delivery checks and the 4,608-byte core budget.


## [BingoX 1.5.0](https://github.com/ClarkPgOne/bingox/releases/tag/v1.5.0)

Create an app with `npm create bingox@1.5.0 my-app` or install the standalone runtime with `npm install bingox@1.5.0`.

### Data loading and hydration

- Route and layout loaders receive query, params, parent data and cancellation signals. Stale loads are discarded and route cache entries can be revalidated.
- SSR loader payloads can be transferred to the client and restored during hydration without a duplicate request.
- Bounded cache helpers provide explicit stale-while-revalidate behavior for opt-in routes.

### Reactive state and tooling

- `readonly`, `toRaw`, `transaction`, `reactiveMap` and `reactiveSet` are available from the stable API.
- Automatic reactive compilation handles destructured reads and emits structured diagnostics through the Vite plugin.
- Android Chrome and iOS Safari emulation covers composition, orientation, viewport and form regression cases.

The release passed 942 tests, pinned Chromium, Firefox and WebKit checks, historical upgrade checks and the 4,608-byte core budget. Physical device keyboard validation remains a separate compatibility task.

## [BingoX 1.4.0](https://github.com/ClarkPgOne/bingox/releases/tag/v1.4.0)

Create an app with `npm create bingox@1.4.0 my-app` or install the standalone runtime with `npm install bingox@1.4.0`. For existing apps, review the [migration and rollback guide](docs/migration.md) before upgrading.

### Drafts and forms

- Draft receipts are revoked when captured fields unmount, a form resets or a newer save starts. Invalidated receipts release their captured snapshots.
- A transient storage read failure no longer drops a follow-up edit. A competing tab's newer value remains authoritative.
- Form state handles controls that shadow native form properties, removed model keys, option changes, select size changes and disabled fieldset legend changes.

### Repeatable orders

- The order editor rechecks codes against the latest accepted order and resolves current row values by stable ID during same-task input, movement and removal.
- Consecutive edits, asynchronous validation, draft recovery and account switching retain their existing cancellation and error handling behavior.

The release was verified with 903 tests, four historical starter generations and pinned Chromium, Firefox and WebKit checks. The public API remains compatible with the 1.x releases.

## BingoX 1.4.0-rc.2

This local candidate keeps the 1.3 public API. The published runtime and starter remain at 1.3.0.

- Draft receipts expire when a captured field unmounts. A temporary storage read failure no longer silently drops an edit made while a save was pending. Invalidated receipts release their saved snapshots.
- Form state handles control names that shadow native form properties, detects removed model keys and refreshes validity after select and fieldset changes.
- The repeatable order editor rechecks codes when the accepted order changes. It uses current row values for consecutive input, move and remove events, and rejects empty orders.

## BingoX 1.4.0-rc.1

This local candidate includes the unpublished 1.3.1 fixes. The [public API](docs/api.md) is unchanged from 1.3.0, which remains the version available on npm.

- [Form state](docs/forms.md#track-form-state) reduces repeated work when reading field status.
- The order editor uses stable row identifiers to associate checks and drafts with individual lines. It uses existing actions for asynchronous validation and cancellation.
- The [starter CLI](docs/starter-upgrade.md) recognizes the verified local 1.3.1 vendor snapshot in addition to the four published baselines. Dependencies must explicitly accept the prerelease version.

## BingoX 1.3.1

This local patch keeps the 1.3 API. See the [build instructions](docs/release.md#building-from-source) and [upgrade guide](docs/migration.md).

- [Drafts](docs/interactive-state.md#save-or-discard-a-draft) resume saving new edits after a discard without reopening the editor.
- [Guarded navigation](docs/router.md#guards-and-redirects) stops when Back or Forward selects another history entry with the same URL. A late approval preserves the forward entry and host state.
- [Starter upgrades](docs/starter-upgrade.md#understand-the-safety-checks) check regular and optional dependency ranges for packages that resolve to the runtime being replaced.
- Workspace detection accounts for overlapping include and exclude patterns. The CLI blocks automatic replacement in workspace members and ambiguous layouts.
- [Form state](docs/forms.md#track-form-state) refreshes validity and errors when required controls enter, leave or switch forms.

## [BingoX 1.3.0](https://github.com/ClarkPgOne/bingox/releases/tag/v1.3.0)

Create an app with `npm create bingox@1.3.0 my-app` or install the standalone runtime with `npm install bingox@1.3.0`. For existing apps, review the [migration and rollback guide](docs/migration.md) before upgrading.

### Editing and saving

- [`createForm`](docs/forms.md) tracks edited fields, validation errors and pending input. After a successful save, accept the submitted snapshot. Reset restores the last accepted values and cancels delayed edits.
- [`useDraft`](docs/interactive-state.md) connects a form to its nearest `Remember` boundary. Acknowledge a save without losing later edits, or discard changes for the active record. Resetting or remounting the form invalidates outstanding save receipts. A late response preserves newer drafts written in another tab.
- Numeric and money fields recheck dependent limits before submission. Delayed writes respect native validation opt-outs. `bind:number` rejects unsafe integers on initial render, hydration and external updates as well as during typing.

### Starter upgrades

- The [starter CLI](docs/starter-upgrade.md) can inspect an existing project with `doctor` and preview replacements with `upgrade --dry-run`. Use `upgrade --apply` after reviewing the plan. The CLI checks local vendor edits, lockfiles, install mode, peer requirements, workspace ownership and package aliases before writing.
- [Upgrade and rollback checks](docs/migration.md#what-the-upgrade-test-covers) cover the 1.0.0, 1.1.0 and 1.2.0 runtimes and starters. To create an app named after a CLI command, use `./doctor` or `./upgrade`.

### Other fixes

- [Guarded navigation](docs/router.md) keeps pending query changes out of browser history until approval. Back and Forward cancel pending changes even when two entries share a hash. A rejected edit preserves the host URL.
- Synchronous [server rendering](docs/server.md) preserves the original rendering error if nested cleanup also fails. Cleanup errors still surface after a successful render.
- [Performance checks](docs/performance-checks.md) use relative fixture names so temporary checkout paths no longer change the scripts under comparison.

## [BingoX 1.2.0](https://github.com/ClarkPgOne/bingox/releases/tag/v1.2.0)

Create an app with `npm create bingox@1.2.0 my-app` or install the standalone runtime with `npm install bingox@1.2.0`. For an existing starter app, [upgrade all four vendor packages together](docs/migration.md). Back up drafts from preview builds before upgrading.

### Interactive state

The [order editor](docs/interactive-state.md#edit-an-order) shows how to combine four new modules.

- [Async actions](docs/interactive-state.md#run-an-action) support cancellation, retries and four concurrency policies. Use `this.isCurrent()` before writing a result after an `await`.
- [Form bindings](docs/interactive-state.md#input-bindings-and-query-parameters) handle numbers, money, custom input codecs and delayed writes. Use `queryParam` to keep a filter in the URL across browser navigation.
- [Draft recovery](docs/interactive-state.md#restore-a-view) restores fields and scroll position when a view returns. Scope drafts by account, record and schema version.
- [Incremental calculations](docs/interactive-state.md#incremental-calculations) track the fields needed for totals, averages, counts and groups. Editing one quantity can update the total without rerunning every line’s calculation.

### Validation and text input

- Numeric and money bindings [check initial and updated values](docs/migration.md#moving-from-rc5) against `min`, `max` and `step`. A change to these constraints triggers validation again.
- Smart inputs block submission during text composition and flush valid pending edits before the save handler runs. [Deferred editors](docs/server.md#replay-interactions-while-loading) can preserve an unfinished composition across hydration when the island observer starts before the first edit.
- Automated checks cover mounting, hydration and touch emulation. [Physical keyboard verification](docs/mobile.md#physical-validation) on Android and iOS remains pending.

### Upgrade and performance checks

- [Upgrade checks](docs/migration.md#what-the-upgrade-test-covers) exercise 1.0.0 and 1.1.0 runtimes and starters in three browser engines, including rollback with linked and copied dependencies.
- [Performance checks](docs/performance-checks.md#compare-production-builds) use pinned browsers, longer batches for fast operations and same-build controls. Reports include medians, paired differences and means. Rebuild old snapshots with the current fixtures before comparing revisions.

## [BingoX 1.1.0](https://github.com/ClarkPgOne/bingox/releases/tag/v1.1.0)

Create a new app with `npm create bingox@1.1.0 my-app` or add the standalone runtime with `npm install bingox@1.1.0`. For an existing starter app, [upgrade all four vendor packages together](docs/migration.md). All 1.0.0 entry points remain available.

### Component communication

- Use [custom two-way bindings](docs/communication.md#models-and-events), typed events, component refs, exposed methods and named slots with `bingox/components`.
- Share state through nested providers with `createContext`. Descendants read plain records and arrays through a read-only view. Providers can accept update requests by supplying a callback. Use [`traceContext`](docs/communication-debug.md) to see which provider a component uses.
- Import [`ErrorBoundary`](docs/errors.md) from `bingox/errors` to isolate a failed client view and let the user retry it. Computed values can recover after a handled error.
- Switch JSX component tags when a prop, context value, signal or reactive record changes. Conditional branches can reopen a saved dynamic view.

### Changes to review when upgrading

- [Simple prop destructuring](docs/communication.md#live-props-and-defaults) now follows parent updates, including aliases and literal defaults. Assign `const initial = props.title` during setup for a snapshot. Set `reactiveProps: false` in the Vite plugin to keep 1.0 behavior while migrating.
- The compiler rejects two-way writes to read-only props and their aliases. Writable signal fields remain editable through `.value`.
- Form bindings commit before JSX event handlers on the same control run, regardless of attribute order. A selected empty option submits an empty string. Single selects stay in sync when options arrive asynchronously.

### Rendering and cleanup

- Keep focus and text selection when reordering keyed rows, including rows with multiple DOM nodes. Reuse unchanged rows on the first swap in a list backed by a `Map`.
- Restore the previous component ref if a keyed replacement fails during setup. Keep the new ref after a successful replacement, even when two instances expose the same handle.
- Stop nested mounts and list construction if the parent unmounts during setup. Release partial rows, late subscriptions and pending lazy consumers. Preserve both the setup error and any error raised during cleanup.
- Release error handlers with their branch and speed up disposal of individual effects in creation order.

### Tooling and verification

- Inspect event, slot, model, context and exposed method usage with the [compiler’s communication metadata](docs/diagnostics.md#communication-metadata).
- Check the [packaged API](docs/api.md) against the 1.0.0 consumer and verify starter upgrades with both linked and copied dependencies. The [application checks](docs/application-checks.md) exercise navigation, cleanup, concurrent orders and receipt retries in three browser engines.

## [BingoX 1.0.0](https://github.com/ClarkPgOne/bingox/releases/tag/v1.0.0)

BingoX 1.0.0 is the first stable release under the new version scheme. It includes a TypeScript UI runtime, a JSX compiler and a Vite starter. Use Node.js 22.18 or newer.

### Highlights

- Write component state with `let` or use explicit signals. The compiler generates targeted DOM updates.
- Render keyed lists and recursive views, bind forms and preserve compatible state during hot updates.
- Build nested routes with asynchronous guards and render asynchronous components on the server with opt-in event replay.
- Use `bingox` for the runtime or `create-bingox` for a project with the compiler, router, store and Vite plugin.

### Create an app

Create a TypeScript app with the [npm starter](https://www.npmjs.com/package/create-bingox/v/1.0.0).

```sh
npm create bingox@1.0.0 my-app
cd my-app
npm install
npm run dev
```

Use `npm install bingox@1.0.0` for the [standalone runtime](https://www.npmjs.com/package/bingox/v/1.0.0). The [release guide](https://github.com/ClarkPgOne/bingox/blob/v1.0.0/docs/release.md#github-release-assets) also covers installing and verifying the GitHub downloads.

### Earlier checkouts

The `v1.0.0` tag now points to BingoX. If your local copy still points to the earlier Bingo build at `5bedd36`, use a fresh checkout. Replace `@bingo/core` imports with `bingox` and regenerate the starter to keep the bundled packages in sync.

See the [release guide](https://github.com/ClarkPgOne/bingox/blob/v1.0.0/docs/release.md) for compatibility notes, performance measurements and known limits.
