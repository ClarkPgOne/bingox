# Large application starter

The `large` starter provides a framework-oriented layout for applications that grow across routes, features and shared services. It contains BingoX runtime packages and a Vite compiler configuration. It does not include a UI component library.

## Create the starter

Pass `--template large` to create a BingoX 1.9.0 app with two entry points.

```sh
npm create bingox@1.9.0 my-app -- --template large
cd my-app
npm install
npm run dev
```

From a prepared [v1.9.0 checkout](https://github.com/ClarkPgOne/bingox/tree/v1.9.0), you can also run the CLI directly.

```sh
node packages/create-bingox/index.mjs my-app --template large
```

Omit the template option for the [single-file starter](getting-started.md#create-an-app).

```sh
npm create bingox@1.9.0 my-app
```

## Directory layout

```text
src/
├── app/                 application shells and providers
├── routes/              route modules and route views
├── features/            business capabilities grouped by feature
├── components/          local reusable components
├── services/            network and platform integrations
├── stores/              shared reactive state
└── shared/              framework-neutral helpers and constants
```

`src/main.tsx` mounts `app/App.tsx`. The generated app also includes `admin.html`, which mounts the shared dashboard entry from `src/entries/admin.tsx`. The Vite configuration emits both HTML entries and places imports from BingoX packages in a shared `bingox-runtime` chunk. The generated app keeps the runtime, router, store and Vite plugin in `vendor/`, with matching versions and local file dependencies. Add route modules or additional entries without changing the framework runtime.

## Project rules

- Keep feature state close to the feature that owns it.
- Put cross-feature state in `stores/` and stateless helpers in `shared/`.
- Keep network and browser APIs behind `services/`.
- Import route data and view components from `routes/` instead of reaching across feature internals.
- Keep all four `vendor/` packages on one BingoX version.
- Run `npm run build` and `npm run typecheck` before a release. Confirm both `dist/index.html` and `dist/admin.html` exist after a multi-entry build.

The starter is an architectural baseline. Add application-specific authentication, error reporting, access control and observability at the app boundary.

## Sharing a runtime with a component library

A provider and its consumer must use the same runtime instance. Matching versions alone cannot ensure that. Declare `bingox` as a peer in a component library and externalize `bingox` and its subpaths when bundling the library.

In 1.9 the Vite plugin adds `bingox` to `resolve.dedupe` and excludes `bingox`, `@bingox/ui`, `@bingox/router` and `@bingox/store` from dependency optimization. It preserves other entries and discovery. This handles a linked starter next to an installed ESM component package. A different ESM library that imports the runtime may need its own exclusion. An already embedded copy in a published bundle requires a library rebuild.

For older starters keep the following options alongside the existing plugin. Restart the development server with `npm run dev -- --force` after switching dependency layouts.

```ts
resolve: { dedupe: ['bingox'] },
optimizeDeps: {
  exclude: ['bingox', '@bingox/ui', '@bingox/router', '@bingox/store'],
},
```

If `provide` fails, first check that it runs during root or component setup. In browser development, `BINGO_DUPLICATE_RUNTIME` means the page observed multiple owner identities through the component entry. Check `npm ls bingox`, imports of built library files and the Vite optimizer cache. The check uses weak references. It neither shares owners between apps nor requires a global context. Older copies and entries that never load the component API can escape detection.

## Orders, drafts and navigation

- Use [nested forms](forms.md#nested-records-and-arrays) for line and cross-row validation. Keep business row IDs stable across moves. A restorable draft can contain incomplete values that are invalid for submission.
- Capture a [snapshot](deep.md#snapshotting-an-edit) at submission time. Use a [draft receipt](interactive-state.md#save-or-discard-a-draft) to acknowledge those edits. Include the account and record identity in storage scope. A server revision is separate from the draft schema version.
- Use [navigation guards](router.md#guards-and-redirects) for save, stay and discard decisions. Handle cancellation while a confirmation is open. Use [actions](interactive-state.md#run-an-action) for pending work. The service must enforce order revisions and idempotency when retrying a write or approving a shipment.

## Compatibility with UI and Admin

From a framework checkout, install the locked dependencies and pinned Playwright browsers. Place trusted checkouts of `bingox-ui`, `bingox-admin` and `bingox-motion-public` beside `bingox`. The following command packs the framework once, runs the UI suite, runs Admin twice and upgrades the public Motion gallery. It fails if a project is missing or a browser was skipped. It executes code from the selected projects in disposable directories.

First build the sibling UI preview with its own locked runtime. Keep the resulting archive for the two downstream applications.

```sh
(cd ../bingox-ui && npm ci && npm run build:lib)
npm run test:ecosystem
npm run test:motion-upgrade -- --project=../bingox-motion
```

The current phase 1 baseline is UI 0.5.2-dev.8.9 (119 catalog entries and 122 exports), Admin 0.3.0, Motion Public 0.12.2 (1,200 catalog entries) and Motion 0.23.0 (4,181 entries). Preserve the original UI 0.5.1, 0.5.2-dev.8.6 and 0.5.2-dev.8.7 archives as conflict controls. The compatible UI preview declares the exact development version in addition to its existing peers. When a fallback is needed, Admin and Motion verify the SHA-512 of the UI archive built with its original lock against the pin in `scripts/ecosystem.mjs`. The UI source test separately recompiles with the candidate compiler. Its archive can differ and is never substituted for this pin. To test a different build, use a new version and pass its archive with `--ui`. Never edit an archive in place.

### UI and the public order scenario

```sh
npm run test:ui -- --project=../bingox-ui
```

The UI suite installs locked dependencies, rebuilds the library and documentation, checks the packed localized examples and visits the component routes in Chromium, Firefox and WebKit. A separate order editor imports the newly packed UI and the candidate store. Each engine verifies provider context, restores a two-line draft after a reload, rejects a fractional quantity and checks that later edits leave the saved snapshot intact. It also fails a storage write after a successful edit, keeps both current quantities visible and retries before reloading. This runs with both a linked core and an installed runtime archive.

Public CI runs the current [UI 0.5.2-dev.8.9](https://github.com/ClarkPgOne/bingox-ui/commit/9281108febdda863244648937531d36970a5f24f) package and order tests with the development runtime. It retains UI [0.1.0](https://github.com/ClarkPgOne/bingox-ui/commit/b7166cb4138e0dac7b6f904865a6e7eb16aa20ee) and [0.5.2-dev.0.7](https://github.com/ClarkPgOne/bingox-ui/commit/50db34d077f640d59beedaaecf9808cefc24962e). Run `npm run test:ui -- --historical --project=<checkout>` on either revision. The package and public order checks run against the verified 1.9.0 pair. The current build compiles the historical sources and runs metadata, server fixture and browser tests. The historical packages exclude the 2.0 preview. Keep peer declarations unchanged. Run the full package check separately on a current compatible UI checkout before promoting a candidate.

### Testing an independent Admin checkout

The framework browser suite exercises a small ESM provider in both linked and installed layouts. For the full team integration run the following commands from the framework checkout with a trusted sibling Admin checkout and its UI tarball. Install the project's pinned browsers first.

```sh
npm run test:admin -- --project=../bingox-admin
npm run test:admin -- --project=../bingox-admin --installed
```

The runner verifies the original UI tarball against the application lock. If it excludes the selected framework, the runner installs a compatible sibling preview in the temporary copy. Pass `--ui=/absolute/path/to/bingox-ui-0.5.2-dev.8.9.tgz` to choose that archive explicitly. Check both linked and installed layouts, development Chromium and production Chromium, Firefox and WebKit. The Admin browser suite must exercise storage refusal, retry and recovery when leaving an order. A public example alone does not qualify the independent Admin application.

### Upgrading Motion with its downloaded UI package

Run these commands from the framework checkout. The first uses the public gallery. The second also tests the preview-only implementations in a separate trusted local checkout.

```sh
npm run test:motion-upgrade
npm run test:motion-upgrade -- --project=../bingox-motion
```

Each run copies a stable checkout, installs the locked UI archive and checks the actual packaged starter. The first preview must either pass or report only the expected UI peer conflict. For that conflict, the test installs the compatible local preview from the sibling UI checkout into the temporary application's `vendor/` folder. To specify the archive yourself, append `-- --ui=../bingox-ui/public/bingox-ui-0.5.2-dev.0.tgz` to the first command, or add `--ui=…` after the project argument in the second one. The gallery's public download stays unchanged.

The test checks the selected UI integrity, runtime, repeated dry run, all exported examples and all three browser engines. It restores the original package manifest, vendor tree and lockfile together, reinstalls and builds again. The local preview is intentionally limited to the versions in its peer range. See [how to prepare a Motion checkout](starter-upgrade.md#apps-that-install-ui-from-a-local-archive).

The Motion runner first builds the upgraded app with the original frame copies. It then removes those copies from the temporary project, imports the helpers directly from `bingox/frame`, compiles the standalone examples and runs the browser checks. Rollback restores the original sources, lockfile, dependency versions and frame helpers before rebuilding.
