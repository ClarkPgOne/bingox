import { expect, it, vi } from 'vitest'
import { compile, type CompilerDiagnostic } from '@bingox/compiler'

it('explains native cloning of automatic form state without rewriting the call', () => {
  const onWarning = vi.fn<(d: CompilerDiagnostic) => void>()
  const source = `function Editor() {
   'use bingox'
   const initial={lines:[]}
   const saved=structuredClone(initial)
   let rows=[]
   const other=structuredClone(rows)
   return <span>{saved.lines.length+other.length}</span>
 }`
  const { code } = compile(source, { filename: 'Editor.tsx', onWarning })
  expect(onWarning.mock.calls.map(([w]) => w.line)).toEqual([4, 6])
  expect(onWarning).toHaveBeenCalledWith(
    expect.objectContaining({
      code: 'BINGO_REACTIVE_CLONE',
      filename: 'Editor.tsx',
      hint: expect.stringContaining('@bingox/store'),
    }),
  )
  expect(code).toContain('structuredClone(')
  expect(compile(source, { filename: 'Editor.tsx' }).code).toBe(code)
})

it('leaves ordinary data, scalar state, shadowed calls and explicit unwrapping alone', () => {
  const onWarning = vi.fn()
  compile(
    `
 function Plain() {const initial={lines:[]}; return structuredClone(initial)}
 function Auto(structuredClone) {'use bingox';const initial={lines:[]}; return structuredClone(initial)}
 function Other() {'use bingox'; let count=0;const initial={lines:[]}
 structuredClone(count);structuredClone(initial.lines.length);structuredClone(toRaw(initial));return <span/>}
 `,
    { onWarning },
  )
  expect(onWarning).not.toHaveBeenCalled()
})
