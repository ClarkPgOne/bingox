# Large application starter

The `large` starter provides a framework-oriented layout for applications that grow across routes, features and shared services. It contains BingoX runtime packages and a Vite compiler configuration. It does not include a UI component library.

## Create the starter

Pass `--template large` to create a BingoX 1.8.1 app with two entry points.

```sh
npm create bingox@1.8.1 my-app -- --template large
cd my-app
npm install
npm run dev
```

From a prepared [v1.8.1 checkout](https://github.com/ClarkPgOne/bingox/tree/v1.8.1), you can also run the CLI directly.

```sh
node packages/create-bingox/index.mjs my-app --template large
```

Omit the template option for the [single-file starter](getting-started.md#create-an-app).

```sh
npm create bingox@1.8.1 my-app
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
