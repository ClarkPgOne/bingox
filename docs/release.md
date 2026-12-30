# BingoX 2.0.0-dev.0

The local archives support the [2.0 compatibility work](roadmap.md#20-development-plan). Registry commands and GitHub assets below refer to 1.9.0. Follow the [offline preview procedure](starter-upgrade.md#test-an-offline-upgrade) to test the development build.


BingoX 1.9.0 adds [DOM timing and transitions](guide.md#dom-timing-and-transitions), typed JSX events, [live prop forwarding](communication.md#forwarding-jsx-attributes) and [component models](forms.md#component-models). See [what to check before upgrading](migration.md#check-the-19-changes).

Use the [npm starter](#create-an-app) for a new project. For an existing app, follow the [upgrade and rollback guide](migration.md). To install from an archive, see the [GitHub release assets](#github-release-assets) or [build from source](#building-from-source).

## Highlights

- Both ends of [SSR route data transfer](server.md#hand-off-route-loader-data) enforce the 64 KiB limit in UTF-8 bytes. Check multilingual data and escaped characters before upgrading.
- [Test draft storage fallback](interactive-state.md#verify-storage-fallback) to distinguish reopening an editor in memory from recovering it after a reload.
- Keyed multi-select controls ignore a previous record's change during nested event handling. A new edit on the replacement record still applies.
- Wrappers can pass `each` through rest props to `For` without replacing an edited row on reorder. A regular component with an `each` prop retains its editor across a compatible hot update.
- [Recover a streamed section](server.md#recover-independent-stream-boundaries) with `streamBoundary` and `hydrateStream`. A completed section can hydrate while later sections are still loading. The server still sends sections in document order.
- [Cancel a route preload](router.md#route-preloading) with an `AbortSignal`. Other readers of the same cached request can keep waiting for the result. Existing loaders that take no arguments still work.
- On [large forms](forms.md#measure-form-updates), `dirty` checks the last changed field first during repeated edits. Test draft recovery, row changes during text composition and [reset after discard](migration.md#check-the-18-changes) before upgrading a live editor.
- After you discard a restored draft, `form.reset()` keeps the accepted text even when the form reads a reactive field directly and derives a matching label through `remember.cell()`.
- When a list reorders, `For` reads each array entry once per update. The key and the rendered row use the same value even if an index getter would return a different value on a second read.

See the stable [release notes](../CHANGELOG.md#bingox-190) and [API inventory](api.md) for details.

## Create an app

Use Node.js 22.18 or newer with npm. Choose a new directory for the project.

```sh
npm create bingox@1.9.0 my-app
cd my-app
npm install
npm run build
npm run dev
```

### Stable installation

The [starter](https://www.npmjs.com/package/create-bingox/v/1.9.0) includes matching copies of the runtime, router, store and Vite plugin under `vendor/`. Keep all four together. For an existing project that only needs the [runtime](https://www.npmjs.com/package/bingox/v/1.9.0), run `npm install bingox@1.9.0` and follow the [runtime guide](getting-started.md#install-the-runtime).

### GitHub release assets

The [v1.9.0 tag](https://github.com/ClarkPgOne/bingox/tree/v1.9.0) identifies the MIT-licensed source. Download `bingox-1.9.0.tgz`, `create-bingox-1.9.0.tgz` and `SHA256SUMS` from [BingoX v1.9.0](https://github.com/ClarkPgOne/bingox/releases/tag/v1.9.0) into the same directory. On macOS, run `shasum -a 256 -c SHA256SUMS` there to verify both packages.

To create an app from the starter archive, run `npm exec --offline --yes --package="$PWD/create-bingox-1.9.0.tgz" -- create-bingox my-app`. Then enter `my-app` and run `npm install` and `npm run dev`. For the standalone runtime, run `npm install ./bingox-1.9.0.tgz` from a project containing that file.

## Full development distribution

Run `npm run build:delivery` after installing the [checkout dependencies](#building-from-source). On macOS, verify the 2.0.0-dev.0 build from `dist/development/` before extracting it.

```sh
shasum -a 256 -c BingoX-2.0.0-dev.0.tar.gz.sha256
tar -xzf BingoX-2.0.0-dev.0.tar.gz
cd BingoX-2.0.0-dev.0
```

### Local archives

From the extracted `BingoX-2.0.0-dev.0` directory, use the included starter to create an app. The starter can run offline with an empty npm cache. Installing the build tools requires registry access or a populated cache.

```sh
npm exec --offline --yes --package="$PWD/packages/create-bingox-2.0.0-dev.0.tgz" -- create-bingox my-app
cd my-app
npm install
npm run dev
```

### Upgrading a starter project

Back up the complete app, including vendor packages, configuration and lockfile. Open site/starter-upgrade.html for the inspection, preview and apply commands. Check site/migration.html for manual upgrades and rollback.

### Building from source

From the Git checkout, install the pinned dependencies with `npx pnpm@11.25.0 install --frozen-lockfile` and use `npm run create:app -- ../my-app`. Run `npm run build:delivery` to create `dist/development/BingoX-2.0.0-dev.0.tar.gz` and its SHA-256 file. This command uses npm, tar and Python 3. It never publishes a package. To verify the archive on macOS, use `shasum -a 256 -c BingoX-2.0.0-dev.0.tar.gz.sha256` from the archive's directory.

### npm packages

The registry build produces two self-contained packages. The `bingox` runtime includes its scheduler, reactivity and DOM bindings. The `create-bingox` starter carries the same runtime, compiler, plugin, router and store in a local template.

Run `npm run test:npm` to build both archives in `dist/development/npm/2.0.0-dev.0/`, verify their hashes and install them offline. Run `npm run test:candidate` for the full [release checks](release-process.md). These commands never publish packages.

## Earlier releases

### Features in BingoX 1.7.0

BingoX 1.7.0 added bounded SSR stream delivery, an optional TypeScript language-service package, versioned DevTools transport snapshots and a pinned cross-browser accessibility audit. It also included route preload and cache controls, route and module recovery views, structured SSR and hydration error reporting, typed Vite plugin lifecycle hooks and the large-project starter with shared runtime chunks. The existing 1.x runtime surface remains compatible.

The [large starter](large-projects.md) provides app, route, feature, service, store and shared directories with index and admin entries. The route and plugin additions stay in their adapter packages, preserving the 4,608-byte browser core budget.

The release also included the earlier form, draft, order editor and upgrade safety fixes. See the [release notes](../CHANGELOG.md#bingox-170) and [API inventory](api.md) for the complete surface.

### Features introduced in 1.3.0

- Check a form's edited fields, pending input and errors with [`createForm`](forms.md). Validate dependent limits before submission and reset to the last accepted values.
- Acknowledge the exact draft sent to the server with [`useDraft`](interactive-state.md). Preserve edits made during the request, or discard changes within the current account, record and schema.
- [Inspect a starter project](starter-upgrade.md) with `doctor`, preview a vendor upgrade without changing files and use `--apply` after reviewing the plan.
- [Guard query edits](router.md#editing-query-parameters) without putting an unapproved query in browser history. Number bindings now reject unsafe integers on initial render and model updates. Synchronous server rendering preserves the original render error if cleanup also fails.

Draft buttons can skip native validation. A late save can no longer clear a newer draft written by another tab. See the [API inventory](api.md) and [changelog](../CHANGELOG.md) for details. If you used a 1.3 release candidate, follow the [manual starter upgrade](migration.md#manual-replacement).

### Features in BingoX 1.2.0

The [1.2.0 release](https://github.com/ClarkPgOne/bingox/releases/tag/v1.2.0) added [interactive state](interactive-state.md), including asynchronous actions, number and money bindings, restorable drafts and incremental calculations. Its performance comparisons introduced same-build controls.

### Published 1.1.0 packages

To reproduce a project on 1.1.0, run `npm create bingox@1.1.0 my-app` for the [starter](https://www.npmjs.com/package/create-bingox/v/1.1.0) or `npm install bingox@1.1.0` for the [runtime](https://www.npmjs.com/package/bingox/v/1.1.0). See [rollback instructions](migration.md#roll-back-an-upgrade) for an existing project.

### Features in BingoX 1.1.0

The [1.1.0 release](https://github.com/ClarkPgOne/bingox/releases/tag/v1.1.0) added typed [component communication](communication.md), [context tracing](communication-debug.md) and [client error boundaries](errors.md). Eligible destructured props follow parent updates by default from 1.1 onward.

### Moving to the BingoX checkout

When moving an existing app from the earlier [Bingo checkout](https://github.com/ClarkPgOne/bingox/tree/5331c5941a7a6108bd65c54ee38a187017cebb8c), regenerate the starter and update the local dependencies and imports together. Import core APIs from `bingox` and use subpaths such as `bingox/forms` and `bingox/server`. The starter includes `@bingox/router`, `@bingox/store` and `@bingox/vite-plugin` in its local vendor directory. Keep these dependencies together so every component shares one reactive runtime.

Use `'use bingox'` in new components that opt into [automatic mode](automatic.md). Existing code may keep `'use bingo'` as a compatibility alias.

### Features in BingoX 1.0.0

The [1.0.0 release](https://github.com/ClarkPgOne/bingox/releases/tag/v1.0.0) is the oldest of the five [upgrade and rollback baselines](migration.md#what-the-upgrade-test-covers).

- The JSX compiler specializes supported recursive views and shares readers across compatible branches. Keyed lists keep a row order cache after a successful update when using a key map. Fresh lists avoid the additional index.
- [Automatic mode](automatic.md) supports more local calculations and array expressions. [Hot updates](guide.md#5-hot-updates) can restore compatible keyed rows and uniquely identifiable nested instances.
- The [router](router.md) supports nested layouts, asynchronous guards and cancellation of superseded navigation.
- [Server rendering](server.md) accepts nested asynchronous children and offers opt-in interaction replay while a deferred view loads.
- [Performance checks](performance-checks.md) compare two production builds on the same runner. The playground benchmark verifies cart totals, inventory filtering and edits to a 1,000-field form.

## Measurements

Use `npm run size` for the workspace core and `npm run pack:npm` for the isolated distribution core. Both check the full root entry against a 4,608-byte budget at gzip level 9. The compiler and optional entries are separate. The published baseline cores measured 4,566 bytes for 1.3.0, 4,596 bytes for 1.1.0 and 4,600 bytes for 1.0.0. The [paired performance checks](performance-checks.md) include same-build controls and paired timing differences. [Regenerate snapshots from 1.2.0-rc.4 and earlier](migration.md#moving-from-rc4) before comparing results.

The archived results below cover an earlier Bingo build at [5331c59](https://github.com/ClarkPgOne/bingox/commit/5331c5941a7a6108bd65c54ee38a187017cebb8c). Its core measured 4,594 bytes, down from 5,086 bytes in [5bedd36](https://github.com/ClarkPgOne/bingox/commit/5bedd367a51e590fbac77981693be0eb95800608).

The [five-way browser comparison](../benchmarks/results/v1.1.0/report.md) covers native JS, Bingo, React, Vue and Solid on an Apple M2 Pro. Each cold mount uses a fresh document and measures time through DOM commit. The figures below use trimmed means of 11 trials. Script loading, layout and paint are outside the timer.

| 1,024-leaf tree | Native JS |    Bingo | Ratio |
| --------------- | --------: | -------: | ----: |
| Chrome          |  0.884 ms | 1.641 ms | 1.86× |
| Firefox         |  1.229 ms | 2.317 ms | 1.89× |
| WebKit          |  1.000 ms | 1.714 ms | 1.71× |

The 1.5× mount goal remains open on all three engines. WebKit clock resolution limits precision on short operations. Its plain 1,000-field form reached 44.8 animation callbacks per second with Bingo and 42.0 with native JS during continuous updates. These rates measure browser callbacks.

Run `npm run verify:v1.1` to check the archived results against the samples. Run `npm run bench:current` for a fresh local comparison. The [earlier Bingo report for 5bedd36](../benchmarks/results/v1.0.0/report.md) and its checks remain available for historical reference.

## Compatibility and limits

- The public 1.x application surface is the documented component, signal, form, routing, store and rendering APIs. Use matching versions of runtime, compiler, plugins and starter. Generated helper calls, internal classes, automatic inference and the DevTools protocol may evolve. Use explicit state and calculations for code that needs stable semantics.
- Ambiguous or duplicate sibling keys can prevent state restoration on hot edits. Await navigation when a guard can return a promise. Blocked history traversal may leave a duplicate entry.
- The original 1.8.0 release could restore discarded text on reset when a form combined a raw field with a matching derived value. The 1.8.1 patch and 1.9.0 keep the accepted value. [Check discard, reset and reopen](migration.md#check-the-18-changes).
- Streaming preserves document order. A pending section can delay later content. Interaction replay is opt-in and only covers supported events.
