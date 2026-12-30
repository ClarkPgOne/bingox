# BingoX

The local `2.0.0-dev.0` preview is for compatibility testing. Registry commands below install stable BingoX 1.9.0. Use a matched set of packages when testing a preview.

[BingoX](https://bingox.tech/) · [Documentation](https://bingox.tech/docs/) · [Playground](https://play.bingox.tech/)

The project domains are assigned. Public launch is pending.

BingoX is a TypeScript UI framework. Its runtime tracks the values each binding reads and updates the corresponding DOM nodes. This ES module includes signals, a scheduler and DOM bindings with no external runtime dependencies.

Since 1.8.0, [named stream boundaries](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/server.md#recover-independent-stream-boundaries) let the browser hydrate a finished section while the server prepares the next one. Use matching server and client versions. The [forms guide](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/forms.md#validate-repeatable-order-lines) shows how to validate changing rows while remote checks are pending.

BingoX 1.9.0 adds [component models](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/forms.md#component-models) and [DOM lifecycle helpers](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/guide.md#dom-timing-and-transitions).

## Install the runtime

Run this command in an existing JavaScript or TypeScript project.

```sh
npm install bingox@1.9.0
```

Save this example as `counter.mjs` and run `node counter.mjs`.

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

The effect prints `0` immediately. BingoX batches the two writes, so the next value is `4`. Calling `stop()` unsubscribes the effect.

## Connect a signal to the DOM

In a browser app with a bundler, add this code to your entry module.

```js
import { effect, signal } from 'bingox'

const count = signal(0)
const button = document.createElement('button')
button.onclick = () => count.value++
const stop = effect(() => {
  button.textContent = 'Clicks: ' + count.value
})
document.body.append(button)
```

Each click updates the button text. Call `stop()` when you remove the button.

## Create an app with JSX

JSX and reactive `let` declarations require the matching BingoX compiler. Use Node.js 22.18 or newer. Create an app with the [starter](https://www.npmjs.com/package/create-bingox) in a new lowercase folder.

```sh
npm create bingox@1.9.0 my-app
cd my-app
npm install
npm run dev
```

Open the URL printed by Vite and edit `src/main.tsx`. The starter loads the runtime from `vendor/`, so skip the separate runtime install above.

## Interactive state

- Import `action` from `bingox/async` to track pending requests, retry a failure or cancel work on disposal.
- Import `queryParam` and `defineBinding` from `bingox/forms` to sync URL filters or declare a custom input codec. The compiler handles `bind:number` and `bind:money`.
- Import `Remember` and `remember` from `bingox/memory` to separate drafts by account and record. Keep sensitive fields outside persisted state.
- Import `sumBy`, `countBy`, `avgBy` and `groupBy` from `bingox/compute` for incremental calculations. Use `.track()` in plain TypeScript.

Try the [order editor](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/interactive-state.md#edit-an-order) in a generated app.

## Save or discard changes

Use `createForm` from [`bingox/forms`](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/forms.md) to track flat fields. Pass `form.ref` to the form and give each control a matching `name`. Read `form.edited` for changed fields, `form.errors` for messages and `form.pending` for input still being composed or delayed. Track network activity with a separate action.

In a component inside `Remember`, write `const draft = useDraft(form)` using [`bingox/memory`](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/interactive-state.md). After validation, capture `const accept = draft.beginSave()` before sending the request. Call `accept()` only when that request succeeds. Further edits remain unsaved. To abandon a draft, call `draft.discard()`.

## Component APIs

- Use [`bingox/components`](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/communication.md) for scoped context, refs and named slots. In JSX, import `emit` and `expose` by name so the compiler can connect them to the current component.
- Wrap a client view in [`ErrorBoundary`](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/errors.md) from `bingox/errors` to show a fallback and let the user retry a failed render.

The [API reference](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/api.md) lists the runtime exports and TypeScript types.

## Upgrade to 1.9.0

Save your app source, manifest, lockfile and vendor snapshots together. Back up important drafts. For runtime-only projects, install `bingox@1.9.0` and review the [migration guide](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/migration.md) for input and navigation changes.

For unmodified 1.0.0, 1.1.0, 1.2.0, 1.3.0, 1.7.0, 1.8.0 or 1.8.1 starters, run `npx create-bingox@1.9.0 doctor` in the app directory, then preview replacements with `npx create-bingox@1.9.0 upgrade --dry-run`. The [starter upgrade guide](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/starter-upgrade.md) explains how to update all four vendor packages together and recover from an interruption.

For 1.4.0 through 1.6.0 starters, workspaces or locally edited vendor packages, follow the [manual migration steps](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/migration.md#manual-replacement).

[Getting started](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/getting-started.md) · [Components and APIs](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/docs/guide.md) · [Source](https://github.com/ClarkPgOne/bingox/tree/v1.9.0) · [MIT license](https://github.com/ClarkPgOne/bingox/blob/v1.9.0/LICENSE)
