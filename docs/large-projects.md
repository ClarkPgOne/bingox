# Large application starter

The `large` starter provides a framework-oriented layout for applications that grow across routes, features and shared services. It contains BingoX runtime packages and a Vite compiler configuration. It does not include a UI component library.

## Create the starter

Pass `--template large` to create a BingoX 1.8.0 app with two entry points.

```sh
npm create bingox@1.8.0 my-app -- --template large
cd my-app
npm install
npm run dev
```

From a prepared [v1.8.0 checkout](https://github.com/ClarkPgOne/bingox/tree/v1.8.0), you can also run the CLI directly.

```sh
node packages/create-bingox/index.mjs my-app --template large
```

Omit the template option for the [single-file starter](getting-started.md#create-an-app).

```sh
npm create bingox@1.8.0 my-app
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

In 1.9 development builds the Vite plugin adds `bingox` to `resolve.dedupe` and excludes `bingox`, `@bingox/ui`, `@bingox/router` and `@bingox/store` from dependency optimization. It preserves other entries and discovery. This handles a linked starter next to an installed ESM component package. A different ESM library that imports the runtime may need its own exclusion. An already embedded copy in a published bundle requires a library rebuild.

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

## Testing an independent Admin checkout

The framework browser suite exercises a small ESM provider in both linked and installed layouts. For the full team integration run the following commands from the framework checkout with a trusted sibling Admin checkout and its UI tarball. Install the project's pinned browsers first.

```sh
npm run test:admin -- --project=../bingox-admin
npm run test:admin -- --project=../bingox-admin --installed
```

Both runs use a temporary app, the packaged CLI's vendor modules, the UI archive referenced by Admin and a minimal Vite configuration. The second installs the standalone runtime archive. The test runs the Admin unit, development and production browser suites. For prerelease testing only, the temporary npm manifest explicitly selects the candidate for the UI peer. It leaves the Admin manifest, lockfile and stable peer range untouched.
