import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { compile, type CompilerDiagnostic } from '@bingox/compiler'
import { createBingoLanguageService } from '@bingox/language-service'

const jsxTypes = `declare namespace JSX { interface IntrinsicElements { div: any } }`

it('reports structured TypeScript and BingoX diagnostics from an in-memory TSX file', () => {
  const service = createBingoLanguageService(
    'Component.tsx',
    'function App() { return <div title={} /> }',
    { files: { 'jsx.d.ts': jsxTypes } },
  )
  const bingo = service.getBingoDiagnostics('Component.tsx')
  expect(bingo[0]).toMatchObject({ code: 'BINGO_ATTRIBUTE', filename: 'Component.tsx', line: 1 })
  expect(service.getDiagnostics('Component.tsx')).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: 'bingox',
        code: 'BINGO_ATTRIBUTE',
        category: ts.DiagnosticCategory.Error,
      }),
    ]),
  )
  service.dispose()
})

it('uses the TypeScript project path for linked dependency types without losing overlays', () => {
  const root = mkdtempSync(join(tmpdir(), 'bingox-linked-ui-'))
  const pkg = join(root, 'vendor')
  const linked = join(root, 'node_modules', 'widget')
  const source = "import type { Item } from 'widget'; const x: Item = 'overlay'"
  const options = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
  }
  try {
    mkdirSync(pkg)
    mkdirSync(join(root, 'node_modules'))
    writeFileSync(join(pkg, 'index.d.ts'), 'export type Item = number')
    symlinkSync(pkg, linked, 'junction')
    const file = join(root, 'Entry.tsx')
    writeFileSync(file, source)
    const project = ts.createProgram([file], options)
    const service = createBingoLanguageService(file, source, {
      currentDirectory: root,
      compilerOptions: options,
    })
    try {
      const dependency = (program: ts.Program) =>
        program
          .getSourceFiles()
          .find(
            (f) => f.fileName.endsWith('/index.d.ts') && f.fileName.includes('bingox-linked-ui-'),
          )?.fileName
      const expected = dependency(project)
      expect(expected).toBeTruthy()
      expect(dependency(service.languageService.getProgram()!)).toBe(expected)
      service.updateFile(join(linked, 'index.d.ts'), 'export type Item = string')
      expect(service.getDiagnostics(file)).toEqual([])
    } finally {
      service.dispose()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('updates a file and keeps language-service diagnostics in memory', () => {
  const service = createBingoLanguageService('Component.tsx', 'const count: string = 1', {
    files: { 'jsx.d.ts': jsxTypes },
  })
  expect(service.getDiagnostics('Component.tsx')).toEqual(
    expect.arrayContaining([expect.objectContaining({ source: 'typescript', code: 2322 })]),
  )
  service.updateFile('Component.tsx', 'const count: string = "ready"')
  expect(service.getDiagnostics('Component.tsx')).toEqual([])
  service.dispose()
  expect(() => service.getDiagnostics('Component.tsx')).toThrow(/disposed/)
})

it('refreshes imported model metadata and local exports when an editor repeats versions', () => {
  const source = `import type { Props } from './props'
    export function Widget(p: Props) { return <div /> }`
  const label = 'export interface Props { label: string }'
  const service = createBingoLanguageService('Widget.tsx', source, {
    files: {
      'jsx.d.ts': jsxTypes,
      'props.ts': { text: label, version: 'same' },
      'Use.tsx': `import { Widget } from './Widget'
        const view = <Widget label="Choice" />`,
    },
  })
  const widget = () => service.getComponentDescriptions('Widget.tsx')[0]
  try {
    expect(widget().props).toEqual([{ name: 'label', type: 'string', required: true }])
    expect(service.getDiagnostics('Use.tsx')).toEqual([])
    service.updateFile(
      'props.ts',
      'export interface Props { value: number; onUpdateValue(v: number): void }',
      'same',
    )
    expect(widget().communication?.models).toEqual(['value'])
    expect(service.getDiagnostics('Use.tsx')).toContainEqual(
      expect.objectContaining({ source: 'typescript', code: 2322 }),
    )
    service.updateFile('props.ts', label, 'same')
    expect(widget().communication?.models).toEqual([])
    expect(service.getDiagnostics('Use.tsx')).toEqual([])
    service.updateFile('Widget.tsx', source.replace('Widget', 'Editor'), 0)
    expect(widget().exportName).toBe('Editor')
    service.updateFile('Widget.tsx', source, 0)
    expect(widget().exportName).toBe('Widget')
  } finally {
    service.dispose()
  }
})

it('preserves reactive clone warnings and forwards each warning once per request', () => {
  const source = `export function Editor() {
    'use bingox'
    const order = { qty: 1 }
    const copy = structuredClone(order)
    return <div />
  }`
  const warnings: CompilerDiagnostic[] = []
  compile(source, { filename: 'Editor.tsx', onWarning: (warning) => warnings.push(warning) })
  expect(warnings).toEqual([expect.objectContaining({ code: 'BINGO_REACTIVE_CLONE', line: 4 })])
  const onWarning = vi.fn()
  const service = createBingoLanguageService('Editor.tsx', source, {
    files: { 'jsx.d.ts': jsxTypes },
    bingoOptions: { onWarning },
  })
  try {
    expect(service.getBingoDiagnostics('Editor.tsx')).toEqual(warnings)
    expect(onWarning).toHaveBeenCalledExactlyOnceWith(warnings[0])
    expect(service.getDiagnostics('Editor.tsx')).toEqual([
      { ...warnings[0], source: 'bingox', category: ts.DiagnosticCategory.Warning },
    ])
    expect(onWarning).toHaveBeenCalledTimes(2)
    service.updateFile('Editor.tsx', source.replace("'use bingox'", ''), 0)
    expect(service.getDiagnostics('Editor.tsx')).toEqual([])
    expect(onWarning).toHaveBeenCalledTimes(2)
  } finally {
    service.dispose()
  }
})
