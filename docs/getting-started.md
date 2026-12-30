# Getting started

The npm examples install BingoX 1.9.0. Follow the [release guide](release.md) for the generated app directory.

For a new TypeScript app with JSX, use [create-bingox](https://www.npmjs.com/package/create-bingox/v/1.9.0). If you want signals in an existing JavaScript or TypeScript project, skip to [Install the runtime](#install-the-runtime).

## Create an app

Use Node.js 22.18 or newer with npm. Open a terminal in the parent directory for your project. Choose a lowercase name for a **new** folder. The starter leaves existing directories untouched.

```sh
npm create bingox@1.9.0 my-app
cd my-app
npm install
npm run dev
```

If npm asks to install `create-bingox`, confirm the prompt. Open the local URL printed by Vite. Click **Clicks: 0** twice. The button should read **Clicks: 2** and the line below it should show **Double the count is 4**. Click **Reset** to return both values to zero.

The [1.9.0 starter](release.md) includes [form state](forms.md), [draft controls](interactive-state.md#save-or-discard-a-draft) and the matching compiler. To update an existing app, [preview the upgrade](starter-upgrade.md) and review the [migration guide](migration.md).

The CLI reserves `doctor` and `upgrade` as commands. Use `./doctor` or `./upgrade` for directories with those names.

## Make your first edit

Open `src/main.tsx`. Change `const double = count * 2` to `const double = count * 3` and change the label to `Triple the count is`. Save the file and try the button again.

The generated component starts with `'use bingox'`. This enables [automatic mode](automatic.md), so the compiler tracks the arithmetic expression as the count changes. To make that dependency explicit, replace `src/main.tsx` with this component.

```tsx
import { derived, mount } from 'bingox'
import 'bingox/dense.css'
import './style.css'

function Counter() {
  let count = 0
  const triple = derived(() => count * 3)

  return (
    <main>
      <button onClick={() => count++}>Clicks: {count}</button>
      <p>Triple the count is {triple}</p>
    </main>
  )
}

mount(Counter, '#app')
```

After two clicks, the paragraph reads **Triple the count is 6**. The compiler turns the component's top-level `let` into reactive state. The event handler writes to that state, and the text bindings update. See [Components and APIs](guide.md) for props, lists and cleanup.

## Build and preview

Stop the development server with Ctrl+C, then run these commands in the app directory.

```sh
npm run build
npm run preview
```

The build checks TypeScript and writes the production files to `dist/`. Open the preview URL to check the production app. Deploy the contents of `dist/` to a static host.

## Keep the starter packages together

| Path | Purpose |
| --- | --- |
| `src/main.tsx` | Mounts the app into `#app` in `index.html`. |
| `vite.config.ts` | Enables the BingoX JSX compiler and [hot updates](guide.md#5-hot-updates). |
| `vendor/` | Supplies local copies of the runtime, [router](router.md), [store](deep.md) and Vite plugin. |

Commit `vendor/` and `package-lock.json` with your app. The starter uses `file:` dependencies for these packages. Running `npm install bingox` inside the starter can replace its local runtime. Use the [project check and preview](starter-upgrade.md) before changing the vendored packages. For a customized starter, [compare all four packages manually](migration.md#upgrade-a-starter-project).

## Install the runtime

In an existing project, install [bingox](https://www.npmjs.com/package/bingox/v/1.9.0) to use explicit signals, computed values and effects in plain ES modules.

```sh
npm install bingox@1.9.0
```

Save this example as `counter.mjs` in that project.

```js
import { computed, effect, nextTick, signal } from 'bingox'

const count = signal(0)
const double = computed(() => count.value * 2)
const stop = effect(() => console.log(double.value))

count.value++
count.value++
await nextTick()
stop()
```

Run `node counter.mjs`. It prints `0` and then `4`. The effect runs immediately, and BingoX batches the two writes before the next tick. Calling `stop()` unsubscribes the effect.

The runtime package alone does not compile JSX or transform `let` declarations. For those features, use [the starter](#create-an-app). Its Vite plugin includes the compiler. The starter also supplies `@bingox/router` and `@bingox/store` locally.

## Troubleshooting

- **A linked app fails inside a UI provider.** Check [how to share the runtime](large-projects.md#sharing-a-runtime-with-a-component-library) and restart Vite after changing the dependency layout.

- **The directory already exists.** Choose a new folder name or run the create command from its parent directory with a different name.
- **Vite cannot resolve a local package.** Check that `vendor/` is present, then run `npm install` beside the generated `package.json`.
- **A JSX example does not update.** Use a `.tsx` or `.jsx` file with the starter's Vite plugin. In plain modules, read and write `signal.value`.
- **A script such as `dev:server` is missing.** The [playground and server examples](../README.md#run-the-playground) run from the framework repository. A generated app provides `dev`, `build` and `preview`.
