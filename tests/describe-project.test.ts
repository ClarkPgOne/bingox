import { describeComponents } from '@bingox/compiler'
import { createBingoLanguageService } from '@bingox/language-service'
import ts from 'typescript'
import { expect, it } from 'vitest'

const model = `
  export type Model<T> =
    | { value: T; onUpdateValue: (next: T) => void; defaultValue?: never }
    | { defaultValue?: T; value?: never; onUpdateValue?: (next: T) => void }
`

it('keeps controlled unions and event signatures aligned with the current editor project', () => {
  const source = `
    import type { Model } from './model'
    type Choice = (Model<string> & { multiple?: false }) | (Model<string[]> & { multiple: true })
    export function Select(p: Choice & { label: string; onCommit?(id: number, text?: string): void }) {
      return <div />
    }
  `
  const service = createBingoLanguageService('Select.tsx', source, {
    files: {
      'model.ts': model,
      'jsx.d.ts': 'declare namespace JSX { interface IntrinsicElements { div: any } }',
      'Use.tsx': `import { Select } from './Select'
        const bad = <Select label="Choose" value="one" />`,
    },
  })
  try {
    const [select] = service.getComponentDescriptions('Select.tsx')
    const filename = select.filename
    const project = { ts, program: service.languageService.getProgram()! }
    expect(describeComponents(source, { filename, project, communication: true })).toEqual([select])
    expect(describeComponents(source, { filename, project })[0]).not.toHaveProperty('communication')
    expect(select.props).toEqual(
      expect.arrayContaining([
        { name: 'label', type: 'string', required: true },
        expect.objectContaining({ name: 'value', required: false }),
        expect.objectContaining({ name: 'multiple', required: false }),
      ]),
    )
    const branches = select.branches!
    expect(branches).toHaveLength(4)
    const bound = branches
      .map((props, index) => ({ props, index }))
      .filter(({ props }) => props.some((p) => p.name === 'value' && p.required))
    expect(bound).toHaveLength(2)
    expect(select.communication?.models).toEqual(['value'])
    expect(select.communication?.modelDetails).toEqual([
      { name: 'value', origin: 'inferred', branches: bound.map((b) => b.index) },
    ])
    for (const { props, index } of bound) {
      const multiple = props.find((p) => p.name === 'multiple')!.required
      const type = multiple ? 'string[]' : 'string'
      expect(props).toContainEqual({ name: 'value', type, required: true })
      expect(props).toContainEqual(
        expect.objectContaining({ name: 'onUpdateValue', required: true }),
      )
      expect(select.communication?.eventSignatures).toContainEqual({
        listener: 'onUpdateValue',
        parameters: [{ name: 'next', type }],
        branch: index,
      })
    }
    expect(select.communication?.eventSignatures).toContainEqual({
      listener: 'onCommit',
      branch: 0,
      parameters: [
        { name: 'id', type: 'number' },
        { name: 'text', type: 'string | undefined', optional: true },
      ],
    })
    expect(service.getDiagnostics('Use.tsx')).toContainEqual(
      expect.objectContaining({
        source: 'typescript',
        message: expect.stringContaining('onUpdateValue'),
      }),
    )
    service.updateFile('model.ts', 'export type Model<T> = { value: T }')
    expect(service.getComponentDescriptions('Select.tsx')[0].communication?.models).toEqual([])
    expect(service.getDiagnostics('Use.tsx')).toEqual([])
    expect(service.getComponentDescriptions('Absent.tsx')).toEqual([])
  } finally {
    service.dispose()
  }
  expect(() => service.getComponentDescriptions('Select.tsx')).toThrow(/disposed/)
})

it('separates literal emits from compatible callback pairs, including named models', () => {
  const source = `
    import { emit as send } from 'bingox/components'
    type Events = { save: [id: number, text: string]; update: [next: boolean] }
    function Editor(p: {
      value: number; onUpdateValue(next: number): void
      open?: boolean; onUpdateOpen?(...args: Events['update']): void
      onSave?: (...args: Events['save']) => void
    }) {
      send('update:value', 1)
      return <div />
    }
    export { Editor as Field }
    export default Editor
  `
  const service = createBingoLanguageService('Editor.tsx', source)
  try {
    const [named, primary] = service.getComponentDescriptions('Editor.tsx')
    expect(named.communication).toEqual(primary.communication)
    expect(named.communication).toMatchObject({
      events: ['update:value'],
      models: ['value', 'open'],
      modelDetails: [
        { name: 'value', origin: 'declared' },
        { name: 'open', origin: 'inferred' },
      ],
    })
    expect(named.communication?.eventSignatures).toContainEqual({
      listener: 'onSave',
      parameters: [{ name: 'args', type: '[id: number, text: string]', rest: true }],
    })
    expect(describeComponents(source, { communication: true })[0].communication?.models).toEqual([
      'value',
    ])
  } finally {
    service.dispose()
  }
})

it('does not infer models across branches, ambiguous signatures or unsafe payloads', () => {
  const service = createBingoLanguageService(
    'Bad.tsx',
    `
    export function Split(p: { id: number } | { onUpdateId(id: number): void }) { return <div /> }
    export function Wrong(p: {
      value: number; onChange(next: number): void; onUpdateValue(next: string): void
      key: string; onUpdateKey(key: string): void
      broad: 1; onUpdateBroad(n: number): void
      narrow: string; onUpdateNarrow(n: "one"): void
      nullable?: string | null; onUpdateNullable(n: string): void
      unsafe: any; onUpdateUnsafe(n: any): void
      unknown: string; onUpdateUnknown(n: unknown): void
      empty: number; onUpdateEmpty(): void
      flag?: boolean; onUpdateFlag(n?: boolean): void
      text: string; onUpdateText(value: string, extra: boolean): void
      count: number; onUpdateCount(n: number): boolean
      label: string; onUpdateLabel(n: string): void; onUpdateLabel(n: boolean): void
      name: string; onUpdateName: ((n:string)=>void) | ((n:number)=>void)
    }) { return <div /> }
    export function Open(p: { text: string } | { [key: string]: boolean }) { return <div /> }
  `,
  )
  try {
    const [split, wrong, open] = service.getComponentDescriptions('Bad.tsx')
    expect(split.communication?.models).toEqual([])
    expect(wrong.communication?.models).toEqual([])
    expect(open.props).toBeNull()
    expect(open).not.toHaveProperty('branches')
  } finally {
    service.dispose()
  }
})

it('describes only unambiguous literal defaults without executing setup or nested callbacks', () => {
  const service = createBingoLanguageService(
    'Defaults.tsx',
    `
    import type { Model } from './model'
    throw new Error("never execute this module")
    export function List(p: Model<number[]> & {
      size?: number; text?: string; show?: boolean; mode?: string; count?: number
    }) {
      let current = p.defaultValue ?? []
      const { size: rows = -1 } = p
      const text = p.text ?? compute()
      const one = p.mode ?? 'a'
      const two = p.mode ?? 'b'
      function later() { const count = p.count ?? 0 }
      return <div />
    }
    export const Toggle = ({ show = false }: { show?: boolean }) => <div />
  `,
    { files: { 'model.ts': model } },
  )
  try {
    const [list, toggle] = service.getComponentDescriptions('Defaults.tsx')
    expect(list.props?.filter((p) => p.defaultValue !== undefined)).toEqual([
      expect.objectContaining({ name: 'defaultValue', defaultValue: '[]' }),
      expect.objectContaining({ name: 'size', defaultValue: '-1' }),
    ])
    const defaults = list
      .branches!.flat()
      .filter((p) => p.name === 'defaultValue' && p.defaultValue)
    expect(defaults).toHaveLength(1)
    expect(toggle.props?.[0]).toMatchObject({ name: 'show', defaultValue: 'false' })
  } finally {
    service.dispose()
  }
})
