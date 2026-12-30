# Check and upgrade a starter

Use the **target** version of `create-bingox` for both checks and upgrades. The CLI introduced these commands in 1.3.0. For 1.3 release candidates and customized projects, follow the [manual migration](migration.md#manual-replacement). For an application that imports only the registry runtime, see [runtime upgrades](migration.md#upgrade-a-runtime-only-project).

## Test the 1.9 development build

For a copy of a 1.8.0 or 1.8.1 app, build the [local packages](release.md#npm-packages) in the framework checkout. Set `STARTER` to the absolute path of the resulting `create-bingox-1.9.0-rc.3.tgz`. Run the following commands in the app copy.

```sh
npm exec --offline --yes --package="$STARTER" -- create-bingox doctor
npm exec --offline --yes --package="$STARTER" -- create-bingox upgrade --dry-run
```

A stable dependency range may exclude a development version. Resolve all reported conflicts before applying the reviewed plan with the same archive and `upgrade --apply`. Reinstall using the original link mode. To [roll back](migration.md#roll-back-an-upgrade), restore the saved project and lockfile together.

The development plugin refreshes Vite’s optimizer when linked or installed browser entries change, including local replacements at the same version. A running Node process can retain the old compiler or the optional UI icon filter. When a loaded plugin changes, Vite reports the problem to connected clients and new page requests. If you see `BINGO_PLUGIN_RESTART`, stop that process and run `npm run dev -- --force`. For `BINGO_DUPLICATE_RUNTIME`, check `npm ls bingox --all` and share a single runtime with your component libraries before restarting.

## Preview the changes

Save a complete application revision first. Include the lockfile, the four vendor directories and any local configuration. Stop the dev server and any process that writes to those paths.

Use Node.js 22.18 or newer. To upgrade from 1.7.0, run the 1.8.1 CLI in a copy of the application directory. The 1.7.0 CLI targets only 1.7.0.

```sh
npx create-bingox@1.8.1 doctor
npx create-bingox@1.8.1 upgrade --dry-run
```

Both commands leave the project unchanged. `upgrade` defaults to a preview. Omitting the project path selects the working directory. To create a new application named `doctor` or `upgrade`, spell the path as `./doctor` or `./upgrade`.

For an offline upgrade, extract `create-bingox-1.8.1.tgz` from the [release assets](release.md#github-release-assets) or [local build](release.md#npm-packages) into an empty directory outside the app. Replace `npx create-bingox@1.8.1` in each command with `node /path/to/bingox-cli/package/index.mjs`, using the directory where you unpacked the archive.

For automation, pass `--json` to the prebuilt CLI. Read `versions` for the original package versions, `target` for the destination, `mode` for npm's install layout, `changes` for the planned paths and `issues` for blockers. A clean inspection exits with code 0 even when an upgrade is available. A failed check exits with code 1. Only a completed change reports `applied: true`.

## Apply and verify

If the preview shows only the expected changes and no blockers, run these commands in the application directory.

```sh
npx create-bingox@1.8.1 upgrade --apply
npx create-bingox@1.8.1 doctor
```

Expect `doctor` to report 1.8.1 and an empty change list. Repeating the upgrade on a matching project leaves it unchanged.

In the application directory, verify a clean install using the original mode. Choose **one** install command.

| Mode                             | Command                     |
| -------------------------------- | --------------------------- |
| Linked                           | `npm ci --no-install-links` |
| Copied                           | `npm ci --install-links`    |
| Fresh starter without a lockfile | `npm install`               |

Run `npm ls bingox --all` to check the resolved dependency tree. Run `npm run build`, restart the dev server and exercise your own application tests. Review the diff and commit the four vendor packages and any root lockfile changes together. Keep `node_modules` out of version control.

## Understand the safety checks

- The 1.9 development CLI verifies `core`, `router`, `store` and `vite-plugin` under `vendor/` against the target snapshot or the known public starters for 1.0.0, 1.1.0, 1.2.0, 1.3.0, 1.7.0, 1.8.0 and 1.8.1. The unpublished 1.3.1 snapshot has its own checksums. Use manual migration for 1.4.0 through 1.6.0. It checks file paths and bytes, including extra files. It refuses mixed versions, local edits, unsupported snapshots and unexpected links.
- A standalone npm project must retain all four `file:vendor/…` paths. If present, the npm lockfiles must use version 3. The CLI checks the vendor records, exact peer pins, installed copies or links and duplicate BingoX runtimes. Restore a matching lockfile and install mode before retrying. Use the [manual migration procedure](migration.md#upgrade-a-starter-project) for customized or unsupported layouts, using a fresh starter from your intended target version.
- An npm workspace root or member needs a manual migration. Overlapping workspace patterns require a manual review when membership is ambiguous. A member can share a parent lockfile and installed modules even if both are absent in the member directory.
- The CLI checks peer, regular and optional dependencies in local packages, installed packages and lockfiles. A private router copy can satisfy an ordinary dependency only when the corresponding tree contains a compatible version. It cannot satisfy a peer of its own parent. A linked local widget must point to the declared directory. A widget pinned to `bingox@1.7.0` blocks the upgrade. A range such as `^1.2.0` accepts both 1.7.0 and 1.8.1. A widget tested with just these versions can declare `1.7.0 || 1.8.1`. The CLI leaves third-party declarations intact.
- The CLI reads the declared names of direct local directory dependencies to detect aliases of BingoX packages. An unverified link in the installed dependency tree blocks the upgrade, including a linked `node_modules` directory inside a widget. A private dependency with a missing or invalid version cannot inherit the target version. Reinstall from a trusted lockfile and inspect any remaining conflicts. A private dependency with an explicit package name must match the requested package even if its version fits. An unreadable local manifest, unsupported local archive or unresolved link needs manual review. Without an npm lockfile the CLI cannot inspect registry dependencies before installation. Install them first if you have added dependencies to a fresh starter.
- Applying an upgrade replaces the four packages, updates their npm lock entries and refreshes installed copies when needed. Linked installs keep their links. Application code, configuration, `package.json` and unrelated lock entries stay intact. The prebuilt CLI performs this work offline without running application scripts.

## Recover from an interruption

The CLI stages replacements in `.bingox-upgrade` inside the application. It checks each original again before the swap and inspects the result afterward. If a move or final check fails, it attempts to restore the originals in reverse order.

A crash or failed rollback can leave the staging directory on disk. The next run stops if that directory exists. Keep a copy of it, consult `paths.json` to match each `original-N` to the path at index `N` and [restore the saved revision](migration.md#roll-back-an-upgrade). Move the staging directory outside the application before rerunning `doctor`.


## Trace runtime updates

Use `BINGOX_DEBUG_RUNTIME=1 npm run dev` to log the package versions, resolved manifests and changed entry files to the local terminal. An npm file dependency may be a link or an installed copy. For a copy, reinstall the dependency before expecting source edits to take effect. Vite refreshes the browser for runtime changes. A changed Node plugin needs a new process with `npm run dev -- --force`.
