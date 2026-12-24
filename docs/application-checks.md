# Production application checks

Run `npm run test:application` with the locked dependencies and the Playwright browsers installed. For an extended Chromium heap check, run `npm run test:application -- --long`. The script writes `test-results/application.json` with gzip byte counts, browser versions, lifecycle counters and Chromium samples.

## What gets built

The check installs both local npm archives into a temporary directory with a fresh, offline cache. It generates a project with the packaged CLI and copies in the [warehouse fixture](../tests/fixtures/application/main.tsx). The generated router, store and Vite plugin use the standalone runtime from the installed npm archive. The workspace supplies only the locked build tools. TypeScript checks the project and Vite builds it for production.

The entry includes the dashboard, warehouse layout, inventory, routing and shared state. The form helper belongs to the dynamically imported editor. Starting in 1.8 development, the test also checks that the editor's component event, slot and ref implementations stay in that lazy chunk. The entry uses context from the same public `bingox/components` module. Applications keep their existing imports. The test reports the sum of both gzip sizes so a change in where code loads is visible alongside any overall reduction. The test checks Rollup's removed exports for unused core functions, rejects workspace modules in the browser build and allows two JavaScript chunks. The entry budget is 12.5 KiB gzip and the editor budget is 4 KiB gzip. These are fixture budgets including application code, separate from the full core measurement in `npm run size`. The 12.5 KiB budget covers the v1.6 nested router and recovery paths. The browser core remains capped at 4,608 gzip bytes.

## How to read the results

Each browser rejects a guarded route before loading the editor, then completes 30 cycles through the dashboard, inventory and editor. Each cycle reverses 2,048 string-keyed rows in place, changes the layout's context and opens a 129-input form. The checks cover layout identity, scoped slots, component models, exposed methods and persistence of a store update after navigation. The editor should load once.

After every six cycles the check compares mounts with cleanup calls. An editor effect reads a shared signal. Pulsing it after leaving the editor must produce no notification. All three engines must finish with an empty mount point and no uncaught page errors.

Chromium also reports JavaScript heap usage, DOM nodes and event listeners after forced garbage collection on the dashboard. Relative to cycle six, final growth must stay below 2 MiB, 128 nodes and 32 listeners. The extended run increases Chromium to 120 cycles. Review the sample trend for steady growth even within these tolerances. Firefox and WebKit use lifecycle assertions only. This synthetic workload cannot establish a memory bound for every application.

## Concurrent order checks

Run `npm run test:orders` on Node 24 with the three Playwright browsers installed. The [checkout fixture](../tests/fixtures/orders/checkout.tsx) uses the current packaged CLI, installs the four vendor packages, and runs the generated project's type checker and production build. The test uses an ephemeral HTTP port on the loopback interface, a separate SQLite file per engine and synthetic orders. It writes `test-results/orders.json`.

Each pair of clients requests three of the five available units. The service commits one order, then rejects the second with HTTP 409. That customer keeps the form data and changes the quantity to two. The service commits this order but returns HTTP 503 to simulate a lost receipt. The retry must return the original order ID. The test reopens the database and verifies two orders, five units, 5,000 cents and zero remaining stock. Transactions and deduplication are implemented by the test service.

The browser checks also cover guard cancellation, unsaved changes, context updates, two-way bindings, slots, ref methods, recovery from malformed input, keyed list identity, navigation and reload. Run `npm run test:candidate` to include both warehouse and order checks.

## Guarded order editor

Run `npm run test:delivery` to exercise the editors in a [generated project](getting-started.md#create-an-app) using the packaged compiler, runtime and router. Each browser tests client mounting and hydration of server HTML. The [original editor](../examples/order-editor/Orders.tsx) checks account changes and recovery of line items. The [guarded editor](../examples/order-editor/GuardedOrder.tsx) adds a separate navigation scenario for [form state](forms.md#track-form-state) and [draft controls](interactive-state.md#save-or-discard-a-draft).

1. Edit record A and choose **Stay**. Verify the URL, total, note and focus. No request should start.
2. Choose **Save and leave**. Return HTTP 503 and verify the editor keeps the current record and restores focus.
3. Retry, edit the note before the response and accept the earlier payload. The newer edit must remain visible and keep the user on A.
4. Save the newer note and move to B. Discard an edit on B, then use Back and Forward. A keeps its accepted values and B opens without the discarded note.
5. Dispose the application and verify that no session draft remains in the isolated test page.

The guarded test controls responses in the browser so it can inspect request bodies and determine exactly when each save completes. The concurrent order test above exercises a separate HTTP service and database.
