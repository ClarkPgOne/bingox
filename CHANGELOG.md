# Changelog

## BingoX 1.9.0-rc.3

- Enforce the 64 KiB route data limit in UTF-8 bytes in both directions, including escaped characters. Reduce oversized initial data before upgrading.
- Align public installation examples with the 1.8.1 starter and [check draft recovery after a failed storage write](docs/interactive-state.md#verify-storage-fallback).
- Keep discarded text out of later resets and remounts, including nested forms and restores that read other fields first.
- Preserve an unsaved sibling change when a draft reader is displayed through a formatted alias.
- Protect keyed multi-select fields from stale changes during nested events, early hydration listeners and closed shadow roots.
- Preserve row identity when a wrapper forwards `each` through rest props. Keep ordinary components with an `each` prop eligible for stateful hot updates.
- Resolve linked and copied dependencies separately. Track runtime subpaths and shared chunks, and print resolved versions and change reasons with BINGOX_DEBUG_RUNTIME=1.

## BingoX 1.9.0-rc.2

- Keep unsaved sibling edits dirty when a draft adapter shares its storage key and source with another field.
- Ignore a stale multi-select event when a different record takes over before its options arrive.
- Preserve keyed input identity on swaps and removals when `For` is re-exported or assigned to a local alias.

- Refresh Vite after a linked or installed browser entry changes, including local UI replacements at the same version.
- Report cached compiler and icon plugin changes to both connected clients and new tabs. Restart the development process with `npm run dev -- --force` when prompted.

## BingoX 1.9.0-rc.1

This local release candidate freezes feature work. It is not a registry release.

- Keep discarded flat and nested drafts out of later resets and reopened editors.
- Guard keyed model writes when the active record changes during event dispatch.
- Dispose explicit keyed list rows before stale child selectors can read them.
- Reconcile initial inline styles during hydration and check pre-activation edits in the UI integration.
- Verify published 1.8.1 packages, upgrade and roll back both starters, and reject modified dependencies.

## BingoX 1.9.0-dev.2

- Preserve input focus and selection when conditional JSX siblings change inside a component. Direct rendering and hydration update each conditional independently.
- Resolve linked dependency types consistently in the editor and TypeScript projects while honoring in-memory files.

## BingoX 1.9.0-dev.1

- Keep DOM events fired during rendering from subscribing the parent layout to form values. Moving a focused input no longer causes later edits to re-render the surrounding layout.
- Refresh Vite's dependency cache on linked package upgrades and report when a new compiler requires a fresh Vite process.

## BingoX 1.9.0-dev.0

- Keep one runtime across linked starters and packaged UI in Vite. Diagnose duplicate component runtimes during development.
- Add `snapshot` to `@bingox/store` for independent copies of nested reactive data. Warn about direct native cloning of automatic object and array state.

- Preserve the active JSX branch and keyed component rows. Report ambiguous map keys and show traced rebuilds in development.
- Add typed element refs, scoped DOM effects and nested form snapshots with field validation.
- Describe finite prop alternatives, defaults and compatible model listeners in the TypeScript project and language service.

- Connect controlled and uncontrolled components to native fields with `useModel` from `bingox/forms`. Guard dynamic committed text types and cancel pending edits when a record changes.
- Forward known JSX attributes and live component rest props in client, server and hydration builds. Keep ownership of refs, children and bindings explicit.
- Add optional mount callbacks, element transitions and keyed group transitions in `bingox/components`. Apply the same root rule to client mounting, server rendering and hydration.
- Infer native event payloads and HTML or SVG targets in TSX. Keep existing click handlers compatible with MouseEvent.
- Verify the published 1.8.0 runtime and starter before migration, after upgrade and after rollback. Exercise both starter templates and reject dependency conflicts before writing.

## [BingoX 1.8.1](https://github.com/ClarkPgOne/bingox/releases/tag/v1.8.1)

Install `bingox@1.8.1` or create a project with `npm create bingox@1.8.1 my-app`. This patch keeps the public API unchanged.

- After you [discard a restored draft](docs/interactive-state.md#save-or-discard-a-draft), `form.reset()` keeps the accepted text. This also works when the form reads `source.value` directly and uses `reader.value.trim()` for a label that happens to match it.
- When a [keyed list](docs/guide.md) reorders, `For` reads each array entry once per update. The key and the displayed row now use the same value even when an index getter returns a different value on its next read.

For an unmodified 1.8.0 starter, run `npx create-bingox@1.8.1 doctor` and `npx create-bingox@1.8.1 upgrade --dry-run`. Review the [upgrade and rollback guide](docs/migration.md) before applying the changes.

## [BingoX 1.8.0](https://github.com/ClarkPgOne/bingox/releases/tag/v1.8.0)

Create an app with `npm create bingox@1.8.0 my-app` or install the standalone runtime with `npm install bingox@1.8.0`. Keep the runtime and JSX compiler on the same version.

### Recover streamed sections independently

Use [named stream boundaries](docs/server.md#recover-independent-stream-boundaries) to hydrate a completed section while later sections are still loading. Pair `streamBoundary` on the server with `hydrateStream` in the browser. Existing ordered sections keep their markup. Hydration retries preserve matching inputs and avoid transferring edits between records when a host is replaced.

### Cancel route work without disrupting other readers

[Route preloads and cache reads](docs/router.md#route-preloading) accept an optional `AbortSignal`. Cancelling one reader leaves shared work available to the others. Same-URL navigation can refresh data in place. Back navigation restores the scroll position and selection recorded just before an accepted push.

### Keep form edits with their records

- [Form state](docs/forms.md#read-validity-without-a-submit) avoids unnecessary model reads and repeated validity scans on large forms.
- Edits during asynchronous order validation retire obsolete submissions. Input composition follows the original field across selection changes.
- [Draft recovery](docs/interactive-state.md#save-or-discard-a-draft) protects newer sibling edits during discard. When a projection can equal the raw field value, read both through the returned adapter or provide explicit defaults.

### Upgrade existing applications

Read the [upgrade and rollback guide](docs/migration.md) before replacing packages. The [starter CLI](docs/starter-upgrade.md) recognizes the published 1.0.0 through 1.3.0 starters and both 1.7.0 templates. Run `npx create-bingox@1.8.0 doctor` and preview changes with `npx create-bingox@1.8.0 upgrade --dry-run`. Use the manual migration path for 1.4.0 through 1.6.0 or customized layouts.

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
