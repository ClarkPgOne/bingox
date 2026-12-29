# Compiler diagnostics

The [starter](getting-started.md#create-an-app) bundles the compiler into its Vite plugin. The direct `@bingox/compiler` imports below are for tooling developed in the [framework workspace](../README.md#run-the-playground).

The compiler throws on the first failure. A build tool or editor can use `toDiagnostic` from `@bingox/compiler` to show a concise message and a repair hint. Use the stable `code` for program logic. Message wording can change.

```ts
import { compile, toDiagnostic } from '@bingox/compiler'

try {
  compile('function Page() { const n = 0; return <input bind:value={n}/> }', {
    filename: 'src/Page.tsx',
  })
} catch (error) {
  const report = toDiagnostic(error)
  console.log(JSON.stringify(report))
  if (report.code === 'BINGO_BINDING') {
    console.log('Use a writable field for a two-way binding.')
  }
}
```

For this example, changing `const n = 0` to `let n = 0` makes the input writable. If the value is display-only, use `value={n}`.

## Report format

Every `CompilerDiagnostic` has a string `code`, a short `message`, a suggested `hint` and a `filename`. Where available, `line` starts at 1 and `column` starts at 0, matching Babel. Both refer to the source construct associated with the error. Add one to the column for a one-based editor display. An optional second argument to `toDiagnostic(error, filename)` overrides the displayed filename.

The original compiler error retains its Babel code, message, stack and source frame. Its `diagnostic` property holds the structured report. Serialize the report alone to omit the stack and frame from logs. The compiler does not apply suggested edits or perform TypeScript type checking.

## Vite plugin integration

The Vite plugin can forward the same JSON-safe report to an editor, build dashboard or test reporter before it formats the error for Vite. The callback runs only when a JSX or TSX transform fails. The original transform error still reaches Vite after the callback returns.

```ts
import bingo from '@bingox/vite-plugin'

const plugin = bingo({
  onDiagnostic(report) {
    console.error(`${report.filename}:${report.line ?? 1}:${(report.column ?? 0) + 1}`, report.code)
  },
})
```

Keep the callback side effect free and use `report.code` for filtering. The callback receives the source filename used by Vite, while direct compiler calls can override the filename passed to `toDiagnostic`.

### Stable plugin hooks

The Vite plugin exposes `BINGO_PLUGIN_API_VERSION` and the
`BingoPluginOptions`, `BingoPluginContext`, `BingoTransformInfo` and
`BingoCompilerHook` types. The returned plugin has the same value as its
read-only `apiVersion` property. Use these types when a build integration wraps
the plugin so it can check the major hook contract without inspecting generated
code.

```ts
import bingo, { BINGO_PLUGIN_API_VERSION, type BingoCompilerHook } from '@bingox/vite-plugin'

const onTransform: BingoCompilerHook = (info) => {
  console.log(info.filename, info.ssr ? 'server' : 'client', info.code.length)
}

const plugin = bingo({ onTransform })
if (plugin.apiVersion !== BINGO_PLUGIN_API_VERSION) {
  throw new Error('Unsupported BingoX plugin API')
}
```

`onTransform` runs after each matching JSX or TSX transform succeeds. Its
`BingoTransformInfo` includes the original module ID, source filename, query,
project-relative module name, Vite command and mode, SSR and compiled flags,
generated code and source map. The context and event object are read-only. The
hook is observational and cannot replace generated output.

`onDiagnostic` receives the same context as its second argument. Both observer
callbacks are isolated from the build. An exception in a callback is ignored so
the compiler result or original Vite diagnostic remains authoritative.

The plugin lifecycle has two additional optional hooks. `onStart` runs before the first module transform and receives a frozen `BingoPluginLifecycleContext`. `onEnd` runs after a Vite build and receives the same context plus an `error` field, which is `null` for a successful build. Hooks run in start, transform and end order for one build. Their exceptions are ignored so telemetry cannot change compilation. Set `expectedApiVersion` to the major version your integration supports. A mismatch throws during `configResolved`, before transforms begin.

```ts
const plugin = bingo({
  expectedApiVersion: BINGO_PLUGIN_API_VERSION,
  onStart: ({ projectRoot }) => metrics.begin(projectRoot),
  onEnd: ({ error }) => metrics.finish(error),
})
```

## Codes

| Code                      | Suggested repair                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BINGO_FORM_BINDING`      | Use one compatible binding. For [committed text](forms.md#committed-text), check the input type and remove competing value writes.                                                                             |
| `BINGO_COMPONENT_BINDING` | Bind a writable target to one model name and remove competing props or update listeners.                                                                                 |
| `BINGO_PROP_BINDING`      | Treat props as read-only. Emit an update or use a writable signal.                                                                                                       |
| `BINGO_CONTEXT_READ`      | Declare a read as `const value = Token.use()` and request updates with `Token.useSetter()` when the provider grants them.                                                |
| `BINGO_COMMUNICATION`     | Call `emit` or `expose` in a component with zero or one props parameter.                                                                                                 |
| `BINGO_EXPOSE`            | Expose one handle directly in the component setup body.                                                                                                                  |
| `BINGO_ACTION`            | Supply an [action handle](interactive-state.md#run-an-action) in braces on a button. Remove competing `onClick` and `aria-busy` attributes.                              |
| `BINGO_STATE_MACRO`       | Use a component-level `let` for `remember` or `queryParam` and a `const` for [aggregates](interactive-state.md#incremental-calculations) with a collection and selector. |
| `BINGO_PASSWORD_STATE`    | Keep a password in a separate local `let` outside remembered or URL state.                                                                                               |
| `BINGO_BINDING`           | Use `bind:value` or `bind:checked` with a component-local `let` or a writable property.                                                                                  |
| `BINGO_DERIVED_BINDING`   | Bind the input to writable source state or display the derived value with `value={total}`.                                                                               |
| `BINGO_DERIVED_WRITE`     | Change the inputs of the calculation instead of assigning to its result.                                                                                                 |
| `BINGO_DESTRUCTURE`       | Destructure into temporary names, then assign to reactive variables individually.                                                                                        |
| `BINGO_SPREAD`            | Use [known keys or component rest](communication.md#forwarding-jsx-attributes). Keep binding targets, `key`, `ref` and children explicit.                                                                                                                  |
| `BINGO_ATTRIBUTE`         | Supply a value for an empty attribute expression.                                                                                                                        |
| `BINGO_EVENT`             | Pass a callback in braces to a camelCase event such as `onClick`.                                                                                                        |
| `BINGO_REF`               | Pass a callback such as `ref={captureNode}`.                                                                                                                             |
| `BINGO_TAG`               | Use a supported tag or component name.                                                                                                                                   |
| `BINGO_CHILD`             | Render child expressions in braces without a JSX spread.                                                                                                                 |
| `BINGO_SYNTAX`            | Check the parser location, matching JSX tags and delimiters.                                                                                                             |
| `BINGO_COMPILE`           | Inspect the underlying compiler error and plugin configuration.                                                                                                          |

These codes cover compilation. A runtime exception from a component, a failed request or an asynchronous effect is outside this API.

## Check two-way bindings before an edit

The compiler checks native controls and component models for read-only targets. For example, `<input bind:value={total.value} />` fails when `total` is a `computed` handle. Use `value={total.value}` to display the result or bind a writable input to the calculation.

A locally defined context also protects nested fields. With `const profile = Profile.use()`, bind a writable draft or call the authorized setter from an event handler. A target such as `<Field bind:value={profile.name} />` reports `BINGO_CONTEXT_READ` when the compiler can resolve the context in that module. The check follows constant aliases, nested object and array destructuring, and optional property reads. Rest copies can replace their own fields, but their nested records still belong to the context. Defaults and other expressions that can supply a separate writable draft may require a runtime check. Unknown imports can expose unrelated methods called `use()`. Runtime checks still protect read-only context views across modules.

### Keyed map warnings

The 1.9 development compiler reports `BINGO_KEYED_MAP` for a recognizable keyed map that must keep ordinary mapping behavior. Vite shows the warning during development. Direct callers can supply `compile(source, { onWarning: diagnostic => console.warn(diagnostic.hint) })`. Use a [stable row key](automatic.md#reusing-rows) or an explicit `For` for complex row renderers. This warning leaves JavaScript evaluation intact.

## Describe component exports

Use `describeComponents` in editors, documentation generators or coding assistants. It parses a JSX or TSX source string without evaluating the module, following imports or loading Babel configuration.

```ts
import { describeComponents } from '@bingox/compiler'

const source = `export function Badge(p: { name: string, count?: number }) {
  return <strong>{p.name} {p.count}</strong>
}`
const [badge] = describeComponents(source, { filename: 'Badge.tsx' })
console.log(badge.exportName, badge.props)
```

The result is an array in export order. Each entry has `name`, `exportName`, `filename`, `line`, `column` and `props`. Coordinates use the same convention as diagnostics. Each prop has a name, its TypeScript type as source text and a `required` flag. Here `name` is required and `count` is optional.

Discovery covers local synchronous JSX functions, capitalized named exports, aliases and default exports. Inline object types and simple local interfaces and type aliases are supported. An empty array means no declared parameters or properties. A `null` contract means the tool could not resolve the props locally, for example when the type is imported, inherited or generic. Parser failures use the same diagnostic format as compilation.

### Project-wide prop types

When you already have a TypeScript project, pass its program and matching TypeScript module to resolve imported types, inherited properties and generic instantiations. The compiler has an optional TypeScript peer dependency. The default source-only path does not load it.

```ts
import * as ts from 'typescript'
import { describeComponents } from '@bingox/compiler'

const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile)
if (config.error) throw new Error('Cannot read tsconfig.json')
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd())
const program = ts.createProgram(parsed.fileNames, parsed.options)
const file = program.getSourceFile('src/Card.tsx')
if (!file) throw new Error('Card.tsx is missing from the project')
const cards = describeComponents(file.text, {
  filename: file.fileName,
  project: { ts, program },
})
```

Reuse the same program for multiple files. An absent file or a stale source string raises a diagnostic. The project path prints each prop's type using the checker, so optional values can include `undefined` under strict null checks. The 1.9 development compiler describes finite unions with a combined prop list and optional `branches` arrays. Inspect each branch for conditional requirements. Free type parameters and open index signatures can still produce `null`. A statically known literal default appears as source text in `defaultValue`. Check the project's own TypeScript diagnostics before consuming the metadata. Discovery still covers only JSX functions defined and exported by the supplied file.

For an optional props parameter, the reported requirements apply when an object is supplied. Finite overloads with one object parameter each contribute alternatives in signature order. Check each branch separately before generating controls. An open index, a generic overload or a signature without a usable object can leave the contract unresolved. Literal defaults from destructuring and direct nullish fallbacks such as `p?.['size'] ?? (4 as const)` are safe to display. Computed keys and interpolated defaults stay unspecified.

### Communication metadata

Pass `{ communication: true }` to `describeComponents` to add a `communication` object to each description. The ordinary response is unchanged. This example inspects source without executing the module.

```ts
const [field] = describeComponents(source, { filename: 'Field.tsx', communication: true })
const events = field.communication?.events
```

Source-only descriptions list literal names in source order, without duplicates. `events` lists calls to `emit`, including `update:value`. `models` contains their update keys such as `value`. `slots` lists named `Slot` outlets. `exposes` lists explicit fields and methods on an object passed to `expose`. The arrays `provides`, `consumes` and `setters` identify context variables used with `provide`, `use` and `useSetter` respectively.

The compiler follows named macro imports, aliases and locally created tokens. For an imported context, pass a TypeScript project so the checker can verify the token type. Dynamic names, spreads and arbitrary helper calls may be absent. The report describes usage sites. Refer to the type-checked props for payload contracts.

In 1.9 project mode, enable `communication: true` to infer compatible prop and update-listener pairs within the same alternative. For example, `value: string` and `onUpdateValue(next: string)` imply the `value` model. A change event alone is insufficient. `communication.modelDetails` distinguishes declared and inferred pairs. Optional zero-based `branches` identify the alternatives that accept a binding. `eventSignatures` records listener parameters and optional branch indices. The language service exposes the same data through `getComponentDescriptions(filename)`. Continue to run TypeScript for actual call-site errors.

Inference requires a matching value type and a single required payload. A callback that depends on a particular `this` receiver or accepts an unsafe nested `any` can still appear in the event signatures without qualifying as a model. The [UI metadata check](../scripts/check-ui-metadata.mjs) compares each catalogued component with both the compiler and the [language service](language-service.md). It checks branch requirements, payloads, models and static defaults against the independent UI project.
