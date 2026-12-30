import { traverse, type NodePath } from '@babel/core'
import * as t from '@babel/types'
import type * as ts from 'typescript'
import type { Project } from './describe-project.js'
import { isComponentFunction } from './component.js'
import { token } from './context.js'

interface CommunicationSites {
  events: string[]
  models: string[]
  slots: string[]
  exposes: string[]
  provides: string[]
  consumes: string[]
  setters: string[]
}

export interface CommunicationDescription extends CommunicationSites {
  /** Literal update emits take precedence over matching callback pairs. */
  modelDetails?: {
    name: string
    origin: 'declared' | 'inferred'
    /** Zero-based alternatives where this pair can be bound. */
    branches?: number[]
  }[]
  /** One entry per call signature of a typed onX listener. */
  eventSignatures?: {
    listener: string
    parameters: { name: string; type: string; optional?: boolean; rest?: boolean }[]
    branch?: number
  }[]
}

function empty(): CommunicationDescription {
  return { events: [], models: [], slots: [], exposes: [], provides: [], consumes: [], setters: [] }
}

function imported(path: NodePath, id: string) {
  const spec = path.scope.getBinding(id)?.path
  if (
    spec?.isImportSpecifier() &&
    spec.parentPath.isImportDeclaration() &&
    spec.parentPath.node.source.value === 'bingox/components' &&
    t.isIdentifier(spec.node.imported)
  )
    return spec.node.imported.name
}

// Imported objects may also have a use() method. Only label external tokens
// when the caller's TypeScript project confirms the context contract.
function externalContext(project: Project | undefined, file: string, id: t.Identifier) {
  if (!project || id.start == null) return false
  const source = project.program.getSourceFile(file)
  if (!source) return false
  const { ts, program } = project
  const pos = id.start
  function find(node: ts.Node): ts.Identifier | undefined {
    if (node.pos > pos || node.end <= pos) return
    if (ts.isIdentifier(node) && node.getStart(source) === pos) return node
    return ts.forEachChild(node, find)
  }
  const binding = find(source)
  const type = binding && program.getTypeChecker().getTypeAtLocation(binding)
  return (
    type?.getSymbol()?.name === 'Context' &&
    ['use', 'provide', 'useSetter'].every((name) => type.getProperty(name))
  )
}

export function communicationMap(ast: t.File, filename: string, project?: Project) {
  const entries = new Map<t.Node, CommunicationDescription>()
  function add(path: NodePath, kind: keyof CommunicationSites, name: string) {
    const fn = path.findParent(isComponentFunction)
    if (!fn) return
    let entry = entries.get(fn.node)
    if (!entry) entries.set(fn.node, (entry = empty()))
    if (!entry[kind].includes(name)) entry[kind].push(name)
  }
  traverse(ast, {
    CallExpression(path) {
      const {
        callee,
        arguments: [arg],
      } = path.node
      if (t.isIdentifier(callee)) {
        const macro = imported(path, callee.name)
        if (macro === 'emit' && t.isStringLiteral(arg)) {
          add(path, 'events', arg.value)
          if (arg.value.startsWith('update:')) add(path, 'models', arg.value.slice(7))
        } else if (macro === 'expose' && t.isObjectExpression(arg)) {
          for (const property of arg.properties) {
            if (t.isSpreadElement(property) || property.computed) continue
            if (t.isStringLiteral(property.key)) add(path, 'exposes', property.key.value)
            if (t.isIdentifier(property.key)) add(path, 'exposes', property.key.name)
          }
        }
      }
      if (
        !t.isMemberExpression(callee) ||
        callee.computed ||
        !t.isIdentifier(callee.object) ||
        !t.isIdentifier(callee.property)
      )
        return
      const method = callee.property.name
      if (!['provide', 'use', 'useSetter'].includes(method)) return
      const key = token(path, callee.object)
      if (!key || (key.imported && !externalContext(project, filename, key.imported))) return
      add(
        path,
        method === 'provide' ? 'provides' : method === 'use' ? 'consumes' : 'setters',
        key.id.name,
      )
    },
    JSXOpeningElement(path) {
      const { name, attributes } = path.node
      if (!t.isJSXIdentifier(name) || imported(path, name.name) !== 'Slot') return
      for (const attr of attributes) {
        if (!t.isJSXAttribute(attr) || !t.isJSXIdentifier(attr.name, { name: 'name' })) continue
        const value = t.isJSXExpressionContainer(attr.value) ? attr.value.expression : attr.value
        if (t.isStringLiteral(value)) add(path, 'slots', value.value)
      }
    },
  })
  return (fn: t.Node) => entries.get(fn) ?? empty()
}
