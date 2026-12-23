# API reference

Use the runtime and JSX compiler from the same build. This inventory covers [BingoX 1.7.0](release.md), the stable release with the same public names and types as the 1.x API. The 1.3 table below still applies. For 1.2.0 packages, start at [1.2](#new-in-12) and combine its additions with the 1.1 and 1.0 tables. The [starter](getting-started.md) includes the router, store and Vite plugin under `vendor/`. Import those packages by their `@bingox/` names inside the starter. The standalone `bingox` package supplies the runtime entries and styles below. The compiler ships inside the plugin, with no separate compiler install.

The 1.7 release adds the opt-in `bingox/lazy` entry. Import `cancellableLazy` when a component loader must receive an `AbortSignal` and stop after its last consumer leaves. It also adds `RouteCacheKey`, `RouteCachePolicy`, `NavigationStateOptions`, `Router.prefetch`, the opt-in `restoreState` router option, versioned `bingox/devtools` transport types and `pipeToWritable` with `StreamPipeEvent` and `StreamPipeOptions` for bounded server stream delivery.
The optional `@bingox/language-service` package adds `createBingoLanguageService` for in-memory TypeScript and BingoX diagnostics. It is a development-tool package and is not bundled into `bingox`.

## New in 1.7

BingoX 1.7 adds optional diagnostics and bounded server delivery entries. They stay outside the browser core budget unless an application imports them.

| Module            | Runtime names      | Type-only names                                                               |
| ----------------- | ------------------ | ----------------------------------------------------------------------------- |
| `bingox/lazy`     | `cancellableLazy`  | `LazyOptions`                                                                 |
| `bingox/devtools` | `connectDevtools`  | `DevtoolsEntry`, `DevtoolsOptions`, `DevtoolsRoot`, `DevtoolsSnapshot`, `DevtoolsTransport` |
| `bingox/server`   | `pipeToWritable`   | `StreamPipeEvent`, `StreamPipeOptions`                                        |

The optional `@bingox/language-service` package is documented separately because it is a development tool rather than a runtime entry.

## New in 1.6

BingoX 1.6 adds opt-in route preloading, route-level loader recovery and a stable Vite plugin hook surface. These features are adapter-level additions and do not change the 4.5 KiB browser core budget.

| Module                | Runtime names                                                                                                                                               | Type-only names                                                                                                                                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@bingox/router`      | None                                                                                                                                                        | `RouteErrorProps`, `RouteErrorView`                                                                                                                                                                                                            |
| `@bingox/vite-plugin` | `BINGO_PLUGIN_API_VERSION`, `default`                                                                                                                       | `BingoCompilerHook`, `BingoDiagnosticHook`, `BingoEndHook`, `BingoPlugin`, `BingoPluginContext`, `BingoPluginDiagnostic`, `BingoPluginEndContext`, `BingoPluginLifecycleContext`, `BingoPluginOptions`, `BingoStartHook`, `BingoTransformInfo` |
| `bingox/server`       | `asyncComponent`, `component`, `computed`, `defer`, `element`, `fragment`, `listBlock`, `renderToStream`, `renderToString`, `renderToStringAsync`, `signal` | `RenderErrorContext`, `RenderErrorHandler`, `RenderOptions`, `StreamSection`                                                                                                                                                                   |
| `bingox/hydrate`      | `component`, `computed`, `element`, `fragment`, `hydrate`, `listBlock`, `signal`                                                                            | `HydrationMismatch`, `HydrationOptions`, `RenderErrorContext`, `RenderErrorHandler`                                                                                                                                                            |

Pass `error` to `route` or `layout`, or pass `errorView` to `createRouter`. A route error view receives the failed `error`, route `params` and `query`, plus a `retry` callback. The callback retries the failed navigation without changing the previously accepted page until the loader succeeds.

## New in 1.5

BingoX 1.5.0 adds the following stable, opt-in entries. They preserve the existing 1.x runtime surface.

| Module               | Runtime names                                                                                                                                                                    | Type-only names                                                                                                                                                                                                                                                                                                   |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bingox/transaction` | `transaction`                                                                                                                                                                    | None                                                                                                                                                                                                                                                                                                              |
| `@bingox/router`     | `createRouteCache`, `createRouter`, `layout`, `loadRouteData`, `loaderPayloadScript`, `matchRoute`, `parseLoaderPayload`, `readLoaderPayload`, `route`, `serializeLoaderPayload` | `CacheLoader`, `GuardDecision`, `LayoutDefinition`, `LayoutProps`, `LoaderPayload`, `MatchedLayout`, `RouteCache`, `RouteCacheOptions`, `RouteCacheReadOptions`, `RouteDefinition`, `RouteEntry`, `RouteLoadContext`, `RouteLoader`, `RouteMatch`, `RouteProps`, `RouteTree`, `Router`, `RouterOptions`, `Routes` |
| `@bingox/store`      | `createStore`, `deepSignal`, `mutable`, `reactive`, `readonly`, `reactiveMap`, `reactiveSet`, `toRaw`                                                                            | `ReactiveMap`, `ReactiveSet`                                                                                                                                                                                                                                                                                      |

## New in 1.3

BingoX 1.3 adds these helpers to the optional forms and memory entries. They are unavailable in 1.2.0.

| Module          | Runtime names | Type-only names   |
| --------------- | ------------- | ----------------- |
| `bingox/forms`  | `createForm`  | `FormState`       |
| `bingox/memory` | `useDraft`    | `DraftController` |

- Use `createForm` to track edits, validity and pending inputs. Attach the form reference and give each field its matching name.
- Use `useDraft` inside a `Remember` scope to discard a draft or acknowledge a successful save. Capture the save callback before starting the request and invoke it only after the request succeeds.

## New in 1.2

These optional entries support [editing an order](interactive-state.md#edit-an-order) in the 1.2 starter. Keep all four vendor packages on the same version.

| Module           | Runtime names                               | Type-only names                         |
| ---------------- | ------------------------------------------- | --------------------------------------- |
| `bingox/async`   | `action`                                    | `Action`, `ActionContext`, `ActionMode` |
| `bingox/forms`   | `defineBinding`, `queryParam`, `smartInput` | `InputBinding`                          |
| `bingox/memory`  | `Remember`, `remember`                      | `RememberOptions`, `RememberProps`      |
| `bingox/compute` | `avgBy`, `countBy`, `groupBy`, `sumBy`      | None                                    |

- Create an [action](interactive-state.md#run-an-action) during setup. Use `this.signal` to cancel a request and `this.isCurrent()` to guard manual writes after an await.
- Bind [numbers, currency and query parameters](interactive-state.md#input-bindings-and-query-parameters) in JSX. Register a custom codec with `defineBinding`. The compiler emits `smartInput`.
- Use [`Remember`](interactive-state.md#restore-a-view) to scope drafts by account, record and schema version. Explicit `remember` fields accept independent storage settings.
- Declare a component-level `const` for [incremental calculations](interactive-state.md#incremental-calculations). In plain TypeScript, call the helper's `.track()` method and read the returned signal's `.value`.

## What changes in 1.1

These names are additions to the 1.0.0 surface. The [communication guide](communication.md) includes a complete component example. Use [client error boundaries](errors.md) around independently recoverable views.

| Module              | Runtime names                                                                               | Type-only names                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `bingox/components` | `Slot`, `createContext`, `createRef`, `emit`, `expose`, `inject`, `provide`, `traceContext` | `ComponentRef`, `Context`, `ContextTraceEvent`, `ContextValue`, `EventProps`, `ModelProps`, `Ref`, `Slots`, `WithRef` |
| `bingox/errors`     | `ErrorBoundary`                                                                             | `ErrorBoundaryProps`                                                                                                  |
| `bingox`            | `scopeContext`                                                                              | None                                                                                                                  |

### Share a value

```tsx
import { createContext, type ModelProps } from 'bingox/components'

const Price = createContext(12)
type Quantity = ModelProps<'units', number>
```

Call `Price.provide(value, update)` during parent setup. Descendants read with `Price.use()`. Pass an update callback only when descendants may request a change through `Price.useSetter()`. The separate `provide` and `inject` functions support low-level token, string and symbol lookups. Use [context tracing](communication-debug.md) to locate an unexpected provider. The internal `scopeContext` bridge shares ownership across entry points and is reserved for framework code.

### Name a binding

For the model above, `bind:units` supplies the `units` and `onUpdateUnits` props. The child requests an update with `emit('update:units', next)`. Ordinary events such as `emit('save', id)` map to `onSave`. Import `emit` and `expose` as named compiler macros and type the public handle with `WithRef<Handle>`. A component ref can be null after disposal. Use `Slot` for named render functions.

## 1.0.0 compatibility surface

These imports remain available. Use `import type` for type-only names. The values column includes compiler targets so generated imports can be audited too.

| Module                | Runtime names                                                                                                                                                                                                                                 | Type-only names                                                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `bingox`              | `Dependency`, `For`, `component`, `computed`, `createDependency`, `createRoot`, `derived`, `effect`, `element`, `flushSync`, `fragment`, `isTracking`, `lazy`, `listBlock`, `mount`, `nextTick`, `onCleanup`, `signal`, `template`, `untrack` | `Child`, `Component`, `DOMAttributes`, `ForProps`, `LazyOptions`, `ReadonlySignal`, `Signal`                                  |
| `bingox/forms`        | `formElement`                                                                                                                                                                                                                                 | None                                                                                                                          |
| `bingox/frame`        | `scheduleFrames`                                                                                                                                                                                                                              | `FrameOptions`, `FrameTask`                                                                                                   |
| `bingox/server`       | `asyncComponent`, `component`, `computed`, `defer`, `element`, `fragment`, `listBlock`, `renderToStream`, `renderToString`, `renderToStringAsync`, `signal`                                                                                   | `RenderOptions`, `StreamSection`                                                                                              |
| `bingox/island`       | `activateWhenVisible`                                                                                                                                                                                                                         | `Island`, `IslandOptions`                                                                                                     |
| `bingox/hydrate`      | `component`, `computed`, `element`, `fragment`, `hydrate`, `listBlock`, `signal`                                                                                                                                                              | `HydrationMismatch`, `HydrationOptions`                                                                                       |
| `bingox/embed`        | `embed`                                                                                                                                                                                                                                       | `Embedded`                                                                                                                    |
| `bingox/debug`        | `captureStore`, `computed`, `signal`, `trace`                                                                                                                                                                                                 | `TraceEvent`                                                                                                                  |
| `bingox/devtools`     | `connectDevtools`                                                                                                                                                                                                                             | None                                                                                                                          |
| `@bingox/router`      | `createRouter`, `matchRoute`                                                                                                                                                                                                                  | `GuardDecision`, `LayoutProps`, `MatchedLayout`, `RouteMatch`, `RouteProps`, `RouteTree`, `Router`, `RouterOptions`, `Routes` |
| `@bingox/store`       | `createStore`, `deepSignal`, `mutable`, `reactive`                                                                                                                                                                                            | None                                                                                                                          |
| `@bingox/store/debug` | `deepSignal`, `reactive`                                                                                                                                                                                                                      | None                                                                                                                          |
| `@bingox/vite-plugin` | `default`                                                                                                                                                                                                                                     | None                                                                                                                          |

## Choosing an entry

- **[Components](guide.md)** — use `mount(App, target)` and keep the returned disposer. Read `signal(initial).value` explicitly in plain JS. Use `derived` in a compiled component and `computed` for an explicit read-only signal. `For` supplies item and index accessors.
- **[Development](automatic.md)** — use the default import `import bingox from '@bingox/vite-plugin'`. To retain setup snapshots during an upgrade, use [`reactiveProps: false`](migration.md#check-prop-reads). Keep the plugin call in Vite's `plugins` array. Use named imports for compiler macros.
- **[State](deep.md)** — use `createStore` for shallow patches and `reactive` or `deepSignal` for nested data. Use [frame scheduling](frame.md) when work can stop between units. Use `transaction` from `bingox/transaction` when a synchronous group of writes must commit together.
- **[Navigation](router.md)** — `createRouter` owns listeners. Use `matchRoute` to match a URL without attaching a listener.
- **[Forms](forms.md)** — use JSX bindings for controls. Import `bingox/form.css` or `bingox/dense.css` for the [optional styles](form-grid.md).
- **[Server rendering](server.md)** — render the server build with a string or stream renderer and attach its matching client build with `hydrate`. Use islands for deferred activation or [embed](embedding.md) to hand a DOM container to a client component.
- **[Diagnostics](debug.md)** — opt into named debug signals and [DevTools](devtools.md) in development. `captureStore` connects the store debugger internally.

The compiler emits helpers such as `element`, `component`, `fragment`, `template`, `listBlock` and `formElement`. Use JSX in application code. `Dependency`, `createDependency` and `isTracking` target custom reactive sources.
