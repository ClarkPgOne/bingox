# BingoX DevTools

The experimental Chromium extension adds a **BingoX** panel to Developer Tools. The panel is written in BingoX. It inspects an application that explicitly publishes [trace events](debug.md). The workspace keeps this entry separate from the main runtime.

## Try it locally

1. Run `npm run build:devtools` at the root of the [v1.8.0 checkout](https://github.com/ClarkPgOne/bingox/tree/v1.8.0).
2. Open `chrome://extensions` in a Chromium browser that allows unpacked extensions. Enable **Developer mode**, choose **Load unpacked**, then select `tools/devtools/dist` in this repository.
3. Run `npm run dev` and open the playground URL. Open Developer Tools on that tab and choose **BingoX**. Look in the panel overflow menu on a narrow screen.
4. Choose **Cart**. Change the notebook quantity from 1 to 2. Select **subtotal** to see the change from 20 to 32. Its inputs include `items[0].quantity` and `items[0].price`. The shipping charge drops to zero and the order total changes from 23 to 32.

## Inspect a connection

**Connections** lists the scopes that explicitly called `connectDevtools` during setup. Each call gets a session-local number, so two independently mounted editors can appear as **Editor #1** and **Editor #2**. A connection can represent an entire mounted view or a smaller owner chosen by the application. The panel cannot discover component boundaries or parent-child relationships inside a connection.

Select a connection to see its timeline. Each row shows the latest event name and the number of retained events for that connection before type and search filters. An empty circle means there are no recent events. On narrow screens use the **Connection** selector. You can also click the connection label in **Event details** to narrow the timeline, then click it again to return to all connections.

The timeline shows the newest event first. Filter by **State**, **Computed** or **DOM**. Search matches the scope and connection number, event name, type, previews and dependency paths. Selecting a row shows its previous and next values. **Pause** stops polling. **Resume** reads the latest snapshot. **Clear** hides existing events across all connections in this panel. It leaves the connections, inspected application's state and page buffer unchanged.

A disconnected panel means the active page has no compatible connection. In the playground, only Counter and Cart opt in during development. Reload the extension and reopen Developer Tools after rebuilding the panel.

## Connect another app

Enable compiler instrumentation on specific files in the Vite development build.

```ts
import bingox from '@bingox/vite-plugin'

bingox({ debug: (file) => file.endsWith('/Cart.tsx') })
```

Create the connection inside the owner that renders the component. The example uses an enclosing root so the inspected component can stay in its own file.

```tsx
import { mount } from 'bingox'
import { trace } from 'bingox/debug'
import { connectDevtools } from 'bingox/devtools'
import Cart from './Cart'

function App() {
  const render = () => <Cart />
  if (!import.meta.env.DEV) return render()
  const record = connectDevtools('Cart')
  return trace(render, record)
}

const dispose = mount(App, '#app')
```

The connection publishes its label immediately, including while idle. Event names and dependency paths are visible. Value previews are hidden by default. For non-sensitive development data, use `connectDevtools('Cart', { values: true })`. **Every script running on the inspected page can read the snapshot.** Keep secrets, personal data and private keys out of labels, event names, dependency paths and previews. Guard both the connection and tracing with the development flag. The playground deliberately exposes sample numbers and product names.

An adapter can receive the same versioned snapshots without using the Chromium panel. Pass a `transport` to the first active connection. Its `publish` method receives immutable-by-convention copies with `version: 1`, `roots`, `totalRoots` and bounded `entries`. Transport exceptions are ignored, so an unavailable collector cannot affect tracing.

```ts
import { connectDevtools, type DevtoolsTransport } from 'bingox/devtools'

const transport: DevtoolsTransport = {
  publish(snapshot) {
    navigator.sendBeacon('/debug/bingo', JSON.stringify(snapshot))
  },
}

const record = connectDevtools('Cart', { transport })
```

The page hook remains available for the built-in panel. Treat transport snapshots as development diagnostics. They are not an application data channel and should not contain secrets.

DOM records are optional. The [playground](../examples/playground/src/Examples.tsx) observes its own preview with `MutationObserver` and sends summaries to the same sink. Mutation records can group several changes and omit property-only updates. They provide no paint or frame timing.

## Lifetime and limits

To inspect multiple mounts, call `connectDevtools` inside each setup. You can mount the same `App` twice with different targets. Disposing one mount removes only its entry from **Connections**. The panel returns to **All connections** on the next refresh if the selected owner disappears.

## Snapshot compatibility

The version 1 snapshot includes an optional `roots` list of `{id, scope}` pairs, `totalRoots`, and a `rootId` on each event. Numbers are unique within a session. The panel still accepts older version 1 snapshots without these fields and displays their timeline without a connection selector. Malformed IDs, mismatched labels and references to unknown owners clear the panel.

The last 100 events are shared by connected scopes in one page. Each snapshot lists up to 100 connections, prioritizing owners of retained events and then the earliest remaining connections. When the list is truncated, the heading shows how many connections are included. Each field is limited to 160 characters and each dependency list to 32 inputs. Events are snapshots of strings and numbers. Disposing a connection removes its own entries, even if another root has the same scope name. Disposing the last connected root removes the page hook. A new connection starts a new session.

The extension declares no host permissions, background worker or content script. The panel reads a fixed expression through the inspected-window API every 750 ms while visible. It validates the returned structure, displays fields as text and stores nothing on disk. An invalid snapshot clears the panel.

Run `npm run test:devtools` to check the built panel with a real playground and a test adapter for Chromium's Developer Tools transport. Unit tests cover snapshot limits, redaction and cleanup.

For a full end-to-end check, install the full Chromium build for this workspace with `pnpm exec playwright install --no-shell chromium` and run `npm run test:extension`. Alternatively, set `BINGO_TEST_CHROMIUM` to the matching Chromium executable. The check loads the unpacked extension in a temporary browser profile, opens the BingoX tab and verifies two subtotal changes, their nested input path and the connection filter. Switching to Counter verifies removal of the old cart events. Only this test relies on the pinned Chromium version's internal tab selector. The extension uses the public DevTools APIs.

## List rebuilds

In 1.9 development builds, enable compiler debugging and connect the trace as described above. Search the Computed timeline for `List rebuild`. A recognized keyed map that fell back to ordinary JSX reports its filename and source position when its reader runs again. The first render does not count as a rebuild. Inputs list named traced dependencies when available. Row values and keys are never captured by this event. This view does not instrument unkeyed JavaScript or count keyed DOM moves.
