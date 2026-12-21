import { expect, it } from 'vitest'
import { compile, toDiagnostic, type CompilerDiagnostic } from '@bingox/compiler'

function fail(source: string, filename = 'src/Order Form.tsx') {
  try {
    compile(source, { filename })
  } catch (error) {
    const diagnostic = toDiagnostic(error)
    expect(error).toHaveProperty('diagnostic', diagnostic)
    expect(diagnostic.filename).toBe(filename)
    expect(JSON.parse(JSON.stringify(diagnostic))).toEqual(diagnostic)
    return {
      error: error as Error & { code: string; loc?: { line: number; column: number } },
      diagnostic,
    }
  }
  throw new Error('Expected a compiler error for ' + source)
}

const cases: [CompilerDiagnostic['code'], string, RegExp][] = [
  ['BINGO_SPREAD', 'const Page=()=> <div {...props}/>', /title=/],
  ['BINGO_BINDING', 'function Page(){const x=1;return <input bind:value={x}/>}', /writable/],
  [
    'BINGO_DERIVED_WRITE',
    "import {derived as calc} from 'bingox';function Page(){const x=calc(()=>1);x++}",
    /source state/,
  ],
  [
    'BINGO_DERIVED_BINDING',
    "import {derived} from 'bingox';function Page(){const x=derived(()=>1);return <input bind:value={x}/>}",
    /one-way/,
  ],
  ['BINGO_DESTRUCTURE', 'function Page(){let x=0; [x]=[2]}', /temporary/],
  ['BINGO_REF', 'const Page=()=> <input ref="text"/>', /callback/],
  ['BINGO_EVENT', 'const Page=()=> <button onclick={handler}/>', /onClick=/],
  ['BINGO_ATTRIBUTE', 'const Page=()=> <div title={}/>', /non-empty/],
  ['BINGO_TAG', 'const Page=()=> <ns:tag/>', /namespaced/],
  ['BINGO_CHILD', 'const Page=()=> <div>{...items}</div>', /items/],
]
it.each(cases)(
  'provides an actionable %s code without parsing the code frame',
  (code, source, hint) => {
    const { diagnostic, error } = fail(source)
    expect(diagnostic.code).toBe(code)
    expect(diagnostic.hint).toMatch(hint)
    expect(diagnostic.line).toBe(1)
    expect(diagnostic.column).toBeGreaterThanOrEqual(0)
    expect(diagnostic.message).not.toContain('\n')
    expect(error.stack).toBeTruthy()
    expect(error.message).toContain('^')
    expect(error.code).toMatch(/^BABEL_/)
  },
)

it('preserves the parser location and the original filename without exposing source lines', () => {
  const { diagnostic, error } = fail('function Page() {\n  const x = ;\n}', 'src/My view.tsx')
  expect(error.code).toBe('BABEL_PARSE_ERROR')
  expect(error.loc).toMatchObject({ line: 2, column: 12 })
  expect(diagnostic).toMatchObject({ code: 'BINGO_SYNTAX', line: 2, column: 12 })
  expect(diagnostic.message).not.toContain('src/My view.tsx')
  expect(diagnostic.message).not.toContain('const x')
  expect(toDiagnostic(error, 'virtual:page.tsx').filename).toBe('virtual:page.tsx')
})

it('keeps precise source coordinates for a transformed identifier', () => {
  const { diagnostic } = fail(
    "import {derived} from 'bingox'\nfunction Page() {\n const x=derived(()=>1)\n x++\n}",
  )
  expect(diagnostic).toMatchObject({ code: 'BINGO_DERIVED_WRITE', line: 4, column: 1 })
})

it('handles unknown failures without inventing a source location', () => {
  const report = toDiagnostic(new Error('Unexpected plugin failure\n  details'), 'Page.jsx')
  expect(report).toMatchObject({
    code: 'BINGO_COMPILE',
    message: 'Unexpected plugin failure',
    filename: 'Page.jsx',
  })
  expect(report).not.toHaveProperty('line')
  expect(report).not.toHaveProperty('column')
  expect(toDiagnostic(null).code).toBe('BINGO_COMPILE')
})

it('suggests matching tags for broken JSX', () => {
  const { diagnostic } = fail('const View = () => <div></span>', 'Component.tsx')
  expect(diagnostic.code).toBe('BINGO_SYNTAX')
  expect(diagnostic.hint).toMatch(/closing JSX tags/)
  expect(diagnostic.message).not.toContain('Component.tsx')
})

it('points to the offending JSX attribute on a separate line', () => {
  const { diagnostic } = fail(
    'const Page = () => (\n  <input\n    title="name"\n    bind:bad={name}\n  />\n)',
  )
  expect(diagnostic).toMatchObject({ code: 'BINGO_BINDING', line: 4, column: 4 })
})

it('keeps an attached diagnostic stable when a toolchain re-reads it', () => {
  const { error, diagnostic } = fail('const Page = () => <input bind:bad={name}/>')
  expect(toDiagnostic(error)).toEqual(diagnostic)
  expect(toDiagnostic(error, 'virtual:page.tsx')).toEqual({
    ...diagnostic,
    filename: 'virtual:page.tsx',
  })
})
