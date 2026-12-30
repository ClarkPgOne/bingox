# Create a BingoX app

The local `2.0.0-dev.0` preview is for compatibility testing. Registry commands below install stable BingoX 1.9.0. Use a matched set of packages when testing a preview.

[BingoX](https://bingox.tech/) · [Documentation](https://bingox.tech/docs/) · [Playground](https://play.bingox.tech/)

The project domains are assigned. Public launch is pending.

`create-bingox` generates a TypeScript app with JSX, Vite and the BingoX compiler. To add signals to an existing JavaScript or TypeScript project, see the [BingoX runtime](https://www.npmjs.com/package/bingox).

BingoX 1.9.0 adds [component models](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/forms.md#component-models) and [DOM lifecycle helpers](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/guide.md#dom-timing-and-transitions). Forward known JSX keys and live rest props with the bundled compiler. For SSR, [check the 64 KiB limit](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/server.md#hand-off-route-loader-data) on escaped UTF-8 route data before upgrading.

## Create and run

The starter includes a matching runtime, compiler, router and store. Use Node.js 22.18 or newer and a new lowercase folder name. To name the directory after a CLI command, use `./doctor` or `./upgrade`.

```sh
npm create bingox@1.9.0 my-app
cd my-app
npm install
npm run dev
```

Open the URL printed by Vite and click the counter twice. You should see **Clicks: 2** and **Double the count is 4**.

## Generate a static site

The development checkout also includes an opt-in SEO starter. Run these commands from the framework repository with workspace dependencies installed.

```sh
npm run create:app -- ../field-guide --template seo
cd ../field-guide
npm install
SITE_URL=https://example.org/ npm run build
npm run preview
```

Set `SITE_URL` to the production origin before publishing. Edit the records in `src/pages.ts` to generate directory pages, canonical URLs, a sitemap and robots.txt. Follow a link to `/trails/` with JavaScript disabled to read the second page. Enable scripts to try the save button. The default and large starters keep their existing dependencies.

## Make your first edit

In `src/main.tsx`, change `const double = count * 2` to `const double = count * 3` and the label to `Triple the count is`. Save, click **Reset**, then click the counter twice. The result should read **Triple the count is 6**. The component uses [automatic mode](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/automatic.md) to recalculate the value when the count changes.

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

Enter `14.50` and leave the field. The amount displays as `$14.50` and the model holds `1450` cents. See the [interactive state guide](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/interactive-state.md) for async save actions from `bingox/async`, URL parameters from `bingox/forms` and incremental row totals from `bingox/compute`.

## Build and preview

Stop the dev server with Ctrl+C. Run both commands from the app directory.

```sh
npm run build
npm run preview
```

The build checks TypeScript and writes the production files to `dist/`. Open the preview URL to check the result.

## Keep the starter packages together

Commit `vendor/` and `package-lock.json` with your app. The starter uses local `file:` dependencies for the runtime, router, store and Vite plugin. Running `npm install bingox` inside the starter can replace its local runtime.

Since 1.8.0, callers can cancel a [route preload](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/router.md#route-preloading) without interrupting other callers waiting for the same page. The [server guide](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/server.md#recover-independent-stream-boundaries) shows how to hydrate sections of an ordered stream independently.

## Upgrade to 1.9.0

The CLI recognizes the original 1.0.0, 1.1.0, 1.2.0, 1.3.0, 1.7.0, 1.8.0 and 1.8.1 starters. Save a complete project revision, including `vendor/` and the lockfile. Back up any important drafts. Stop the dev server, then run these commands from your app directory.

```sh
npx create-bingox@1.9.0 doctor
npx create-bingox@1.9.0 upgrade --dry-run
```

Both commands leave the app unchanged. The CLI checks for local vendor edits, mixed versions, duplicate runtimes, incompatible peers and stale lockfile entries. If present, npm lockfiles must use version 3.

Review the plan and the [upgrade and recovery guide](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/starter-upgrade.md) before running `npx create-bingox@1.9.0 upgrade --apply`. Run `doctor` again. Reinstall dependencies with the original install mode, run your app's tests and confirm all four packages report `1.9.0`.

For 1.4.0 through 1.6.0 starters, workspaces, customized layouts or unknown prereleases, migrate manually. Create a sibling project with `npm create bingox@1.9.0 upgrade-copy`. Compare configurations and [update the four vendor packages together](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/migration.md#manual-replacement). Preserve any local changes.

From version 1.1 onward, simple destructured props track parent updates. Set `reactiveProps: false` on the Vite plugin to retain setup snapshots while migrating. Form bindings commit before JSX event handlers on the same control run. See the [component guide](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/communication.md) for custom bindings, typed events, context and slots.

[Troubleshooting](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/getting-started.md#troubleshooting) · [Components and APIs](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/guide.md) · [Source](https://github.com/ClarkPgOne/bingox/tree/v1.9.0) · [MIT license](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/LICENSE)
