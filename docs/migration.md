# Upgrade a BingoX application

Test the upgrade to the stable [BingoX 1.9.0](release.md#github-release-assets) on a separate application branch. Keep a complete copy of the original app, including `package.json`, the lockfile, source, configuration and `vendor/`. Save the old local tarballs and note any install flags. Stop the dev server before changing dependencies.

See the [local archive procedure](starter-upgrade.md#test-an-offline-upgrade) to check an offline copy of the application.

**Back up unsaved work.** Save important edits separately for each account and record before switching builds or reloading the page. In-memory drafts disappear on reload. Restoring application files cannot undo changes to browser storage. Use a separate browser profile and disposable data when testing upgrades and rollback.

If you tested a 1.4 prerelease, rebuild the local archives and update both package paths together. When a field captured by `beginSave()` unmounts, its pending save now returns `false` on acknowledgement. Do not discard the replacement field on that result.

## Check the 1.9 changes

- Measure [route bootstrap data](server.md#hand-off-route-loader-data) after JSON escaping. Both server and client reject a payload above 65,536 UTF-8 bytes. Content with non-ASCII characters can exceed this limit even when the JavaScript string length is smaller.
- Rebuild server and client with matching packages. If destructuring props with rest previously captured an initial value, [check prop reads](#check-prop-reads) and copy any intended snapshot during setup.
- Check [controlled fields](forms.md#component-models) when switching records. Keep a stable key for each record. Verify [recovery after a failed write](interactive-state.md#verify-storage-fallback) before promising users a draft will survive a reload.

## Check the 1.8 changes

Switch rows before and during text composition. Confirm that finishing the edit leaves the next record unchanged. Refresh the same row without replacing it. When a streamed region changes its ID, supply fresh inputs for the new record and verify that a retry never adopts another record's value. See the [release checks and deferred cases](release-process.md).

**Check reset after discard.** Restore a draft in a disposable account, call `draft.discard()`, then call `form.reset()` and reopen the editor. Check the accepted values after each step. If a sibling setter makes a newer edit during discard, verify that the edit stays dirty in either field registration order before resetting.

In the original 1.8.0 release, a form that infers its defaults from both `source.value` and `reader.value.trim()` can bring back discarded text on reset when trimming leaves the text unchanged. With `const reader = remember.cell(source, 'text')`, read both values through `reader` or pass the accepted values for both fields as the third argument to [`createForm`](interactive-state.md#save-or-discard-a-draft). BingoX 1.8.1 and later fix this case for reactive sources.

Try existing route callback code in both TypeScript and the browser. For data-loading routes, await `router.navigate(url)` before acting on the outcome. Exercise account changes after a refused first navigation, switch records during an edit, and verify that a late save cannot replace the accepted draft. Reinstall from the original lockfile before diagnosing unverified links with `doctor`.

If your app enables `exactOptionalPropertyTypes`, type-check both page and layout loaders after updating the vendored packages together. Set cache policies when building routes.

## From 1.3.0 or the 1.3.1 fixes included in 1.7.0

The 1.4 release keeps the 1.3 exports and types. Existing forms need no code changes. Keep synchronous validation in the submit path. The [repeatable order example](forms.md#validate-repeatable-order-lines) demonstrates optional remote checks using the existing actions API.

Before upgrading a live editor, test discarding a draft, typing again and reloading in a disposable account. Verify that adding or removing a required input updates the submit button and that Back cancels a pending navigation between identical URLs. These corrections are included in the 1.7.0 release. Use the target CLI for the preview, upgrade and follow-up inspection.

## From earlier releases

The [form state](forms.md) and [draft controls](interactive-state.md) are optional. Review the [behavior changes](#check-the-13-changes) even if your app uses neither. For older installations, also check [1.2 bindings](#check-the-12-bindings) and [1.1 prop reads](#check-prop-reads). If you tried a prerelease of 1.2, read the [historical candidate notes](#moving-from-rc5).

## Upgrade a runtime-only project

From your application directory, run `npm install bingox@1.9.0`. Check `npm ls bingox`, then build and test the app. If you use a [local archive](release.md#npm-packages), run `npm install /path/to/bingox/dist/development/npm/1.8.1/bingox-1.8.1.tgz` with your checkout path instead. Keep the archive available for reinstalls.

Explicit `signal` and `computed` code needs no JSX plugin. The standalone runtime does not include the router or store. For an app using `file:vendor/core`, use the starter procedure below.

## Upgrade a starter project

Inspect third-party dependencies first. A range such as `^1.3.0` accepts both 1.7.0 and 1.9.0. An exact pin to 1.7.0 blocks the upgrade. Run the [target CLI](starter-upgrade.md#preview-the-changes) from the project directory.

```sh
npx create-bingox@1.9.0 doctor
npx create-bingox@1.9.0 upgrade --dry-run
```

Inspect the versions, install mode and proposed changes. For an unmodified supported vendor snapshot with no blockers, run `npx create-bingox@1.9.0 upgrade --apply` and repeat `doctor`. Expect no further changes. In the app, run `npm ci` with the original install mode if you have a lockfile, or `npm install` for a fresh starter. Rebuild and test the app before committing. See [upgrade safety and recovery](starter-upgrade.md#understand-the-safety-checks) if a check stops the upgrade.

### Manual replacement

The 1.9.0 CLI recognizes the published 1.0.0, 1.1.0, 1.2.0, 1.3.0, 1.7.0, 1.8.0 and 1.8.1 starters, the local 1.3.1 snapshot and the exact target. Use manual replacement for 1.4.0 through 1.6.0, unknown prereleases or locally edited vendor files. Preserve your changes and review the differences before copying files.

Use this path when you need to merge local vendor changes or review project configuration. These commands assume a standalone npm project. Adapt lockfile steps for other package managers.

1. From the parent directory of your project, run `npm create bingox@1.9.0 upgrade-sample` to create a fresh starter outside your app.
2. Compare `package.json`, `tsconfig.json` and `vite.config.ts` with your app. Preserve application-specific options, dependencies and source files. Review local vendor edits and port any necessary changes to the new copies.
3. Replace `vendor/core`, `vendor/router`, `vendor/store` and `vendor/vite-plugin` together from the new project. Keep the four `file:vendor/…` dependency paths. A registry runtime installed on top of the vendored one can split the reactive graph.
4. Check `npm config get install-links` and the flags used by your build scripts. Use **one** of the two sequences below. The flags apply to individual commands.
5. In both `npm ls` and `package-lock.json`, verify that the four packages resolve to `1.9.0`. For linked dependencies the lockfile stores versions under `vendor/`. For copied dependencies inspect the entries under `node_modules/`.
6. Run the application tests, restart the dev server and review the behavior checks below. Keep all four vendor directories, the manifest, lockfile and migration changes together.

**Linked dependencies** (default)

```sh
npm install --no-install-links
npm ls --no-install-links bingox @bingox/router @bingox/store @bingox/vite-plugin
npm ci --no-install-links
npm run build
```

**Copied dependencies** (`install-links=true` or an explicit `--install-links`)

The file paths stay the same across versions, so npm may reuse old copies. Refresh the entries through links first. Use the copied mode for inspection, clean installation and CI.

```sh
npm install --no-install-links
npm install --install-links
npm ls --install-links bingox @bingox/router @bingox/store @bingox/vite-plugin
npm ci --install-links
npm run build
```

## Roll back an upgrade

Restore the original application revision, including its dependencies, lockfile, config, source and any four vendored packages. Remove new imports and files that the original release cannot support. Restore the original local tarball paths if applicable. Run `npm ci` with the original install mode, then rebuild and rerun the app tests. A runtime-only installation also changes `package.json`. Restoring only the lockfile can leave it pointing at an incompatible manifest.

Confirm the runtime and starter match the version you actually used before the upgrade. For an app upgraded from 1.7.0, verify that the runtime, router, store and Vite plugin in both the vendor and installed trees are back on 1.7.0. Rebuild both entry points for the large template. Review saved drafts separately before resuming edits.

## Check the 1.3 changes

- **Validation.** Try a delayed maximum of 10 with a quantity of 9. Lower the maximum to 5 and press Enter immediately. A normal submit must stop even if the quantity field precedes the limit. Try a submit button and `requestSubmit()` as well. Update any code that counted on the old value. `form.submit()` bypasses the submit event.
- **Numeric data.** Check numbers supplied by the server and by external updates. `bind:number` rejects unsafe integers on these paths as well as during input. Keep large identifiers as strings. Represent exact currency amounts in safe integer minor units.
- **Guarded URLs.** Align the router and field `mode`. With a guarded route, the edit stays provisional until approval. Read `to.query` inside the [guard](router.md#editing-query-parameters) and await `router.ready` before treating the edit as accepted. Check Back and Forward during a pending edit.
- **Server failures.** If both synchronous rendering and cleanup fail, the renderer reports the original error. Cleanup still runs. Keep separate logging for disposal failures if your application needs it.
- **Draft recovery.** Rebuild client and hydration entries together. If you adopt `useDraft`, call `beginSave()` before sending values. Acknowledge only the successful request. Keep server records separate from temporary drafts and confirm that switching accounts cannot restore another account's edits.
- **Starter names.** The CLI reserves `doctor` and `upgrade` as commands. Use `./doctor` or `./upgrade` to create a project with either name.

## Check the 1.2 bindings

- Rebuild server and client entries together. The new [interactive state transforms](interactive-state.md) require the matching compiler. Check for existing `debounce` attributes on bound inputs and `action` attributes on buttons when reviewing generated code.
- For number and money fields, check the initial value and any programmatic updates against `min`, `max` and `step`. Change a limit while the form is open and check that saving respects the new range. See [the validation example](#moving-from-rc5).
- For delayed inputs, validation runs before the model write. Blur or submit flushes a valid draft. Check invalid input and composition with the devices your app supports.
- Give stored drafts a record and account identifier. Change the schema version when stored data becomes incompatible. Check cancellation and recovery when switching accounts during a save.
- The [1.1 API surface](api.md#what-changes-in-11) remains available. Test [rollback](#roll-back-an-upgrade) against your own pre-upgrade revision.

## Check prop reads

**BingoX 1.9.0.** A flat component pattern with rest now keeps named fields and remaining props live. Take an explicit setup copy for an intentional snapshot. Keep `children` and refs out of [forwarded attributes](communication.md#forwarding-jsx-attributes). Recompile both rendering entries when upgrading.

Since 1.1, an eligible destructured parameter or top-level `const` destructuring reads the current value. This includes aliases and literal defaults. A setup assignment keeps the original value. Use an explicit read when that difference affects pricing, validation or event handlers.

```tsx
function Summary(props: { title: string }) {
  const initial = props.title
  const { title: current } = props
  return <p>{initial} → {current}</p>
}
```

When the parent changes the title from A to B, the default compiler since 1.1 displays **A → B**. The 1.0 compiler displays **A → A**. A direct `{props.title}` expression stays live in both. Nested patterns, rest properties and defaults that call user code retain JavaScript destructuring behavior. See [live props and defaults](communication.md#live-props-and-defaults).

To migrate gradually, set `reactiveProps: false` in the existing Vite plugin configuration. The same switch is available to `compile`. Use matching settings in server, hydration and client builds.

```ts
import { defineConfig } from 'vite'
import bingox from '@bingox/vite-plugin'

export default defineConfig({ plugins: [bingox({ hot: true, reactiveProps: false })] })
```

The switch restores snapshot semantics for destructuring. Other fixes and features stay enabled. Replace any intentional snapshots with explicit setup reads before removing the option.

## Review interaction changes

- **Form events** — same-control JSX handlers observe the committed model regardless of attribute order. If the handler needs the old value, keep it separately. Test composition and [multiple selection](forms.md) with your own input devices.
- **Select controls** — an explicitly selected empty option submits an empty string. Check your form parser for the distinction between an absent field and an empty value. Recheck selection after async options arrive.
- **Components** — align `bind:value` with `value` and `onUpdateValue`. Use either the shorthand or the explicit pair. Read shared records through context and ask the provider to update them using `useSetter()`. Supply the update function at the provider. See [component communication](communication.md).
- **Routing and cleanup** — await guarded navigation and check whether it was accepted. Keep cleanup in the owning view. A disposed [error boundary](errors.md) can no longer catch errors from a detached observer.

## Moving from rc.5

The following rc.5 through rc.1 notes apply to **1.2.0 prereleases** only. They do not describe the 1.3.0 candidate cycle.

For [number and money fields](interactive-state.md#input-bindings-and-query-parameters), check the initial value, external assignments and changes to reactive constraints. Earlier candidates could keep an incorrect validity state until the next input. With `<input bind:number={quantity} max={stock} />`, enter 9 when stock is 10, then reduce stock to 5. The form must block a normal submit. Raise stock back to 10 and check that Save submits 9. For `bind:money`, use minor currency units when setting the limits.

Read each section back to the candidate you used. The draft backup and [rollback](#roll-back-an-upgrade) steps apply in either direction.

## Moving from rc.4

The change from rc.4 to rc.5 affects benchmarks only. The performance runner uses longer batches and measures the reference twice as a control. If you saved a benchmark snapshot with rc.4 or earlier, [regenerate it using the current fixtures](performance-checks.md#compare-production-builds). Use the same batch sizes when comparing results. The new runner rejects older fixture fingerprints.

## Moving from rc.3

For a server-rendered editor that loads on demand, register [the island observer](server.md#replay-interactions-while-loading) before the first edit. Hydrate the existing controls synchronously in the loaded module using the same runtime. The observer preserves an active composition even with replay disabled. If the page cannot observe early input, keep fields disabled until the editor is ready. A standalone `hydrate()` cannot recover events that already happened.

Test with a delayed import. Start composing a note before the editor loads, then finish loading it. Submitting during composition must leave the draft and saved order unchanged. Confirm the text and submit again. The new note should be saved exactly once. Also verify that an ordinary early edit survives activation.

## Moving from rc.2

**External Vite modules.** When moving from rc.2 to rc.3 or later, back up drafts for files imported from outside the Vite root. These files now have separate path identities. Previously an external `src/Editor.tsx` and a local `src/Editor.tsx` could share a generated identifier in the same storage scope. An explicit key bypasses the generated name, so do not reuse the same explicit key for unrelated fields in that scope.

The app should import the matching runtime, compiler and Vite plugin. Verify that pressing Save during composition never sends a stale value, and that confirming text allows the next submit. If you started with rc.1, also review the [earlier draft changes](#moving-from-rc1).

## Moving from rc.1

While the old editor is still open, copy important drafts to a safe location outside the app, separately for each account and record. Do this **before** switching builds in either direction. In-memory drafts disappear on reload. Session storage is scoped to the tab and saved drafts can expire. Application rollback does not roll back browser storage.

| Draft in rc.1 | What to check in rc.2 and later |
| --- | --- |
| Automatically remembered local field | The generated name now includes the module path. Expect a fresh field when the identifier changes. |
| `remember()` without an explicit key | The old compiler used a path suffix. Vite uses a project-relative name for modules under its root. Short or deep paths can change. Check the order editor's note and lines even if the component name did not change. |
| Explicit `key` with no wrapper or one wrapper | The field can reuse its old entry if the storage, account, record, schema version and instance identity still match. |
| Nested `Remember` wrappers | Starting at the second level, the scope encoding changed for fields and scroll positions. Even an explicit field key does not preserve an old nested scope. |

There is no automatic draft migration. An old path suffix can also match a different module in the new build. If identity is uncertain, use a fresh schema `version` and verify the account, record and values before saving again. Keep a stable, unique `key` per explicit field and a distinct wrapper `id` per record. A numeric version and its string spelling are distinct. Applications upgrading directly from 1.0.0 or 1.1.0 have no preview drafts to migrate.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Missing `createForm` or `useDraft` | Verify the runtime is 1.3.0 or newer and check for duplicate installations. The 1.2.0 release predates these exports. |
| Cannot resolve `bingox/async`, `bingox/memory` or `bingox/compute` | Verify that the runtime and plugin match at version 1.2.0 or later. The 1.1.0 packages predate these entries. |
| Cannot resolve `bingox/components` or `bingox/errors` | Check the installed version and all four vendor snapshots. The 1.0.0 runtime predates both entries. |
| A label changed after upgrade | Compare the setup and live reads above. If many components rely on snapshots, enable the compatibility option during migration. |
| A context is read-only | Give the provider an update callback. Call `useSetter()` during descendant setup. Use [context tracing](communication-debug.md) to identify a closer provider. |
| A list loses focus or state | Give every row a stable unique key. Keep a single runtime across the router, store and app. |
| The lockfile still shows an older version | Check `npm config get install-links` and follow the copied dependency sequence in [the starter upgrade](#upgrade-a-starter-project). |

## What the upgrade test covers

`npm run test:upgrade` verifies the published SHA-512 digests of `bingox` and `create-bingox` for 1.0.0, 1.1.0, 1.2.0, 1.3.0, 1.7.0, 1.8.0, 1.8.1 and 1.9.0. Each release runs its original consumers as well as those from older releases. The [order screen](../tests/fixtures/upgrade/Orders.tsx) covers the 1.0 APIs. The [invoice editor](../tests/fixtures/upgrade/Invoice.tsx) adds 1.1 providers, model updates, public handles and error recovery. The [quote editor](../tests/fixtures/upgrade/Quote.tsx) adds 1.2 actions, numeric limits, money, delayed form submission, account-specific drafts and incremental totals. The [1.3 editor](../tests/fixtures/upgrade/Editor.tsx) checks form state and draft recovery.

Each of the eight versions exercises the packaged `doctor`, `upgrade --dry-run` and `upgrade --apply` commands. The test runs `npm ci` directly against the upgraded lockfile. In 1.2.0, 1.3.0, 1.7.0, 1.8.0, 1.8.1 and 1.9.0 applications, a conflicting regular, optional or peer dependency must stop the upgrade without changing the project in either installation mode.

The test compiles the consumer declarations, verifies the installed runtime and compares copied dependencies with their vendor files. It runs each starter in Chromium, Firefox and WebKit before the upgrade, after a clean install from the updated lockfile and after restoring the original application and lockfile. Each stage exercises both linked and copied dependencies. The 1.0 starter uses its original snapshot semantics. Default starters from 1.1 onward run with both `reactiveProps` settings.

Run `npm run test:upgrade -- --from=1.9.0` to focus on the latest baseline. The [order note](../tests/fixtures/upgrade/OrderNote.tsx) exercises JSX forwarding, DOM mount timing, a transition and a controlled text model. Test both entry points of the large starter. In both install layouts verify that conflicting packed dependencies, stale locks and workspace membership stop inspection, preview and application without changing the project. The [discard fixture](../tests/fixtures/upgrade/DraftDiscard.tsx) restores a raw field with a derived label and verifies that a rejected edit stays discarded after reset and remount. The [recovery fixture](../tests/fixtures/upgrade/Recovery.tsx) checks adoption of streamed content and cancellation of one shared route reader in both templates. The 1.8 standalone runtime also verifies ordered output when one boundary fails. The [route cache fixture](../tests/fixtures/upgrade/RouteCache.tsx) loads and invalidates data. The large starter builds both HTML entries with a compatible peer dependency. Both starters check that preview and blocked operations leave files intact, a second apply makes no changes and rollback restores the saved project before reinstalling. The standalone consumer also exercises lazy loading, cancellation, server tracing and ordered stream events.

For offline checks, set `BINGOX_BASELINE_DIR` to a directory containing all twelve published tarballs (only the selected pair for a focused run) named `<package>-<version>.tgz`. Cache the starter's build dependencies before setting `npm_config_offline=true`.

Check the [API inventory](api.md) and [larger application workload](application-checks.md) for additional coverage. These fixtures cannot cover every downstream integration.
