import { resolve } from 'node:path'
import ts from 'typescript'
import {
  compile,
  describeComponents,
  type ComponentDescription,
  toDiagnostic,
  type CompileOptions,
  type CompilerDiagnostic,
} from '@bingox/compiler'

export interface BingoLanguageServiceFile {
  readonly text: string
  readonly version?: number | string
}

export interface BingoLanguageServiceOptions {
  /** Files available to the in-memory TypeScript project. The entry file is added automatically. */
  files?: Readonly<Record<string, string | BingoLanguageServiceFile>>
  /** TypeScript settings used by the underlying language service. */
  compilerOptions?: ts.CompilerOptions
  /** Directory used for relative module and default-library resolution. */
  currentDirectory?: string
  /** Compiler settings used for BingoX JSX diagnostics. */
  bingoOptions?: Omit<CompileOptions, 'filename'>
}

export interface BingoLanguageDiagnostic {
  readonly source: 'typescript' | 'bingox'
  readonly code: string | number
  readonly category: ts.DiagnosticCategory
  readonly message: string
  readonly filename: string
  readonly start?: number
  readonly length?: number
  readonly line?: number
  readonly column?: number
  readonly hint?: string
}

export interface BingoLanguageService {
  readonly languageService: ts.LanguageService
  /** Add or replace an in-memory source and invalidate the project snapshot. */
  updateFile(filename: string, text: string, version?: number | string): void
  /** Return TypeScript and BingoX compiler diagnostics for one in-memory source. */
  getDiagnostics(filename: string): readonly BingoLanguageDiagnostic[]
  /** Return only BingoX compiler diagnostics for one source. */
  getBingoDiagnostics(filename: string): readonly CompilerDiagnostic[]
  /** Inspect exported JSX components using the current project snapshot. */
  getComponentDescriptions(filename: string): readonly ComponentDescription[]
  /** Release the TypeScript language-service and in-memory host state. */
  dispose(): void
}

type Source = { text: string; version: string }

function filePath(filename: string, currentDirectory: string) {
  return resolve(currentDirectory, filename)
}

function sourceFile(value: string | BingoLanguageServiceFile, revision = 0): Source {
  const file = typeof value === 'string' ? { text: value } : value
  // TypeScript reuses a source tree when its script version matches, even across project edits.
  return { text: file.text, version: `${revision}:${file.version ?? 0}` }
}

function diagnosticFile(diagnostic: ts.Diagnostic, currentDirectory: string) {
  const file = diagnostic.file?.fileName ?? ''
  return file || currentDirectory
}

function typeDiagnostic(
  diagnostic: ts.Diagnostic,
  currentDirectory: string,
): BingoLanguageDiagnostic {
  const filename = diagnosticFile(diagnostic, currentDirectory)
  const lineAndCharacter =
    diagnostic.file && diagnostic.start !== undefined
      ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start)
      : undefined
  return {
    source: 'typescript',
    code: diagnostic.code,
    category: diagnostic.category,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
    filename,
    ...(diagnostic.start === undefined ? {} : { start: diagnostic.start }),
    ...(diagnostic.length === undefined ? {} : { length: diagnostic.length }),
    ...(lineAndCharacter
      ? { line: lineAndCharacter.line + 1, column: lineAndCharacter.character }
      : {}),
  }
}

/** Create an in-memory TypeScript service with structured BingoX compiler diagnostics. */
export function createBingoLanguageService(
  entryFilename: string,
  entryText: string,
  options: BingoLanguageServiceOptions = {},
): BingoLanguageService {
  const currentDirectory = resolve(options.currentDirectory ?? process.cwd())
  const files = new Map<string, Source>()
  for (const [filename, value] of Object.entries(options.files ?? {}))
    files.set(filePath(filename, currentDirectory), sourceFile(value))
  const entry = filePath(entryFilename, currentDirectory)
  files.set(entry, sourceFile(entryText))
  let projectVersion = 0
  let disposed = false
  const defaults: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    allowJs: false,
    strict: true,
    skipLibCheck: true,
    ...options.compilerOptions,
  }
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => defaults,
    getCurrentDirectory: () => currentDirectory,
    getDefaultLibFileName: (settings) => ts.getDefaultLibFilePath(settings),
    getScriptFileNames: () => [...files.keys()],
    getScriptVersion: (filename) =>
      files.get(filePath(filename, currentDirectory))?.version ?? 'missing',
    getScriptSnapshot: (filename) => {
      const path = filePath(filename, currentDirectory)
      const value = files.get(path)?.text ?? ts.sys.readFile(path)
      return value === undefined ? undefined : ts.ScriptSnapshot.fromString(value)
    },
    fileExists: (filename) => {
      const path = filePath(filename, currentDirectory)
      return files.has(path) || ts.sys.fileExists(path)
    },
    readFile: (filename) => {
      const path = filePath(filename, currentDirectory)
      return files.get(path)?.text ?? ts.sys.readFile(path)
    },
    // Match createProgram for workspace links. An editor may have an
    // in-memory file at the linked path that must win over the disk file.
    realpath: (filename) => {
      const path = filePath(filename, currentDirectory)
      return files.has(path) ? path : (ts.sys.realpath?.(path) ?? path)
    },
    readDirectory: ts.sys.readDirectory,
    getNewLine: () => ts.sys.newLine,
    getProjectVersion: () => String(projectVersion),
  }
  const registry = ts.createDocumentRegistry()
  const languageService = ts.createLanguageService(host, registry)
  const resolveFile = (filename: string) => filePath(filename, currentDirectory)
  const requireLive = () => {
    if (disposed) throw new Error('BingoX language service has been disposed')
  }
  const collectBingoDiagnostics = (filename: string) => {
    requireLive()
    const source = files.get(resolveFile(filename))?.text
    const diagnostics: { diagnostic: CompilerDiagnostic; category: ts.DiagnosticCategory }[] = []
    if (source === undefined) return diagnostics
    const normalized = filename.replaceAll('\\', '/')
    try {
      compile(source, {
        ...options.bingoOptions,
        filename: normalized,
        onWarning(diagnostic) {
          diagnostics.push({ diagnostic, category: ts.DiagnosticCategory.Warning })
          options.bingoOptions?.onWarning?.(diagnostic)
        },
      })
    } catch (error) {
      diagnostics.push({
        diagnostic: toDiagnostic(error, normalized),
        category: ts.DiagnosticCategory.Error,
      })
    }
    return diagnostics
  }
  return {
    languageService,
    updateFile(filename, text, version = 0) {
      requireLive()
      files.set(resolveFile(filename), sourceFile({ text, version }, ++projectVersion))
    },
    getBingoDiagnostics(filename) {
      return collectBingoDiagnostics(filename).map(({ diagnostic }) => diagnostic)
    },
    getComponentDescriptions(filename) {
      requireLive()
      const program = languageService.getProgram()
      const file = program?.getSourceFile(resolveFile(filename))
      if (!program || !file) return []
      return describeComponents(file.text, {
        filename: file.fileName,
        communication: true,
        project: { ts, program },
      })
    },
    getDiagnostics(filename) {
      requireLive()
      const path = resolveFile(filename)
      const diagnostics = [
        ...languageService.getSyntacticDiagnostics(path),
        ...languageService.getSemanticDiagnostics(path),
      ].map((diagnostic) => typeDiagnostic(diagnostic, currentDirectory))
      const bingo = collectBingoDiagnostics(filename).map(({ diagnostic, category }) => ({
        source: 'bingox' as const,
        code: diagnostic.code,
        category,
        message: diagnostic.message,
        hint: diagnostic.hint,
        filename: diagnostic.filename,
        ...(diagnostic.line === undefined ? {} : { line: diagnostic.line }),
        ...(diagnostic.column === undefined ? {} : { column: diagnostic.column }),
      }))
      return [...diagnostics, ...bingo]
    },
    dispose() {
      if (disposed) return
      disposed = true
      languageService.dispose()
      files.clear()
    },
  }
}
