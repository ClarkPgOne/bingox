import { expect, it } from 'vitest'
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
      expect.objectContaining({ source: 'bingox', code: 'BINGO_ATTRIBUTE' }),
    ]),
  )
  service.dispose()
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
