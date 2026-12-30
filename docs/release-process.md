# Release process

Build the final packages from a clean checkout. Keep prerelease work on the development branch. Release checks run without a publisher credential and never change Git refs or npm distribution tags.

The [1.9.0 release](https://github.com/ClarkPgOne/bingox/releases/tag/v1.9.0) uses a dedicated workflow and two public packages. Candidate verification stops before tagging, creating a release or publishing tarballs. Final promotion is a separate explicit step.

## Check archive reproducibility

Run `npm run build:delivery` in two independent checkouts of the same revision with matching locked dependencies, Node, Python and compression libraries. Compare the SHA-256 digests of the two delivery archives and the package manifests. The packer sorts paths and fixes file modes, ownership, timestamps and the gzip header. Symlinks and directory scan errors fail the build. Compare extracted files before attributing a difference to compression.

## Verify mobile input

Run `npm run test:touch` and `npm run test:interactions`. Then follow the [physical keyboard checklist](mobile.md#device-checklist-for-180) and record device-specific evidence separately. Log any untested platform explicitly. A passing automated run cannot confirm physical keyboard behavior.

## Review upgrade and rollback instructions

Run `npm run test:upgrade` with the published baselines. Check 1.0.0, 1.1.0, 1.2.0, 1.3.0, 1.7.0, 1.8.0, 1.8.1 and 1.9.0 runtime consumers and both starter install modes after restoration. Review [starter inspection and upgrade](starter-upgrade.md) with the 1.7.0, 1.8.0, 1.8.1 and 1.9.0 default and large starters. Confirm a preview leaves the project untouched, a local conflict blocks the write and the post-upgrade lockfile supports a clean install. Open the generated migration page and follow its invoice link. Before switching to a stable release, update checkout commands and change development-branch links in the package READMEs to the matching release tag. Keep the draft backup and rollback steps available to preview users.

## Prepare the release

1. Use the same version for the root, each private workspace package, playground and snippets extension. During development use a distinct prerelease such as `2.0.0-dev.0`. Keep the Chromium manifest’s `version` numeric and set `version_name` to the prerelease. For a final build use the approved stable version and omit `version_name`. Update the [release guide](release.md), [changelog](../CHANGELOG.md), migration instructions and both package READMEs.
2. Check the [API reference](api.md) against the public surface. Preserve the 1.0.0, 1.1.0, 1.2.0, 1.3.0, 1.7.0, 1.8.0, 1.8.1 and 1.9.0 inventories and compile all eight generations of consumer fixtures. Check the release modules, compiler transforms and declarations in both tarballs. Keep framework internals out of the root entry. Never edit built declarations to hide an API.
3. Install the locked dependencies with `npx pnpm@11.25.0 install --frozen-lockfile`. Use Node.js 24 to match CI, plus Python 3 and tar. Install the Playwright browsers with `./node_modules/.bin/playwright install chromium firefox webkit`. Verify them with `node scripts/pinned-browsers.mjs`.
4. Run `npm run test:candidate`, [the full UI and Admin checks](large-projects.md#compatibility-with-ui-and-admin) with `npm run test:ecosystem`, and the mobile checks above. Record both downstream revisions and the UI version bundled by Admin. A green public order scenario alone leaves the private Admin check pending. Review test failures, the three-engine [upgrade](migration.md), [production application](application-checks.md) report and the paired [performance checks](performance-checks.md) in CI. Check `test-results/release.json` for the version, intended tag and verified hashes.
5. Inspect `dist/development/npm/<version>/`. Only `bingox` and `create-bingox` are public npm packages. The ten archives in `dist/development/release/<version>/` belong to the offline distribution. Keep those sets separate.

## RC13 acceptance checklist

This historical checklist records the 1.8.0-rc.13 comparison with rc.12. For the 1.9 release, see the [component author checklist](roadmap.md#19-plan-for-component-authors).

- Keep edits with their original record when a forwarding proxy switches rows, a shadow root handles capture before focus listeners or a nested selection flushes synchronously. A prior selection followed by an equal-digit restart must receive the new edit. Preserve ordinary same-row refreshes.
- Discard must not revive text on reset or reopen when a form reads raw text and a derived length, including a cached length. Use the returned reader throughout or specify explicit defaults for projections that can equal the raw text. Preserve newer sibling edits in either field registration order.
- Retain field ownership on source-first stream takeovers after a pending sibling leaves. Drain ownership records before repeated finalization or the last retry disconnects observation.
- Run the existing candidate and paired production checks, including historical upgrades, retention, browser checks and the 4,608-byte gzip limit for both the workspace and installed core. Track WebKit short form batches with same-version controls.
- In the HMR smoke fixture, send duplicate notifications after edits four and nine. Verify that every distinct save, including a revert or intentional retry, still produces exactly one update and one cleanup. Keep the filter out of the framework and user projects.

Patch follow-ups cover a field setter synchronously replacing its own editor during discard, a sibling cleanup invalidating a region already scanned by `finish()`, and a custom storage wrapper throwing after successful removal. Schedule a replacement after the setter returns. Avoid taking over sibling hosts during finalization. Track physical keyboards and manual screen readers separately from browser emulation.

## Promote an approved build

Review the final version numbers and release notes on the development branch, then integrate the approved revision into `main`. Rebuild and repeat the checks on the exact commit to be released.

Before creating an annotated tag, confirm a clean checkout, matching local and remote main commits and an unused tag on both sides. Run `npm run verify:release -- --final` on the verified final build. The command refuses a prerelease version, a dirty checkout, an existing local tag or a mismatched main revision. It does not contact the remote.

Set `VERSION` to the approved stable version without the `v` prefix. Run `git ls-remote origin refs/heads/main "refs/tags/v$VERSION"`. Confirm the head matches the verified final commit and the tag is absent. Create an annotated tag only after the final checks. Never move a released tag.

The [release workflow](../.github/workflows/release.yml) is scoped to the `v1.9.0` tag. Before tagging a new final version, review the workflow trigger, verification steps, pinned digests and release notes for that version. Check the main CI result, delivery archive and checksum, two npm archives and their `SHA256SUMS` against the same verified commit. Inspect the GitHub Release before publishing to npm.

Publish only the two verified public tarballs after approval. Verify the registry version and integrity of each package and install the published starter in a clean directory. If a step fails, inspect the registry and Git refs before retrying. Preserve successful publications and issue a new patch for corrections.
