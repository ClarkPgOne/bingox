# BingoX roadmap

Start with the [2.0 development plan](#20-development-plan). The [1.9.0 release](release.md) helps component authors forward live props, bind form fields and coordinate DOM updates. The [1.8.0 release](#180-release) adds independent recovery for ordered streams, cancellation for shared route requests and more reliable editing in large forms. The [release guide](release.md) covers installation, compatibility and measured performance.

| Milestone | Available                                                                                                                                                                                                                                                                                                                                                                                                                                    | Remaining work                                                                                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.1–0.2   | Signals, computed values, cleanup, direct DOM, events, two-way input template slots, [optional dense form layout](form-grid.md), conditional content and keyed lists.                                                                                                                                                                                                                                                                        | Verify [multiple selection and composition](forms.md) with physical keyboards and extend accessibility checks.                                                            |
| 0.3       | JSX and TSX, local state, automatic array views, searches and explicit signal calculations, [automatic mode](automatic.md), static templates and selected component optimizations.                                                                                                                                                                                                                                                           | Extend inference only where semantics and diagnostics are clear.                                                                                                          |
| 0.4       | Vite, a portable TypeScript starter and [hot updates](guide.md#5-hot-updates) that preserve compatible state, focus and selection across local and imported JSX components, including siblings with unique literal keys.                                                                                                                                                                                                                     | Keyed rows and recursive descendants now use scoped identities. Ambiguous, duplicate or missing keys can prevent restoration.                                             |
| 0.5       | Runtime size checks, retention tests, [three-engine benchmarks](browser-performance.md) and [mobile touch emulation](mobile.md).                                                                                                                                                                                                                                                                                                             | Meet both native timing targets consistently and validate on physical mobile devices.                                                                                     |
| 0.6       | [Hash and History routing, nested layouts, asynchronous guards, redirects](router.md), store, lazy components and a [working inventory and order demo](../examples/playground/src/admin/Admin.tsx).                                                                                                                                                                                                                                          | Test additional history traversal patterns. The demo uses tab storage.                                                                                                    |
| 0.7       | [Ordered streaming, hydration with opt-in public row keys, implicit table bodies, extended form bindings, nested asynchronous children, deferred activation and opt-in interaction replay](server.md), plus [static page generation](static.md).                                                                                                                                                                                             | Test mixed table sections. Out-of-order streaming patches remain open.                                                                                                    |
| 1.0       | [Nested state tracing](debug.md), an [experimental Chromium DevTools panel with per-connection filters](devtools.md), [HTML, React and Vue integration](embedding.md), [diagnostics and component metadata](diagnostics.md). Recursive JSX optimizations, keyed list reconciliation, nested routing, asynchronous navigation guards, improved hot updates, server interaction replay and [paired performance checks](performance-checks.md). | Expand host and browser coverage, investigate recursive tree setup costs and test WebKit form layout under continuous input.                                              |
| 1.1       | [Component communication](communication.md), reactive destructuring, typed model pairs and events, nested context, public handles, refs, scoped slots, [context tracing](communication-debug.md), [client error boundaries](errors.md) and [communication metadata](diagnostics.md#communication-metadata).                                                                                                                                  | Extend [upgrade coverage](migration.md) to more applications and repeat the [application checks](application-checks.md) on physical devices.                              |
| 1.2       | [Interactive state](interactive-state.md) covers asynchronous actions, number and money bindings, draft restoration and incremental totals. Performance reports include paired timings and same-build controls.                                                                                                                                                                                                                              | Complete the [physical keyboard checks](mobile.md#physical-validation) on Android Chrome and iOS Safari. Continue monitoring short measurements with same-build controls. |
| 1.3       | [Form state](forms.md), [scoped draft controls](interactive-state.md), guarded query edits and [starter upgrades](starter-upgrade.md).                                                                                                                                                                                                                                                                                                       | Repeat the [release checks](#release-checks) on future builds and complete the device checklist.                                                                          |

## 2.0 development plan

**Goal.** A developer can install a component library, render an order page on the server, edit it before hydration, use an animation, navigate away and return without losing work. The same project must survive an upgrade and a rollback. Use the [1.9.0 release](https://github.com/ClarkPgOne/bingox/releases/tag/v1.9.0) as the baseline. The phases below are proposed work. P0 items block the candidate. P1 items can move to a later release if they miss their checks.

### What the three applications show

| Consumer | Evidence from the 30 December 2026 review | Owner and first action |
| --- | --- | --- |
| Admin 0.3.0 | With 1.9.0 installed, a failed session draft write displayed a warning. Choosing to keep the local draft and leaving restored quantity 2 after editing it to 7. Normal writes restored 7 in all three engines. | Admin must guard the leave decision immediately. The editor writes to storage directly. BingoX should separately expose the persistence outcome of its own draft mechanism. |
| UI 0.5.2-dev.8.6 | In a two-field pre-activation test the UI adapter retained both edits for an `id` record and only the first for `sku` or `key`. Swapping records correctly suppressed stale edits. The browser package also requires a DOM when rendering components. | UI should migrate off private dependency fields. BingoX should test public record identity and actual server packages. |
| Motion 0.22.0 and Motion Public 0.12.2 | Both projects use 1.8.0 and copy the grid helper. The full gallery also copies the selection helper. The published 1.9.0 `bingox/frame` exports only `scheduleFrames`. Upgrading the four starter dependencies leaves the copies in place. | Verify the optional helpers independently before migrating the galleries. Keep a control build with the historical copies. |

### Phase 1. Protect current users and establish the upgrade baseline (P0)

- Fix the Admin leave dialog in its own repository. Confirm the latest revision was written before allowing the user to leave with a local draft. On failure, stay in the editor and allow retry, server save or explicit discard. Check a failed first write and a failed overwrite, then reload and verify the exact row values.
- Add both published 1.9.0 archives, integrity records, API and consumer fixtures to the [upgrade matrix](starter-upgrade.md). Test default and large starters, linked and copied dependencies, preview, apply, repeat apply and rollback. Verify unchanged files on refusal.
- Qualify the development CLI's local archive checks with the actual UI tarball. Reject mismatched locks, edited vendor files, duplicate runtimes and unsupported peers. Document a reviewed migration for prerelease projects and libraries with only some starter packages. Keep their existing files intact.
- Pin an immutable UI build and its real peer range for each supported framework version. Retain the 0.1.0 and 0.5.2-dev.0.7 controls. Test a candidate that explicitly supports 2.0 before switching any consumer. Exercise one shared runtime in development, hot reload and production.

### Phase 2. Make edit ownership and draft durability explicit (P0)

- Start with the existing [component model key](forms.md#component-models). Test two edits before hydration, equal-text row switches, reorder, remove, composition, delayed input, reset and parent rejection. For a stable identity, submit each edit exactly once. A replacement record receives none. Cover both shared and per-row callbacks.
- Specify omitted, explicitly undefined, empty and false values. The framework treats an own `value` property as controlled. The current UI adapter treats undefined as local. Preserve legacy behavior through an adapter and supply a migration example before changing defaults.
- In optional `bingox/memory`, distinguish a memory-only fallback, a successful storage write, a peer conflict and a failed attempt. Keep [server acceptance](interactive-state.md#save-or-discard-a-draft) separate. An older completion cannot mark later edits safe to leave. Test reload, quota exhaustion, account changes and concurrent tabs.

### Phase 3. Establish a component package contract (P0)

- Classify every [public entry point](api.md) as supported, optional or deprecated. Give each proposed removal a replacement, a tested before-and-after example and a rollback path. Keep internal fields out of published types.
- Define supported compiler, runtime, plugin and declaration combinations. Publish a compatibility table and a small library fixture with client, server and hydration entry points, subpath imports, styles and an external runtime peer. Verify both type resolution and runtime identity from packed files.
- Use one actual UI archive to render Button, Input, Select, Space, Badge and Card in Node without a DOM. Hydrate the delivered HTML in Chromium, Firefox and WebKit. Verify locale, real icons, focus, early edits and listener disposal. Preserve the server tag restrictions and provide a tested icon representation.
- Keep the [source-level server fixture](server.md#hydrate-a-component-library) as a separate check. The package test must run without source recompilation, mock icons or peer rewrites. Retain the metadata baseline of 119 catalog entries, 122 exports, 44 value models and 7 named models across the compiler and language service.

### Phase 4. Validate optional scheduling against Motion (P1)

- Isolate invalid measurements within a shared frame. A healthy neighboring grid must still publish its range. Specify whether a disposed controller can bind again. If it can, restore padding and height even at the same scroll offset.
- Once the optional exports pass review, run the public gallery from the installed package with the copied helpers removed. Check filtering, scrolling, resize, hidden and reduced-motion states, cancellation before mount and repeated disposal. Account for outstanding callbacks, observers and rendering resources. Keep scene policy and GPU management in Motion.
- Keep the full gallery in a separate release check. Record the exact catalog and dependency digests. Run an exported animation in the UI order page and check that it starts once after hydration and stops on removal.

### Phase 5. Validate order navigation and data freshness (P1)

- Exercise the [router](router.md) with an order detail, filtered list and summary. Prototype application-declared invalidation groups over exact cache keys. One accepted mutation refreshes those three views without flushing unrelated accounts. Ignore late replies and preserve list focus and scroll.
- Connect the existing guard cancellation signal to the Admin leave dialog. Test two rapid navigations, closing a tab during save, editing while a request is pending and recovery after rejection. Keep authorization, version policy and command idempotency in Admin.
- Evaluate opt-in typed paths, parameters and loader results with negative TypeScript fixtures. Reject a misspelled route or missing ID for typed callers. Preserve string navigation and the existing parent-first loader order. Measure an independent loader before considering an opt-in parallel path.

### Phase 6. Decide the major version and qualify the release

1. Evaluate the need for a major release at the end of phase 1 and revisit it before the freeze. Ship compatible fixes on the 1.x line as they become ready. Before accepting any breaking change, record the affected 1.9 code, benefit, compatible alternative, migration, rollback and results from an independent consumer. If the existing contracts suffice, continue with 1.x.
2. On each change run public consumer fixtures and the pinned UI matrix. Before release run the full UI archive, both Motion distributions and linked and installed Admin. Record project revisions, local changes, package digests and browser versions. Repeat the full order journey on clean installs.
3. Keep the workspace and installed core at **4,608 bytes gzip or less**. The 1.9.0 installed core measured 4,595 bytes. Track optional modules separately. Use [paired browser comparisons](performance-checks.md) with same-version controls for trees, keyed swaps, form input and grid scrolling. Repeat long mount, navigation, hydration and disposal runs, including Shadow DOM. Investigate retained nodes, listeners or pending work.
4. Finish with real Android Chrome and iOS Safari keyboard and selection checks, rotation, focus recovery and manual screen-reader testing. Record untested combinations explicitly. Freeze scope for the release candidate and require passing CI, migration and rollback evidence.

Keep general-purpose UI widgets, a native renderer, a reactive core rewrite and out-of-order stream delivery outside this plan.

## 1.9 plan for component authors

**Goal.** A wrapper should forward live attributes, edit a parent-owned value and initialize a DOM library without duplicating browser event handling. Keep the default runtime small. Use BingoX UI and BingoX Motion as independent consumers.

### Starting point

The 1.9.0 upgrade matrix includes 1.8.0 and 1.8.1. The observations below describe the starting point before phase 1, using a snapshot of 95 UI components.

| Area | Observed behavior | Next decision |
| --- | --- | --- |
| Forwarding | Native and component spreads fail with `BINGO_SPREAD`. Destructuring with rest also snapshots the named fields. | Treat rest and spread as one feature. Test a parent update after mount. |
| Forms | Parent [component bindings](communication.md) work. The UI Input emits twice after a simulated composition followed by input. A refused update can leave Input, Checkbox or Switch submitting a value the parent never accepted. | Fix UI handlers independently. Give wrapper authors a way to reuse [native bindings](forms.md). Keep the passing late-option Select case. |
| DOM | A draft transition rejects a fragment during mount but can silently skip the leave hook after hydration. | Require the same single-element rule on both paths. |
| Tooling | The compiler discovers all 95 components. It describes 63 prop lists, returns null for 32 controlled unions and infers no models from these callback-based components. | Preserve the existing flat result and add optional branch information. |
| Packaging | An explicit server build renders Button and Input. Select reads the document for its locale. With a supplied locale, the server rejects its SVG path. Motion also pins an older UI archive under the same version. | Pin exact inputs and test distinct client and server builds. Keep the server tag restrictions in place. |

### Delivery order

#### Phase 1 · Protect compatibility and finish the lifecycle draft (P0)

The [1.9.0 release](release.md) includes these changes. See the [lifecycle guide](guide.md#dom-timing-and-transitions), [API inventory](api.md) and [upgrade matrix](migration.md#what-the-upgrade-test-covers).

- Record the published 1.8.0 archive digests, restore the 1.8 API table and put draft additions in a separate 1.9 inventory. Exercise default and large starter upgrades, linked and copied installs, conflicts and rollback.
- Keep refs early. Define `onMounted` relative to insertion, hydration and `nextTick`. Test detached targets, async resolution, early disposal, branch changes, HMR and server rendering.
- A live owner runs setup once and releases its cleanup once. Reject unsupported transition roots consistently, including single-element fragments.
- Verify event payloads and typed `currentTarget` for composition, pointer, keyboard and animation events. Preserve existing click handlers.

#### Phase 2 · Forward JSX attributes (P0)

The 1.9 compiler supports [known attribute keys and live component rest props](communication.md#forwarding-jsx-attributes). Run `npm run test:forwarding` to check the wrapper in three engines.

- Start with statically known keys and component rest parameters. Keep ordinary JSX on its existing path. Preserve live reads for named and remaining props. Evaluate sources in order.
- Later values win, including class, style and events. Keep class and style composition explicit. Remove obsolete attributes and handlers when ownership changes.
- Cover `aria-*`, `data-*`, boolean properties, SVG and removed keys. Reject ambiguous `key`, `ref`, children and binding ownership, including collisions between a spread value and a binding.
- Preserve inline-event diagnostics and server escaping. Test Button wrapping in client, server and hydration builds. Check that changing a forwarded label or handler leaves component-owned loading and disabled states intact.
- Keep unsupported dynamic shapes diagnostic until their behavior is defined.

#### Phase 3 · Bridge component models to forms (P0)

- Keep [parent models](communication.md) and read-only props intact. Use the [writable adapter](forms.md#component-models) in `bingox/forms`. Cover controlled and uncontrolled initialization, reset, accepted, transformed and refused edits.
- After a refused write, the visible control and FormData must agree with the parent by the next flush. Do not disturb active composition or apply late writes to a replacement record.
- Reuse committed text handling and require exactly one update for composition end followed by input. Restrict dynamic committed input types to supported text controls. Keep incompatible types and competing writes diagnostic.
- Run `npm run test:model` for Input, Checkbox, Switch and late-loading Select in all three engines. Check mounting, hydration and edits before activation.

#### Editor identity and submission checks (P0)

- Run `npm run test:identity` in three engines. Preserve drafts, focus, selection and the active component when a guard remains true or a keyed sibling disappears. Replace an explicitly rekeyed conditional editor once and clean up removed owners.
- Check refused and transformed values against submitted FormData. Simulate composition followed by an input echo and require one proposal. Repeat against the independently packaged UI. Keep physical mobile input checks separate.

#### Phase 4 · Describe real component APIs (P1)

- Use the TypeScript project to report union alternatives, conditional requirements, event argument types and statically known defaults. Recognize compatible value and update pairs without requiring an explicit emit.
- Distinguish inferred and declared models. Exclude ordinary change handlers and incompatible pairs. Keep legacy consumers working. Target 95 usable descriptions and 32 verified value model relationships on the pinned UI snapshot.
- Check compiler and language-service agreement.

The [metadata gate](../scripts/check-ui-metadata.mjs) now runs with `npm run test:ui`. The pinned UI has 95 descriptions, 32 value models, six other models and 27 known defaults. Newer catalogs are checked against their own declarations and can include additional exports.

#### Phase 5 · Test overlays and package boundaries (P1)

- Keep native dialog and popover behavior where it works. Evaluate an optional Portal only for cases requiring another DOM host. Verify owner context, inherited styles, focus return, target replacement, cleanup and hydration.
- Provide an explicit server entry, a deterministic locale and an SSR-safe icon fallback. Render Button, Input and Select in Node without a document, then hydrate and interact without duplicate listeners.
- Keep broad library packaging standards for a later major release.

The [UI server fixture](server.md#hydrate-a-component-library) exercises source builds, native overlays and an optional [host relocation example](../examples/server/src/Portal.tsx). It verifies matching markup and live controls across the three browser engines. The example adds no runtime export. A separately published UI server entry remains outside this source-level check.

#### Phase 6 · Freeze and validate

Use these checks to investigate regressions in 1.9.0. Check draft discard across reset and remount, keyed field ownership during synchronous dispatch, parent list disposal before stale reads, pre-activation UI edits, the initial style claim and the 1.8.1 upgrade path. Keep physical keyboard and manual screen reader checks separate from browser automation.

- Run a small consumer suite on each change and the full pinned UI and Motion builds before release. Rebuild with matching compiler and runtime versions. Use an exact UI tarball digest for Motion.
- Include all 918 localized UI examples and 3,750 standalone Motion examples from this snapshot. Keep consumer code and dependencies outside the default runtime.

### Release criteria

- Complete the three P0 phases before expanding scope. Defer optional experiments that miss their acceptance checks. Do not remove stable 1.8 APIs or publish an incomplete optional entry.
- Enforce **4,608 bytes gzip** for both workspace and clean installed core builds. Track optional modules and application chunks separately. Compare component trees, keyed swaps, form edits and wrapper updates with paired samples and same-version controls in Chromium, Firefox and WebKit.
- Repeat mount, hydration, disposal, Shadow DOM moves and overlay target changes. Check retained nodes, listeners and pending work. Run historical consumers, upgrade and rollback, the production starter and both development and main CI before release.
- Keep [open 1.8 work](#open-work-after-180) visible. Triage reproducible data loss separately from feature work. Leave physical IME and screen-reader checks until the final validation stage and record any untested cases explicitly.

## 1.8.0 release

BingoX 1.8.0 keeps ordinary ordered streams and zero-argument route callbacks compatible with 1.7.0. The [upgrade matrix](migration.md#what-the-upgrade-test-covers) covers the 1.7.0 runtime and both starter templates, linked and copied installs, dependency conflicts and rollback.

- **Streaming.** [Named boundaries](server.md#recover-independent-stream-boundaries) can recover from a failed render and hydrate while later data is still pending. The checks cover slow sinks, cancellation, truncated responses, retries and ownership of edited fields.
- **Routing.** Callers can [cancel a preload](router.md#cancel-a-preload) or a [shared cache read](router.md#shared-cache-reads) independently. Reopening the current page refreshes data in place. The router saves the latest selection and scroll position before an accepted push.
- **Forms and drafts.** [Committed text](forms.md#committed-text) stays with its original record through focus and selection changes. The [order editor](forms.md#validate-repeatable-order-lines) lets users resubmit after editing a line during a product check. [Draft recovery](interactive-state.md#save-or-discard-a-draft) preserves newer edits when another tab has updated the same key.
- **Application size.** The [production application check](application-checks.md#what-gets-built) verifies that the dashboard can use context while the editor loads its component events, slots and refs on demand. The full browser core budget remains 4,608 bytes gzip.
- **Measurement.** The [form benchmarks](forms.md#measure-form-updates) compare [repeated edits](forms.md#measure-repeated-edits), validation alongside [unrelated controls](forms.md#compare-forms-on-the-same-page) and [required selects](forms.md#measure-a-required-select) inside and outside the form. Paired runs include same-build controls.

### Open work after 1.8.0

- Investigate inferred defaults when a form reads both raw and transformed draft values, editor replacement inside a field setter and stream finalization during cleanup.
- Continue paired measurements of short and sustained WebKit form edits. The 1.5× native mount target remains a research goal.
- Complete [physical keyboard checks](mobile.md#physical-validation) on Android Chrome and iOS Safari and manual screen-reader review. These checks remain pending.
- Out-of-order streaming patches remain deferred.

## 1.7.0 release

BingoX 1.7.0 keeps the 1.6 runtime surface and adds bounded server stream delivery, an optional TypeScript language-service package, versioned DevTools transport snapshots and a pinned cross-browser accessibility audit. Route cache, cancellable loading, prefetch and navigation recovery remain available from the 1.6 foundation.

### v1.7 acceptance results

- SSR stream piping reports write, close and abort events while preserving backpressure and original errors.
- The optional language service combines TypeScript and BingoX diagnostics without entering the browser runtime bundle.
- DevTools transport snapshots are versioned, bounded and isolated from application tracing failures.
- The accessibility audit passed pinned Chromium, Firefox and WebKit checks for keyboard order, focus retention, ARIA state and narrow layouts.
- The full CI run passed 975 unit tests, upgrade and rollback checks, delivery checks, long application checks and the 4,608-byte core budget.

## 1.6.0 release

BingoX 1.6.0 provides the framework foundations needed by larger applications while preserving the 1.5 public API. It adds route preload and cache controls, route and module recovery views, structured SSR and hydration error reporting, typed Vite plugin lifecycle hooks and an optional large-project starter with shared runtime chunks.

### v1.6 acceptance results

- Route preload deduplication, cancellation, retry and cache behavior passed regression tests.
- Route error recovery, asynchronous component retry, SSR error context and hydration diagnostics passed regression tests.
- Vite plugin lifecycle ordering, API compatibility checks and observer isolation passed regression tests.
- The large starter passed offline installation, type checking, two-entry builds and shared runtime chunk checks.
- The full suite passed 956 tests, three pinned browser engines, historical upgrade and rollback checks, delivery checks and retention checks.
- The core remained at 4,607 bytes gzip against the 4,608-byte limit.

## 1.5.0 release

**Finish an edit safely, even when the form or route changes.** A customer should be able to discard an order draft, start over, edit line items, wait for a server check and navigate back without losing work. Keep the existing synchronous form API and the small core. The [stable release](release.md) uses the existing public API. [1.5.0](https://www.npmjs.com/package/bingox/v/1.5.0) was the published baseline for this milestone.

### 1.3.1 fixes included in 1.5.0

The 1.3.1 fixes address the five 1.3.0 failures below without changing public APIs. Their regression tests run against the 1.5.0 release baseline.

| Case                                                                   | Observed behavior                                                                                                                                               | Acceptance test                                                                                                                                                                                                          |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P0 · [Draft persistence](interactive-state.md#save-or-discard-a-draft) | Edit, discard, type a different note and reload without unmounting. The note reverts to its initial value in both session and local storage.                    | Preserve subscriptions during discard. The second edit survives reload, the discarded value stays absent and a stale receipt cannot overwrite another tab. Include ordinary reset and reopening as controls.             |
| P0 · [Navigation](router.md#guards-and-redirects)                      | Two history entries have the same URL. Back during a guarded programmatic navigation lets the old approval truncate Forward.                                    | Abort the superseded guard, resolve the old navigation to `false` and preserve both host states. Cover history and hash modes, delayed hash events and pending query edits.                                              |
| P0 · [Upgrade checks](starter-upgrade.md#understand-the-safety-checks) | A linked widget can require exactly 1.2.0 through a regular or optional dependency. The CLI accepts an upgrade that leaves the widget using an invalid runtime. | Resolve the dependency that the widget actually uses. Reject incompatible targets before writing. Keep compatible ranges working. Check both install modes, nested copies, lockfile integrity and `npm ls bingox --all`. |
| P1 · Workspace detection                                               | With overlapping include, exclude and re-include patterns, the CLI can treat a workspace member as a standalone starter.                                        | Compare membership with npm on real fixture directories. Refuse ambiguous cases. Verify that inspection, preview and blocked application leave every project file unchanged.                                             |
| P1 · [Dynamic form state](forms.md#track-form-state)                   | Adding or removing a required field can leave a Save button out of sync with native validity.                                                                   | Update the rendered validity, errors and disabled state when controls enter, leave or change form ownership. Include external controls and both rendering modes. Avoid page-wide rescans.                                |

### Stage 1. Protect existing applications

The suite checks all four published releases in both installation modes. The [starter checks](starter-upgrade.md) also recognize the 1.3.1 vendor snapshot included in 1.5.0.

- The upgrade suite pins the public 1.3.0 runtime and starter archives and compiles a typed consumer of `createForm` and `useDraft`. The 1.5.0 patch is the published baseline after registry verification.
- Prove upgrade, rollback and clean installation for every published stable baseline since 1.0.0. Exercise linked and copied packages, both prop modes, user-modified files and interrupted writes. Keep the [manual migration](migration.md#manual-replacement) available for custom apps.
- Establish a form benchmark before changing the implementation. In a 1,000-control form, one edit with readers for dirty state, validity, pending input, errors and edited names caused ten reads of `form.elements` across two effect runs in each engine. Measure end-to-end input latency separately from this work count.

### Stage 2. Validate changing fields

The [repeatable order example](forms.md#validate-repeatable-order-lines) now covers this workflow with the existing optional modules.

- Demonstrate asynchronous field validation using [actions](interactive-state.md#run-an-action) and [form state](forms.md). Use a product code lookup in the order editor. Expose any reusable helper through an optional entry only if the example needs it.
- Keep input composition, remote checks and saving independently observable. A slow reply for an old value or account must never change the current field. Cancel on reset, discard, row removal and disposal. Test offline errors, retry, rapid edits and a submit during validation.
- Preserve synchronous `validate()` and existing `pending` semantics. Save the exact validated snapshot once. A later edit remains dirty. A keyboard confirmation must not submit a stale value.

### Stage 3. Edit repeatable rows

The example keeps an ordered list of IDs in the submitted snapshot. [Form measurements](forms.md#measure-form-updates) cover plain and mixed controls.

Use stable row IDs for field errors, draft values and outstanding checks in a multi-line order. Exercise insertion, deletion, reorder, duplicate labels, account switching, recovery and save retry. A moved row keeps focus and its own error. A deleted row releases its subscriptions. Start with a documented composition of the existing APIs before proposing a new field collection API.

Compare one edit in 50 and 1,000 controls with the Stage 1 baseline. Measure model reads, control scans, median and p95 latency to the next animation frame and retained memory after removal. Share work across status readers only where all readers still see current native validity.

### Stage 4. Qualify the release

The 1.5.0 release passed GitHub CI and publication checks. Physical device evidence remains a separate compatibility track.

- Run the packaged editor on Chromium, Firefox and WebKit with client rendering and hydration. Include the [device checklist](mobile.md#physical-validation) for Android Chrome and iOS Safari. Record real device results separately from touch simulation.
- Keep both core builds within 4,608 gzip bytes. Measure optional entry points separately. Compare all 18 pinned [performance scenarios](performance-checks.md) against 1.3.0 and the latest patch with same-version controls. Investigate conflicting estimates before changing runtime code.
- Run the [release checks](#release-checks), inspect migration and rollback instructions, then verify CI and both installation archives on the exact release revision. Keep the 1.5× native mount target as a separate research goal.

## 1.5 release

BingoX 1.5 focuses on application-level data flow while preserving the 1.5.0 runtime, compiler and starter APIs. The release moves route data loading, server data handoff and portable cache behavior into explicit opt-in modules. Rendering performance and the 4,608-byte core budget remain release gates.

### Released baseline

The released 1.5.0 includes the opt-in route loader contract. `route` and `layout` loaders receive params, query, an abort signal and parent results. Superseded and disposed loads are canceled, stale results are discarded, and loader failures preserve the last accepted route. The second stage adds a bounded, escaped loader payload for the first client navigation and an adapter-neutral in-memory cache with stale-while-revalidate fallback. These changes are included in the published 1.5.0 package.

### Phase 1 · Baseline and compatibility

- Refresh the roadmap, mobile checklist and interactive-state examples for the published 1.5.0 baseline.
- Keep the 1.0.0 through 1.5.0 upgrade matrix, linked and copied installs, both prop modes and all three pinned browser engines.
- Add route disposal, SSR abort, hydration mismatch and long-session memory fixtures before adding new runtime behavior.
- Keep physical Android Chrome and iOS Safari checks marked pending until real hardware evidence exists.

### Phase 2 · Route data loading

- Add an opt-in route loader contract with params, query, an AbortSignal, loading state, retry and route-level errors.
- Cancel superseded loads when navigation changes, a route is disposed or a newer request replaces the same key.
- Share the loader contract between nested routes, client navigation and server rendering without exposing request-only values to the browser.
- Test duplicate navigation, stale responses, nested dependencies and recovery after an offline failure.

### Phase 3 · SSR data handoff and portable revalidation

- Serialize approved loader results into a request-scoped hydration payload with escaping and size limits.
- Reuse that payload during hydration so the first client render does not repeat completed requests.
- Add an adapter-neutral cache interface with time-based revalidation, stale-while-revalidate behavior, explicit invalidation and stale-content fallback after a failed refresh.
- Keep cache storage and deployment integration outside the core package. Verify Node and static-host adapters separately.

### Phase 4 · Reactive state semantics

- The optional `bingox/transaction` entry provides nested synchronous transactions, one outer commit, synchronous reads and normal microtask recovery after callback failures. Continue evaluating a root export only if it fits the core budget.
- `@bingox/store` now provides deeply readonly views through `readonly` and proxy unwrapping through `toRaw`. A readonly view of a reactive source stays connected to source updates, while a view of raw data remains detached.
- `reactiveMap` and `reactiveSet` are opt-in collection adapters outside the core entry. They track key, membership and iteration reads, reuse wrappers, and release key dependencies after their readers stop.

### Phase 5 · Compiler and tooling

- Automatic mode now infers pure expression-bodied array calculations with simple object and array destructuring, including nested aliases. Defaults, rest elements, computed patterns, blocks and custom calls remain setup-time fallbacks.
- Compiler failures expose JSON-safe diagnostics through `toDiagnostic`, and the Vite plugin can forward them with `onDiagnostic` before Vite formats the error.
- Keep arbitrary dynamic attribute shapes outside the supported forwarding contract.
- Continue improving starter workspace detection, HMR recovery warnings and DevTools ownership and performance inspection.

### v1.5 acceptance results

- Core gzip remains at or below 4,608 bytes.
- Existing v1.5.0 tests, upgrade and rollback fixtures, three-browser checks and retention checks remain green.
- New loader, SSR handoff and cache tests cover cancellation, stale data, disposal and failed refresh.
- The 1.5 release records the unresolved 1.5× native mount research target as future performance work. Any performance change must include paired samples and a memory result.

## 1.7 implementation history

BingoX 1.7 keeps the stable 1.6 runtime surface and starts with route-level controls that remain outside the browser core budget. The first phase shipped in 1.7.0.

### Phase 1 · Route cache, cancellable loading and navigation recovery

- `createRouteCache` accepts an optional `maxEntries` bound with least-recently-used eviction and an `onEvent` observer. The default remains unlimited and observer failures are isolated from cache behavior.
- The optional `bingox/lazy` entry exposes `cancellableLazy`. Its loader receives an `AbortSignal`, shared consumers reuse one request and the last consumer leaving the tree aborts an unfinished request. The existing root `lazy` API remains unchanged.
- `Router.prefetch(url)` aliases explicit route preload. `prefetch: true` starts internal preload work on pointer intent or keyboard focus while ignoring external, download and non-self links.
- `restoreState` is an opt-in router setting for window scroll, focused controls and text selection ranges when history entries are revisited.

### Phase 1 acceptance

- Route cache, preload, navigation recovery and cancellable loader regression tests pass alongside the existing suite.
- The root production bundle remains at or below 4,608 bytes gzip.
- Default routing and root `lazy` behavior remain unchanged when the new options are omitted.
- The optional entry, router declarations and starter package inventories are checked by offline package verification.

### Later 1.7 work

The second phase adds bounded SSR delivery and an optional TypeScript language-service package. The next phase adds portable DevTools transports and a browser-level accessibility audit. Out-of-order streaming patches and physical Android Chrome or iOS Safari evidence remain later investigations.

### Phase 2 · Stream delivery and editor diagnostics

- `pipeToWritable` consumes server sections one at a time, waits for `WritableStream` backpressure and aborts the source and destination on request cancellation.
- `@bingox/language-service` creates a TypeScript language service over an in-memory file set and supports incremental `updateFile` calls.
- `getDiagnostics` combines TypeScript syntax and semantic diagnostics with `toDiagnostic` results from the BingoX compiler.
- The package and server helper stay optional and have no effect on the core browser bundle or stable runtime entry points.

### Phase 3 · Portable diagnostics and accessibility audit

- `connectDevtools` can publish bounded versioned snapshots to an optional transport while preserving the built-in page hook. Adapter failures are isolated from tracing.
- `npm run test:accessibility` runs the playground and large-form audit in pinned Chromium, Firefox and WebKit. It checks keyboard order, focus retention, accessible names, live and busy states, invalid fields and narrow viewport overflow.
- The audit remains an automation check. Screen-reader review, physical keyboard behavior and Android Chrome or iOS Safari input-method evidence still require human testing on real devices.

### Remaining 1.7 investigations

- Out-of-order streaming patches need a separate hydration protocol and recovery model. They remain deferred until ordered delivery has a compatibility design.
- Physical mobile keyboard and input-method validation remains pending until Android and iOS devices are available.

## 1.6 implementation history

BingoX 1.6 focuses on framework foundations for large applications. The release keeps the 1.5 public API stable, keeps optional capabilities outside the core entry where possible and does not include an official UI component library.

### Phase 1 · Route loading and code splitting

- Add route-level preload and deduplicate concurrent preload requests.
- Preserve the existing `bingox.lazy` behavior for route modules and share resolved modules with navigation.
- Allow route cache policies and preload hooks to be configured per route.
- Cancel obsolete preloads and make failed preloads retryable.

The first phase shipped in v1.6.0. It keeps explicit preload hooks and does not infer dynamic imports from route declarations.

### Phase 2 · Error isolation and recovery

- Add route and module error boundaries with retry and local recovery.
- Preserve accepted route state after a failed loader or asynchronous component.
- Keep SSR and hydration failures observable with structured error context.

The second phase shipped in v1.6.0. Loader failures can render a route-local recovery view and retry the failed navigation. Lazy module failures expose a retry callback, while server rendering and hydration report structured error context without changing thrown-error semantics.

### Phase 3 · Stable plugin contracts

- Publish typed Vite plugin options, diagnostics, transform hooks and plugin context.
- Define lifecycle ordering, API version checks and exception isolation.
- Keep plugin extensions in `@bingox/vite-plugin` and preserve default transforms.

The third phase shipped in v1.6.0. Lifecycle hooks run in start, transform and end order, observer failures are isolated, and `expectedApiVersion` rejects incompatible integrations before compilation.

### Phase 4 · Large application starter

- Add an optional large-project template with app, routes, features, components, services, stores and shared modules.
- Keep the default starter unchanged.
- Verify clean installation, type checking, route modules, multi-entry builds and shared local vendor versions.

The fourth phase shipped in v1.6.0. The large starter now builds `index.html` and `admin.html` with a shared BingoX runtime chunk and validates matching local vendor versions offline.

### v1.6 acceptance gates

- Preserve v1.5 consumer and upgrade tests.
- Keep the core gzip budget at or below 4,608 bytes.
- Run route cancellation, preload deduplication, error recovery and long-session memory tests.
- Run Chromium, Firefox and WebKit checks for client rendering, SSR and hydration.
- Require paired performance samples for route changes and keep sustained regressions out of the release.

### Deferred beyond 1.6

Out-of-order streaming patches, a new renderer, full TypeScript language-service integration, Firefox and WebKit DevTools adapters, and automatic proxying of every built-in collection remain later investigations.

## 1.3 release scope

[BingoX 1.3.0](release.md) combines four fixes for 1.2 applications with an editing workflow. The following checks cover upgrading an order editor, saving or discarding a draft and navigating back without losing accepted state.

### First, correct the 1.2 behavior

Keep a regression test for each correction. The first three were reproduced with the packaged 1.2.0 starter in Chromium, Firefox and WebKit.

| Priority | Case                                                                                                                                                    | Acceptance test                                                                                                                                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0       | A debounced limit changes from 10 to 5 while quantity is 9. Enter and `requestSubmit()` can reach the save handler before the quantity becomes invalid. | Settle pending writes and dependent validity for the submitting form before a handler sees values. Test both field orders, number and money, mount and hydration. Invalid submissions make zero calls. A corrected submission makes one. Include button clicks and a second independent form. |
| P0       | `bind:number` rejects the typed integer `9007199254740992` but accepts it on initial render or external assignment.                                     | Apply the same safe-integer rule on each path, including hydration. Cover positive and negative limits and recovery to valid decimals.                                                                                                                                                        |
| P0       | An asynchronous query guard is pending when the user goes Back. Forward can then show the unapproved query.                                             | Preserve the accepted URL, fragment, host history state and visible field across Back, Forward, rejection, supersession and disposal. Test both hash and history routing.                                                                                                                     |
| P1       | Synchronous server rendering can report only the cleanup error when rendering also fails.                                                               | Preserve the primary failure consistently with the asynchronous renderer. Run cleanup once and surface a cleanup-only failure.                                                                                                                                                                |

### Phase 1. Protect existing applications

- **Upgrade baselines.** The [upgrade checks](migration.md#what-the-upgrade-test-covers) pin published runtime and starter archives for 1.0.0, 1.1.0 and 1.2.0. Compile and run a 1.2 consumer using actions, forms, memory and compute before upgrade, after upgrade and after rollback. Cover both npm installation modes, both prop modes and all three browsers.
- **Repeatable benchmarks.** The performance harness passes fixture-relative filenames to the compiler. Check that two builds under different temporary directories, including a parent named `src` and Windows-style paths, produce identical benchmark scripts. Preserve real application draft keys. Keep the existing [performance thresholds](performance-checks.md).
- **Device evidence.** Run the five [mobile input cases](mobile.md#physical-validation) on Android Chrome and iOS Safari for both mount and hydration. Record the OS, browser, keyboard, language, build and outcome. Track results for both platforms in the device checklist.

### Phase 2. Complete the editing workflow

The optional `bingox/forms` and `bingox/memory` modules support the guarded order example in `examples/order-editor/GuardedOrder.tsx`. The original [order editor](../examples/order-editor/Orders.tsx) remains available for existing consumers.

1. **Form state.** Use `createForm` to track edited fields, validation errors and pending changes. Support resetting to the last accepted values. Test incomplete numbers, delayed writes and composition. After reset, the displayed values, model, totals and next submitted payload must agree.
2. **Save and discard.** Create `const draft = useDraft(form)` at setup. Call `draft.beginSave()` before sending a request and acknowledge the submitted values on success. Let the user discard a draft for the active account, record and schema version. A delayed write or unmount must never recreate a discarded draft. A late save must not erase newer edits. Exercise memory, session and local storage.
3. **Navigation.** Connect unsaved changes to existing asynchronous guards. Test staying, saving before leaving, discarding, a failed save and a retry. Switching records must preserve the correct draft and focus. Run the workflow in both the client and hydrated starter.

### Phase 3. Make starter upgrades predictable

The [target CLI](starter-upgrade.md) checks a project with `doctor` and previews replacements with `upgrade --dry-run`. It checks versions, runtime duplication, local vendor edits, lockfile entries and the npm install mode. Both checks must leave project files unchanged. Verify that `upgrade --apply` preserves app code and custom settings, stops on local conflicts and restores the originals after a simulated failure. Keep the [manual procedure](migration.md#upgrade-a-starter-project) for custom layouts.

### Phase 4. Qualify the release

Run the [release checks](#release-checks) on the exact revision being released. Keep the full core within 4,608 gzip bytes. The 1.2.0 workspace measured 4,593 bytes, leaving 15 bytes. Measure optional entry points separately. Compare with 1.2.0 across all 18 scenarios using the pinned engines and same-version controls. Repeat the packaged order flow, retention checks and clean install from both tarballs. Document unresolved risks, migration and rollback before promotion.

Defer additional renderers, out-of-order streaming and a full editor language service. Keep the 1.5× native mount target as a separate research goal.

## Release checks

Run these checks against the candidate before considering promotion. See the [release guide](release.md) for installation and the [upgrade guide](migration.md) for existing apps.

### P0. Protect existing applications

1. **Recover recursive first mount.** BingoX 1.2 inserts tracked strings directly on first use and recognizes DOM nodes before checking other child types. The draft hook lives in the provider frame. Keep both the workspace and distribution core within 4,608 bytes gzip and retain disposal, receiver, context and error recovery checks.
2. **Make regressions reproducible.** [Paired performance checks](performance-checks.md#chromium-first-mount-investigation) now use locked Playwright browsers. Compare the 1,024-leaf tree with 1.0.0 for recovery and with 1.1.0 for regressions. Target a median within 3% of 1.0.0 in two independent 48-pair runs on the same host. Review Linux CI samples separately. Keep all 18 performance checks and the separate 1.5× native research goal.
3. **Protect existing consumers.** The [upgrade matrix](migration.md#what-the-upgrade-test-covers) covers the 1.0, 1.1 and 1.2 runtimes and starters, linked and copied dependencies, and both prop modes. Keep internal helpers out of the public root API.

### P1. Interactive state

| Work                 | Public API                                                                                  | Acceptance check                                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Save and cancel   | `bingox/async`, button actions                                                              | Exercise exclusive, latest, queue and parallel requests. Check duplicate submission, rejection, retry and disposal. A stale response must never overwrite a newer record.                                            |
| 2. Edit and navigate | `bingox/forms`, `createForm`, numeric and money bindings, codecs, debounce and `queryParam` | Test IME composition, invalid drafts, blur and submit, hydration, hash and history navigation, and rejected guards. A delayed write must stay with its original record.                                              |
| 3. Restore drafts    | `bingox/memory`, `Remember`, `remember` and `useDraft`                                      | Isolate accounts, records and schema versions. Test expiry, corrupt input, unavailable storage and scroll restoration. Keep secrets out of storage and URLs. Avoid adding draft lookups to ordinary signal creation. |
| 4. Recompute totals  | `bingox/compute`, `sumBy`, `countBy`, `avgBy` and `groupBy`                                 | Compare 10,000 rows with a full recomputation after edits, moves, duplicate contributions and removal. Include empty and fractional inputs. Verify removed rows release subscriptions.                               |

Run `npm run test:interactions` for the editor and navigation checks. The [packaged order editor](../examples/order-editor/Orders.tsx) adds a full order lifecycle to `npm run test:delivery`, including server rendering and hydration in the generated app.

### P2. Verify the packaged release

- **Exercise the whole editor.** Create a project with the packed CLI, edit an order, start a save, switch accounts, navigate back, recover a draft and retry. Check server rendering and hydration, keyboard focus, totals, pending state, cross-account isolation and cleanup. Run in Chromium, Firefox and WebKit. Repeat the [application checks](application-checks.md) for long sessions and retained memory.
- **Verify the upgrade and distribution.** Build both public packages, install from tarballs and repeat the upgrade matrix. Measure the optional entries separately. Verify the offline distribution, generated site, examples, API table and migration notes against the shipped contents. Exercise the packaged Quote playground as well as the workspace version.
- **Review a release candidate.** Run `npm run test:candidate` and review CI on the same revision. Record outstanding timing changes and failed attempts. Keep the published release unchanged until final approval. Multi-platform renderers remain outside this plan.

## Performance evidence

The core has a 4,608-byte gzip limit. The [sustained edit benchmark](list-edits.md) complements first-update and mount measurements. Verify the default form and [automatic large-form layout](form-grid.md#automatic-layout-for-large-forms) separately.

See the [archived browser measurements](release.md#measurements) for the earlier Bingo build at `5331c59`. The historical [10,000-row test](performance.md) took 1.59× native DOM creation time with sequential keys against a 1.3× target. Recorded [tree mount times](browser-performance.md#first-mount-versus-the-15-target) were 1.99× in Chrome, 2.48× in Firefox and 2.00× in WebKit against 1.5×. These reports describe their recorded builds. Use `npm run bench:current` to generate a separate five-way comparison in `test-results/browsers/report.md`. This command keeps the archived measurements and the playground snapshot intact. Use paired trials before attributing a difference to a particular change. Run `npm run bench:form-frames` for six balanced trials each of the Firefox and WebKit form workload. The reports go to `test-results/browsers/form-frames-firefox.md` and `test-results/browsers/form-frames-webkit.md`. Browser interaction checks verify behavior and data consistency independently of those timing goals.

## Check a change

Run `npm run test:delivery` to verify the distributable packages and applications, `npm run check` for the main suite, then `npm run test:devtools`, `npm run test:debug`, `npm run test:frames`, `npm run test:hot` and `npm run test:server` for the extension panel, update trace, frame scheduler, live starter edits and server example. Run `npm run test:touch` for portrait and landscape form interactions and `npm run test:grid` for the large form. The README lists the Firefox and WebKit playground commands. With the full Playwright Chromium build, run `npm run test:extension` to verify the installed panel in an isolated profile.
