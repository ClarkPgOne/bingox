# Create a BingoX app with 1.7.0

BingoX 1.7.0 retains the 1.x API and adds bounded SSR delivery, optional language-service diagnostics, versioned DevTools transport and the large-project starter with route, feature, service, store and shared directories. To test this build, run `npm exec --offline --yes --package=/path/to/create-bingox-1.7.0.tgz -- create-bingox my-app` using the verified archive. Use this same CLI for every upgrade step. It recognizes unmodified 1.3.0 starters and the 1.3.1 snapshot included in the stable release. Widget dependency ranges should include the stable 1.7.0 range. The commands and links below refer to the 1.7.0 release.

`create-bingox` generates a TypeScript app with JSX, Vite and the BingoX compiler. To add signals to an existing JavaScript or TypeScript project, see the [BingoX runtime](https://www.npmjs.com/package/bingox).

## Create and run

The starter includes a matching runtime, compiler, router and store. Use Node.js 22.18 or newer and a new lowercase folder name. To name the directory after a CLI command, use `./doctor` or `./upgrade`.

```sh
npm create bingox@1.7.0 my-app
cd my-app
npm install
npm run dev
```

Open the URL printed by Vite and click the counter twice. You should see **Clicks: 2** and **Double the count is 4**.

## Make your first edit

In `src/main.tsx`, change `const double = count * 2` to `const double = count * 3` and the label to `Triple the count is`. Save, click **Reset**, then click the counter twice. The result should read **Triple the count is 6**. The component uses [automatic mode](https://github.com/ClarkPgOne/bingox/blob/v1.7.0/docs/automatic.md) to recalculate the value when the count changes.

## Save a price as a draft

Replace `src/main.tsx` with the following component. The input stores a USD amount in cents. Unmounting the view and returning to it restores the saved draft in the same tab.

```tsx
import { mount } from 'bingox'
import { remember } from 'bingox/memory'

function Price() {
  let cents = remember(1250, { key: 'price', storage: 'session' })
  return (
    <label>
      Price <input bind:money={cents} currency="USD" /> {cents} cents
    </label>
  )
}

mount(Price, '#app')
```

Enter `14.50` and leave the field. The amount displays as `$14.50` and the model holds `1450` cents. See the [interactive state guide](https://github.com/ClarkPgOne/bingox/blob/v1.7.0/docs/interactive-state.md) for async save actions from `bingox/async`, URL parameters from `bingox/forms` and incremental row totals from `bingox/compute`.

## Build and preview

Stop the dev server with Ctrl+C. Run both commands from the app directory.

```sh
npm run build
npm run preview
```

The build checks TypeScript and writes the production files to `dist/`. Open the preview URL to check the result.

## Keep the starter packages together

Commit `vendor/` and `package-lock.json` with your app. The starter uses local `file:` dependencies for the runtime, router, store and Vite plugin. Running `npm install bingox` inside the starter can replace its local runtime.

## Upgrade from 1.0, 1.1 or 1.2

Save a complete project revision, including `vendor/` and the lockfile. Back up any important drafts. Stop the dev server, then run these commands from your app directory.

```sh
npx create-bingox@1.7.0 doctor
npx create-bingox@1.7.0 upgrade --dry-run
```

Both commands leave the app unchanged. On 1.3.0, manually review workspaces and third-party dependency ranges before considering an upgrade. The CLI recognizes the original 1.0.0, 1.1.0 and 1.2.0 starters. It checks for local vendor edits, mixed versions, duplicate runtimes, incompatible peers and stale lockfile entries. If present, npm lockfiles must use version 3.

Review the plan and the [upgrade and recovery guide](https://github.com/ClarkPgOne/bingox/blob/v1.7.0/docs/starter-upgrade.md) before running `npx create-bingox@1.7.0 upgrade --apply`. Reinstall dependencies with the original install mode, run your app's tests and confirm all four packages report `1.7.0`.

For custom layouts or preview builds, create a sibling project with `npm create bingox@1.7.0 upgrade-copy`. Compare configurations and [update the four vendor packages together](https://github.com/ClarkPgOne/bingox/blob/v1.7.0/docs/migration.md#manual-replacement). Preserve any local changes.

From version 1.1 onward, simple destructured props track parent updates. Set `reactiveProps: false` on the Vite plugin to retain setup snapshots while migrating. Form bindings commit before JSX event handlers on the same control run. See the [component guide](https://github.com/ClarkPgOne/bingox/blob/v1.7.0/docs/communication.md) for custom bindings, typed events, context and slots.

[Troubleshooting](https://github.com/ClarkPgOne/bingox/blob/v1.7.0/docs/getting-started.md#troubleshooting) · [Components and APIs](https://github.com/ClarkPgOne/bingox/blob/v1.7.0/docs/guide.md) · [Source](https://github.com/ClarkPgOne/bingox/tree/v1.7.0) · [MIT license](https://github.com/ClarkPgOne/bingox/blob/v1.7.0/LICENSE)
