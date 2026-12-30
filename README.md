# BingoX 1.9.0-rc.3

[BingoX](https://bingox.tech/) · [Documentation](https://bingox.tech/docs/) · [Playground](https://play.bingox.tech/) · [BingoX UI](https://ui.bingox.tech/) · [Motion](https://motion.bingox.tech/) · [Icons](https://icons.bingox.tech/) · [Admin](https://admin.bingox.tech/)

The project domains are assigned. Public launch is pending.

This checkout contains the [1.9 development build](docs/guide.md#dom-timing-and-transitions). The registry commands below install the stable 1.8.1 release. Use the [local starter](docs/release.md#local-archives) for the new lifecycle and event types.

The [rc.3 fixes](CHANGELOG.md#bingox-190-rc3) cover draft recovery, keyed multi-select events, list forwarding and hot updates.

**Write state with `let`. Update the DOM where the value changes.**

BingoX is a TypeScript UI framework. Its JSX compiler turns components into DOM operations, and each binding tracks the values it reads. The browser runtime has no third-party dependencies.

[Getting started](docs/getting-started.md) · [Components and APIs](docs/guide.md) · [Runtime on npm](https://www.npmjs.com/package/bingox) · [Starter on npm](https://www.npmjs.com/package/create-bingox) · [Release guide](docs/release.md)

**[New in 1.8.1](https://github.com/ClarkPgOne/bingox/releases/tag/v1.8.1)**

- After you [discard a restored draft](docs/interactive-state.md#save-or-discard-a-draft), `form.reset()` keeps the accepted text. This also works when the form reads `source.value` directly and uses `reader.value.trim()` for a label that happens to match it.
- When a [keyed list](docs/guide.md) reorders, `For` reads each array entry once per update. The key and the displayed row now use the same value even when an index getter returns a different value on its next read.

**Also in the 1.8 series**

- [Hydrate a finished section](docs/server.md#recover-independent-stream-boundaries) while the server prepares the rest of an ordered stream. Retry one section without restarting its neighbors.
- [Cancel a route preload](docs/router.md#route-preloading) or a shared cache read without interrupting other callers. With `restoreState`, the router captures scroll and selection just before an accepted push.
- [Edit order lines](docs/forms.md#validate-repeatable-order-lines) while product checks run. The example reuses pending checks for unchanged rows.
- [Recover a draft](docs/interactive-state.md#save-or-discard-a-draft) after a failed storage write. Discarding the in-memory fallback leaves a newer draft from another tab intact.

## Start here

Use Node.js 22.18 or newer with npm. Choose a new lowercase project directory.

```sh
npm create bingox@1.8.1 my-app
cd my-app
npm install
npm run dev
```

Open the URL printed by Vite and click the counter twice. You should see **Clicks: 2** and **Double the count is 4**. The starter includes the runtime, router, store and Vite plugin with the JSX compiler. Commit `vendor/` and `package-lock.json` with your app.

For separate public and admin pages, run `npm create bingox@1.8.1 my-dashboard -- --template large` from the parent directory to create the [large starter](docs/large-projects.md).

To try explicit derived state in the default starter, replace `src/main.tsx` with this component.

```tsx
import { mount, derived } from 'bingox'

function Counter() {
  let count = 0
  const double = derived(() => count * 2)

  return (
    <button onClick={() => count++}>
      {count} × 2 = {double}
    </button>
  )
}

mount(Counter, '#app')
```

Click twice to see **2 × 2 = 4**. Run `npm run build` to check types and create the production bundle in `dist/`. The [getting started guide](docs/getting-started.md) walks through the starter, previewing a build and common setup issues.

### Add the runtime to an existing project

```sh
npm install bingox@1.8.1
```

Use [explicit signals and effects](docs/getting-started.md#install-the-runtime) in plain JavaScript or TypeScript. The [starter](https://www.npmjs.com/package/create-bingox) supplies the Vite plugin for JSX and reactive `let` declarations.

## Save or discard edits

- `createForm` from [`bingox/forms`](docs/forms.md) tracks edited fields, pending input and validation errors. Pair `<form ref={form.ref}>` with named controls. Call `form.validate()` before taking a snapshot.
- Inside a `Remember` boundary, write `const draft = useDraft(form)` from [`bingox/memory`](docs/interactive-state.md). Capture `const accept = draft.beginSave()` before sending data and call `accept()` only after a successful save. Later edits stay dirty. Call `draft.discard()` to restore the last accepted values.

## Interactive state

The runtime and starter include four optional modules. The [order editor](docs/interactive-state.md#edit-an-order) uses them together.

| Task | API |
| --- | --- |
| Keep a stale request from overwriting the current order | Use [`action`](docs/interactive-state.md#run-an-action) with `this.signal` and `this.isCurrent()`. |
| Edit a price and share a search URL | Use [`bind:money`, `bind:number` and `queryParam`](docs/interactive-state.md#input-bindings-and-query-parameters). |
| Restore a draft after leaving the page | Scope [`Remember`](docs/interactive-state.md#restore-a-view) by account, record and schema version. |
| Update totals after a line changes | Use [`sumBy`, `countBy`, `avgBy` and `groupBy`](docs/interactive-state.md#incremental-calculations) with pure selectors. |

## Component communication

- A child can edit a parent’s state with a [custom two-way binding](docs/communication.md#models-and-events). For example, `<Picker bind:value={count} />` passes the current count and an update callback. The child calls `emit('update:value', next)` to request a change.
- Import `createContext`, `createRef` and `Slot` from `bingox/components` to share settings, call a child’s exposed methods and customize named sections. Try the **Props** playground example or follow the [component guide](docs/communication.md).
- Use [`ErrorBoundary`](docs/errors.md) from `bingox/errors` to retry a failed client view while keeping the surrounding UI usable. [Context tracing](docs/communication-debug.md) shows which provider supplies a value.

## Upgrade an existing starter

Save a complete copy of your app, including `vendor/` and the lockfile, and back up important drafts. Stop the dev server. For an unmodified 1.0.0, 1.1.0, 1.2.0, 1.3.0 or 1.7.0 starter, run these two read-only checks from the app directory.

```sh
npx create-bingox@1.8.1 doctor
npx create-bingox@1.8.1 upgrade --dry-run
```

Review the plan and the [starter upgrade guide](docs/starter-upgrade.md) before running `npx create-bingox@1.8.1 upgrade --apply`. Repeat `doctor`, reinstall dependencies in the original npm install mode and test your app. The [upgrade checks](docs/migration.md#what-the-upgrade-test-covers) cover both 1.7.0 starter templates with linked and copied dependencies.

For 1.4.0 through 1.6.0 starters, workspaces, locally edited vendor packages or unknown prereleases, follow the [manual migration steps](docs/migration.md#manual-replacement). The [migration guide](docs/migration.md) also covers runtime-only apps and rollback.

Since 1.1, simple destructured props follow parent updates. Use `const initial = props.title` during setup to keep a snapshot, or set `reactiveProps: false` in the Vite plugin to preserve 1.0 behavior across the app. Form bindings update the model before JSX event handlers on the same control run.

See the [changelog](CHANGELOG.md), [API reference](docs/api.md) and [production application checks](docs/application-checks.md).

## Working with BingoX

| Task | Example |
| --- | --- |
| Local state | Declare `let count = 0` at the top level of a capitalized component function, then write `count++`. |
| Automatic mode | Add [`'use bingox'`](docs/automatic.md) to a component to track local data literals, infer simple calculations and reuse keyed rows in `.map()`. |
| Deep state | Track individual fields with [`reactive`](docs/deep.md), expose a readonly view with `readonly`, unwrap proxies with `toRaw`, or use `mutable` for a whole record. |
| Derived values | Import `derived` from `bingox` and write `const total = derived(() => price * quantity)`. |
| Plain TypeScript | Use `signal(0)`, `computed(() => count.value * 2)` and explicit `.value` reads. |
| Form controls | Use `bind:value` for immediate input, `bind:checked` for checkboxes and [extended bindings](docs/forms.md) for multiple selection and composition. |
| Dense forms | New starters include [automatic offscreen layout](docs/form-grid.md#automatic-layout-for-large-forms) for large plain forms. Import `bingox/dense.css` in existing apps. |
| Routing | Use [nested layouts](docs/router.md#nested-layouts) with relative child routes. Await navigation when a guard or loader can return a promise. |
| Lists | Reassign the array and supply a unique key with `<For each={items} by={item => item.id}>`. |
| Host frameworks | [Embed a compiled component](docs/embedding.md) in HTML, React or Vue and update its props in place. |
| Transactions | Group synchronous writes with [`transaction`](docs/api.md#choosing-an-entry) from `bingox/transaction` and commit once. |
| Collections | Opt into [`reactiveMap` and `reactiveSet`](docs/deep.md#optional-map-and-set-collections) for key and iteration tracking. |
| Background work | Use [`scheduleFrames`](docs/frame.md) from `bingox/frame` to split a loop over animation frames. |
| DOM reads | Call `await nextTick()` after writing state. |
| Cleanup | Register `onCleanup(fn)` inside components or effects. Call the disposer returned by `mount` to unmount a root. |

Read the [component and API guide](docs/guide.md), [compiler diagnostics and component metadata](docs/diagnostics.md), [architecture notes](docs/architecture.md) and [roadmap](docs/roadmap.md).

## Run the playground

Check out the release tag to run the 1.8.1 playground. The workspace uses pnpm for installation and npm for scripts.

```sh
git clone --branch v1.8.1 https://github.com/ClarkPgOne/bingox.git
cd bingox
npx pnpm@11.25.0 install --frozen-lockfile
npm run dev
```

Open the local URL printed by Vite. Try the counter, form binding, todo list and [shopping cart](examples/playground/src/demos/Cart.tsx). Click the counter or change a cart quantity in development to [trace state writes and calculations](docs/debug.md) alongside DOM changes. The optional [BingoX DevTools panel](docs/devtools.md) lets you inspect the inputs of a calculation. Switch between the JSX and the generated code to see which DOM nodes change. Open `/grid.html` for the [1,000-field form and optional grid layout](docs/form-grid.md). Edit [Counter.tsx](examples/playground/src/demos/Counter.tsx) to try live reload.

Open **Admin** at `#/admin` for the [Paper Trail demo](examples/playground/src/admin/Admin.tsx). Edit inventory, place an order, then cancel it to see the reserved stock return. The demo stores data in this tab's session. **Reset demo** restores the sample records.

Run `npm run dev:server` for the [server-rendered product page](docs/server.md). It streams HTML, supports navigation with JavaScript disabled and hydrates the calculator when it scrolls into view. Run `npm run build:server` and `npm run preview:server` for a local preview of the bundled app.

The playground includes [cross-browser measurements](docs/browser-performance.md), [component trees, deep state, large forms and retention tests](docs/complex-performance.md), and [keyed list benchmarks](docs/performance.md). You can also run a quick detached-DOM comparison in your browser.

## Create a standalone application

From an installed checkout, use the local starter to test changes to BingoX itself. For a new app using the published starter, follow [Start here](#start-here).

```sh
npm run create:app -- ../my-bingox-app
cd ../my-bingox-app
npm install
npm run dev
```

The local starter copies the workspace packages into `vendor/`. Later framework edits do not automatically update that copy. Try the [order editor](docs/interactive-state.md) in `src/main.tsx`. The [release guide](docs/release.md) explains how to install from local tarballs and the [upgrade guide](docs/migration.md) covers existing apps and rollback.

## Repository layout

| Path | Contents |
| --- | --- |
| [core](packages/core/src/index.ts) | Public API and lazy components |
| [reactivity](packages/reactivity/src/index.ts) | Signals, computed values, scopes and effects |
| [scheduler](packages/scheduler/src/index.ts) | Batched jobs, deduplication and cycle detection |
| [runtime-dom](packages/runtime-dom/src/index.ts) | DOM bindings, component mounting, template cloning and keyed lists |
| [compiler](packages/compiler/src/index.ts) | Babel transforms for state, scope analysis and JSX |
| [vite-plugin](packages/vite-plugin/src/index.ts) | Vite integration and compiled source inspection |
| [language-service](packages/language-service/src/index.ts) | Optional in-memory TypeScript and BingoX diagnostics for editor integrations |
| [store](packages/store/src/index.ts) | Field, record, readonly and optional collection subscriptions |
| [router](packages/router/src/index.ts) | [Hash and History routes, nested layouts, async guards and server matching](docs/router.md) |
| [create-bingox](packages/create-bingox/index.mjs) | Standalone TypeScript and Vite starter |
| [playground](examples/playground/src/main.tsx) | Interactive examples built with BingoX |
| [server example](examples/server/dev.mjs) | Request-time HTML and deferred interaction |
| [benchmarks](benchmarks) | Browser comparisons, adapters and sample data |
| [tests](tests) | Unit and integration tests |

## Development and verification

Run the following scripts from the repository root. Build the [documentation site](docs/site.md) with `npm run build:site` and serve it with `npm run preview:site`. See [llms.txt](llms.txt) for a compact guide to the APIs and compiler rules.

| Command | Purpose |
| --- | --- |
| `npm run test:candidate` | Run the full release checks, including offline installation, upgrades and the extended application workload. |
| `npm run test:upgrade` | Upgrade and restore published 1.0.0, 1.1.0, 1.2.0, 1.3.0 and 1.7.0 apps with linked and copied dependencies in three browsers. Use `-- --from=1.7.0` to run only the latest baseline. |
| `npm run test:application` | Check production bundles, a lazy route and lifecycle cleanup in a warehouse app. |
| `npm run test:orders` | On Node.js 24, check concurrent orders, inventory conflicts and receipt retries with HTTP, SQLite and three browsers. |
| `npm run verify:api` | Check the packed exports and TypeScript declarations against the reference tables. |
| `npm run verify:release` | Verify matching versions and checksums after building the npm and delivery archives. |
| `npm run test:npm` | Build and install `bingox` and `create-bingox` in an empty offline environment. Verify the starter, runtime and TypeScript declarations. |
| `npm run test:regressions` | Run update recovery, dynamic component, select and context checks in Chromium, Firefox and WebKit. |
| `npm run build:delivery` | Build the versioned archive with the installer, packages, documentation, static example and developer tools. |
| `npm run test:delivery` | Build the distribution and verify the installer, generated app, site, editor snippets and browser examples. |
| `npm run test:release` | Install local runtime archives and generate an app outside the workspace. |
| `npm run test:site` | Build the documentation and test links, mobile widths and the embedded playground. |
| `npm run test:static` | Check [static generation](docs/static.md) and links without JavaScript. |
| `npm run test:interactions` | Check the [interactive state APIs](docs/interactive-state.md) in three browsers. Cover form state, saves, draft recovery, totals, hydration and guarded query navigation. |
| `npm run test:accessibility` | Audit keyboard order, focus retention, accessible names, live and busy states, invalid fields and mobile overflow in the three pinned browsers. |
| `npm run test:forms` | Exercise multiple selections and synthetic composition in three engines. |
| `npm run bench:tree:local` | Check 270 new documents without replacing the historical tree report. |
| `npm run dev` | Build the workspace packages and start the playground. |
| `npm run dev:lib` | Watch package sources in a second terminal. Restart Vite after compiler or plugin changes. |
| `npm run build:lib` | Generate ESM packages, declarations and source maps. |
| `npm run build` / `npm run preview` | Build or preview the production playground. |
| `npm run typecheck` / `npm test` | Check TypeScript or run Vitest. |
| `npm run size` | Check all public core exports for external dependencies. Fail above 4.5 KiB gzip. |
| `npm run test:router` | Exercise async guards, layout reuse, Back and Forward in hash and history modes in Chromium, Firefox and WebKit. |
| `npm run test:hot` | Check imported components, state, focus, selection and cleanup across live edits and verify the production bundle. |
| `npm run test:debug` | Check the counter and deep cart traces in the browser. |
| `npm run build:devtools` | Build the unpacked Chromium extension into `tools/devtools/dist`. |
| `npm run test:grid` | Check the 1,000-field example and reactive validation in the production build. |
| `npm run bench:forms` | [Measure form updates](docs/forms.md#measure-form-updates) with 50 or 1,000 controls, including repeated edits and validation work. |
| `npm run bench:form-grid` | Compare the default and opt-in grid layouts for native JavaScript and BingoX. |
| `npm run test:touch` | Run [touch emulation](docs/mobile.md) in Chromium and WebKit across portrait, landscape and compact viewports. |
| `npm run bench:form-frames` | Measure and verify six rounds of 1,000-field form updates in Firefox and WebKit. |
| `npm run test:devtools` | Exercise the panel against the development playground with a simulated DevTools transport. |
| `npm run test:extension` | Load the extension in a temporary [full Chromium profile](docs/devtools.md) and check live cart updates. |
| `npm run test:server` | Check both server builds, navigation without scripts and delayed hydration across three browser engines. |
| `npm run test:browser` | Exercise the production UI at desktop and mobile widths. Screenshots go in `test-results/`. |
| `npm run bench` | Refresh the production list benchmark. |
| `npm run bench:setup` | Time local component calls and single-signal effect creation in three browsers without DOM allocation. |
| `npm run verify:setup` | Recompute setup medians for both builds from the alternating trials. |
| `npm run bench:subscriptions` | Measure retained JS heap for 10,000 live proxy subscriptions under Node with forced collection. |
| `npm run bench:edits` | [Measure repeated edits](docs/list-edits.md) to one mounted 10,000-row list with numeric and string keys in Chrome. Add `-- --long` for 48 trials per case. |
| `npm run bench:readers` | Measure the retained heap of 10,000 signals with one, two or three effects per signal before and after updates. Writes to `test-results/signal-readers.json`. |
| `npm run bench:cache` | Compare retained heap after the first subscription and two more reads of every deep record. Add `-- --fresh` to use a new process for each sample. Both modes write separate files under `test-results/`. |
| `npm run verify:subscriptions` | Check retained heap medians for each subscription pattern. |
| `npm run bench:tree` | Repeat cold mounts in 270 new documents, balancing all six orders of the two builds and native JS. |
| `npm run verify:tree` | Verify the rotation, measurements, medians and ratios. |
| `npm run bench:inputs` | Compare settled form input and first proxy subscriptions over 12 paired rounds. |
| `npm run bench:webkit-input` | Balance build order and filling versus clearing over 24 paired WebKit rounds. |
| `npm run verify:webkit-input` | Check both phases, order balance and per-pair input medians. |
| `npm run verify:inputs` | Recompute paired input and initialization medians from the recorded samples. |
| `npm run bench:templates` | Compare first and warm mounts of 1,000 inventory cards with three local components and two live fields each. |
| `npm run bench:deep-updates` | Rotate three BingoX builds through a longer 50-record update test. |
| `npm run bench:runtime` | Compare BingoX and native JS using the full tree, list and browser workloads. Replaces local samples in `test-results/bench` and `test-results/browsers`. The browser report and the five-way comparison share the same output path. |
| `npm run report:runtime` | Check the local tree and list samples, then regenerate the two-way browser report from validated trials. |
| `npm run bench:performance -- --baseline=path.json` | [Compare two production builds](docs/performance-checks.md) alongside a same-build control. See medians, paired differences and means in `test-results/performance.md`. |
| `npm run bench:playground` | Measure cart quantity changes, inventory filtering and validation in the 1,000-field grid. |
| `npm run verify:v1.1` | Recalculate the [archived Bingo browser comparison](benchmarks/results/v1.1.0/report.md) from the archived trials. |
| `npm run bench:current` | Compare BingoX with native JS, React, Vue and Solid in all three browsers. Verify the fresh samples and save a local report in `test-results/browsers/report.md`. The archived results stay intact. |
| `npm run report:current` | Recalculate and validate the local five-way report from its raw samples. A quick run or incomplete set is rejected. |
| `npm run bench:browsers` | Run all three engines. Append `-- --quick` for a smoke test or `-- --resume` to continue a matching run. |
| `npm run bench:branches` | Rotate the six implementations across three browsers while replacing nested subtrees. |
| `npm run verify:branches` | Validate structural edit samples, trial orders and medians. |
| `npm run bench:frames:local` | Repeat the full Firefox frame study without replacing the archived data. Writes a verified `test-results/browsers/frame-jitter.md`. |
| `npm run bench:frames` | Repeat the loaded Firefox tree test in six balanced orders and preserve all frame intervals. |
| `npm run verify:frames` | Recompute per-round FPS, slow frames and work times from the Firefox raw samples. |
| `npm run bench:firefox-form` | Repeat every Firefox form case after the main run and save the second set separately. |
| `npm run bench:firefox-tree` | Repeat all Firefox component tree cases without replacing the first run. |
| `npm run verify:optimizations` | Check the three-build deep update comparison and template clone measurements. |
| `npm run verify:browsers` | Recalculate browser summaries from the raw samples. |
| `npm run bench:complex` | Refresh the complex workload and long-running memory report. |
| `npm run test:retention` | Check disposed callbacks and replaced branches under forced garbage collection. |
| `npm run bench:quick` | Exercise the list adapters without overwriting the published data. |
| `npm run test:frames` | Verify progressive updates, cleanup and cancellation on all three browser engines. |
| `npm run verify:english` | Check source, docs and example files for Chinese text or locale tags. |
| `npm run check` | Run type, unit, retention, size, browser data, build and UI checks. |

Install the test browsers with `pnpm exec playwright install chromium firefox webkit`. Run `node scripts/pinned-browsers.mjs` to check the locked versions. UI tests default to Playwright Chromium. Run `BINGO_TEST_ENGINE=firefox npm run test:browser` or `BINGO_TEST_ENGINE=webkit npm run test:browser` for the other engines. Use `--browser=chrome` with [paired performance checks](docs/performance-checks.md) to diagnose an installed Chrome separately. Renderer RSS sampling currently requires macOS. Each report has its own baseline and data files.

## Scope

Signals are shallow by default. Component setup runs once per mount and JSX requires explicit attributes. See the [prop migration notes](docs/communication.md#live-props-and-defaults) for the change to destructuring in v1.1. Hot updates preserve compatible direct instances, keyed rows and uniquely identifiable nested branches. Server rendering supports [asynchronous children](docs/server.md#nest-asynchronous-server-components) in document order and [opt-in event replay](docs/server.md#replay-interactions-while-loading) during deferred activation. Hydration can use public keys to match reordered initial rows. The [roadmap](docs/roadmap.md) tracks performance goals, device coverage and remaining limitations.

## Contributing

To propose changes, fork the repository and open a pull request against `main`. [@ClarkPgOne](https://github.com/ClarkPgOne) reviews contributions and merges accepted changes. The [contribution guide](CONTRIBUTING.md) covers local checks and the review process. For suspected vulnerabilities, follow the [security policy](SECURITY.md).

## License

BingoX is available under the [MIT License](LICENSE). Keep the copyright and permission notices with copies or substantial portions of the software.
