import { expect, it } from 'vitest'
import { describeComponents, toDiagnostic } from '@bingox/compiler'

it('describes exported functions and arrows from source without loading or running the module', () => {
  const source = `throw new Error('must not execute')
export function Card({ title }: { title: string; onClick?: (id: number) => void }) {
  return <h1>{title}</h1>
}
export const Badge = (props: BadgeProps) => <span>{props.count}</span>
export interface BadgeProps {
  readonly count: 1 | 2
  'aria-label'?: string
  change?(value: number): void
}`
  const filename = 'ui/Example.tsx'
  const components = describeComponents(source, { filename })
  expect(JSON.parse(JSON.stringify(components))).toEqual([
    {
      name: 'Card',
      exportName: 'Card',
      filename,
      line: 2,
      column: 7,
      props: [
        { name: 'title', type: 'string', required: true },
        { name: 'onClick', type: '(id: number) => void', required: false },
      ],
    },
    {
      name: 'Badge',
      exportName: 'Badge',
      filename,
      line: 5,
      column: 13,
      props: [
        { name: 'count', type: '1 | 2', required: true },
        { name: 'aria-label', type: 'string', required: false },
        { name: 'change', type: '(value: number) => void', required: false },
      ],
    },
  ])
})

it('resolves local aliases, type literals and default exports in export order', () => {
  const result = describeComponents(`
    export { Item as Row }
    type Props = { label?: string }
    const Item = function (props: Props = {}) { return <>{props.label}</> }
    export default Item
  `)
  const props = [{ name: 'label', type: 'string', required: false }]
  expect(result).toMatchObject([
    { name: 'Item', exportName: 'Row', props },
    { name: 'Item', exportName: 'default', props },
  ])
  expect(describeComponents('export default function Page() { return <main /> }')).toMatchObject([
    { name: 'Page', exportName: 'default', props: [] },
  ])
  expect(
    describeComponents('export default () => <main />', { filename: 'Page.jsx' }),
  ).toMatchObject([{ name: 'default', exportName: 'default', filename: 'Page.jsx', props: [] }])
})

it('distinguishes unresolved props from an empty contract', () => {
  const result = describeComponents(`
    import type { Remote } from 'missing-module'
    interface Extended extends Remote { label: string }
    type Props = { value: number }
    export function Unknown(props) { return <div /> }
    export const External = (props: Remote) => <div />
    export const Child = (props: Extended) => <div />
    export const Open = (props: { [key: string]: string }) => <div />
    export function Generic<Props>(props: Props) { return <div /> }
    export const Empty = (props: {}) => <div />
  `)
  expect(result.map((item) => [item.name, item.props])).toEqual([
    ['Unknown', null],
    ['External', null],
    ['Child', null],
    ['Open', null],
    ['Generic', null],
    ['Empty', []],
  ])
})

it('keeps a named default expression separate from a module binding with the same name', () => {
  const result = describeComponents(`export const Page = () => <nav />
export default (function Page(props) { return <main /> })`)
  expect(result).toMatchObject([
    { name: 'Page', exportName: 'Page', line: 1, props: [] },
    { name: 'Page', exportName: 'default', line: 2, props: null },
  ])
})

it('limits discovery to local, synchronous exported JSX functions', () => {
  expect(
    describeComponents(`
    import { Other } from './Other'
    export { Other }
    export { Remote } from './Remote'
    export * from './library'
    function Private() { return <div /> }
    export type { Private }
    export const helper = () => <div />
    export function Factory() { return () => <div /> }
    export function Value() { class Inner { view() { return <div /> } } return 1 }
    export async function Async() { return <div /> }
    export function* Stream() { yield <div /> }
  `),
  ).toEqual([])
})

it('reports parse problems through the compiler diagnostics API', () => {
  const filename = 'broken.tsx'
  try {
    describeComponents('export const View = () => (\n  <div></span>\n)', { filename })
  } catch (error) {
    expect(toDiagnostic(error)).toMatchObject({ code: 'BINGO_SYNTAX', filename, line: 2 })
    return
  }
  throw new Error('Expected invalid JSX to fail')
})

it('resolves imported, inherited and instantiated props using an existing TypeScript program', async () => {
  const ts = await import('typescript')
  const filename = '/Card.tsx'
  const source = `import type { Model } from './model'
    throw new Error('do not execute me')
    const Card = (props: Model<number>) => <div>{props.value}</div>
    export { Card as Tile }
    export default Card
    export function Dynamic(props: { name: string } | { id: string }) { return <div /> }
    export function Dictionary(props: { [key: string]: number }) { return <div /> }
    export function Unspecified<T>(props: T) { return <div /> }
    export function Empty() { return <div /> }
  `
  const files = new Map([
    [filename, source],
    [
      '/model.ts',
      `
      interface Base { id: string; note?: string }
      export interface Model<T> extends Base { value: T; onChange(next: T): void }
    `,
    ],
  ])
  const options = {
    strict: true,
    noLib: true,
    types: [],
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.Preserve,
  }
  const host = ts.createCompilerHost(options)
  host.getCurrentDirectory = () => '/'
  host.readFile = (file) => files.get(file)
  host.fileExists = (file) => files.has(file)
  host.getSourceFile = (file, target) => {
    const content = files.get(file)
    return content === undefined ? undefined : ts.createSourceFile(file, content, target)
  }
  const program = ts.createProgram([filename], options, host)
  const project = { ts, program }
  expect(describeComponents(source, { filename })[0].props).toBeNull()
  const [tile, primary, union, dict, unknown, empty] = describeComponents(source, {
    filename,
    project,
  })
  expect(tile.exportName).toBe('Tile')
  expect(primary.exportName).toBe('default')
  expect(tile.props).toEqual(primary.props)
  expect(tile.props).toEqual([
    { name: 'value', type: 'number', required: true },
    { name: 'onChange', type: '(next: number) => void', required: true },
    { name: 'id', type: 'string', required: true },
    { name: 'note', type: 'string | undefined', required: false },
  ])
  expect(union.props).toEqual([
    { name: 'name', type: 'string', required: false },
    { name: 'id', type: 'string', required: false },
  ])
  expect(union.branches).toEqual([
    [{ name: 'name', type: 'string', required: true }],
    [{ name: 'id', type: 'string', required: true }],
  ])
  expect([dict.props, unknown.props, empty.props]).toEqual([null, null, []])
  expect(() => describeComponents(source + ' ', { filename, project })).toThrow(/current source/)
  expect(() => describeComponents(source, { filename: '/Missing.tsx', project })).toThrow(
    /current source/,
  )
})
