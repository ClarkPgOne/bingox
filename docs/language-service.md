# TypeScript language service

The optional `@bingox/language-service` package provides a small in-memory bridge for editors, test runners and build integrations. It does not replace the Vite plugin. The Vite plugin compiles a module for a build, while this package keeps a set of source snapshots and returns diagnostics without writing files.

Install the package with TypeScript in the host editor or tool. TypeScript is an optional peer dependency and is never bundled into the browser runtime.

```ts
import ts from 'typescript'
import { createBingoLanguageService } from '@bingox/language-service'

const service = createBingoLanguageService('src/App.tsx', source, {
  files: { 'src/jsx.d.ts': jsxTypes },
  compilerOptions: { jsx: ts.JsxEmit.Preserve },
})

const diagnostics = service.getDiagnostics('src/App.tsx')
service.updateFile('src/App.tsx', nextSource)
const components = service.getComponentDescriptions('src/App.tsx')
service.dispose()
```

`getDiagnostics` returns ordinary TypeScript syntax and semantic diagnostics with `source: "typescript"`, followed by structured BingoX compiler warnings and errors with `source: "bingox"`. For example, cloning an automatically reactive object with `structuredClone` produces `BINGO_REACTIVE_CLONE` with `ts.DiagnosticCategory.Warning`. Compilation failures use `ts.DiagnosticCategory.Error`. Entries retain the compiler code, message, hint and source coordinates when available. `getBingoDiagnostics` returns only the compiler diagnostics and is useful when TypeScript handles JSX typing elsewhere. Both methods forward warnings to `bingoOptions.onWarning` once per warning for each request.

`getComponentDescriptions` uses the current TypeScript project to inspect exported components, their props and their model bindings. Pass edits to imported types through `updateFile` too. Each call refreshes the edited source even if the editor reuses a version number or string.

The service is intentionally in-memory. Call `updateFile` when an editor snapshot changes and dispose it when the project closes. Relative files are resolved from `currentDirectory`, which defaults to the process directory. The service does not execute code or resolve browser modules at runtime.
