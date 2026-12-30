import { communicationMap, type CommunicationDescription } from './describe-communication.js'
export type { CommunicationDescription }
import { parseSync } from '@babel/core'
import * as t from '@babel/types'
import { projectContracts, type Project } from './describe-project.js'
import { withDiagnostic } from './diagnostics.js'

export interface PropDescription {
  name: string
  type: string
  required: boolean
  /** Literal source text for a statically known setup default. */
  defaultValue?: string
}

export interface ComponentDescription {
  name: string
  exportName: string
  filename: string
  /** Function declaration or variable name, using Babel source coordinates. */
  line: number
  column: number
  /** null means the contract cannot be resolved as a finite set of properties. */
  props: PropDescription[] | null
  /** Exact alternatives in checker order. A flat prop is required only in every branch. */
  branches?: PropDescription[][]
  /** Literal communication sites and, with a project, typed callbacks. */
  communication?: CommunicationDescription
}

type View = t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression
type Shapes = Map<string, t.TSTypeElement[] | null>

function describeProps(fn: View, shapes: Shapes, source: string): PropDescription[] | null {
  if (!fn.params.length) return []
  const first = fn.params[0]
  const param = t.isAssignmentPattern(first) ? first.left : first
  if (
    !(t.isIdentifier(param) || t.isObjectPattern(param)) ||
    !t.isTSTypeAnnotation(param.typeAnnotation)
  )
    return null
  const type = param.typeAnnotation.typeAnnotation
  let members
  if (t.isTSTypeLiteral(type)) members = type.members
  else if (t.isTSTypeReference(type) && !type.typeParameters && t.isIdentifier(type.typeName)) {
    const name = type.typeName.name
    if (
      t.isTSTypeParameterDeclaration(fn.typeParameters) &&
      fn.typeParameters.params.some((p) => p.name === name)
    )
      return null
    members = shapes.get(name)
  }
  if (!members) return null
  const text = (node: t.Node) => source.slice(node.start!, node.end!)
  const props: PropDescription[] = []
  for (const member of members) {
    if (!(t.isTSPropertySignature(member) || t.isTSMethodSignature(member)) || member.computed)
      return null
    const { key, typeAnnotation } = member
    if (!t.isIdentifier(key) && !t.isStringLiteral(key)) return null
    const name = t.isIdentifier(key) ? key.name : key.value
    let value = typeAnnotation ? text(typeAnnotation.typeAnnotation) : 'unknown'
    if (t.isTSMethodSignature(member)) {
      if (member.kind !== 'method') return null
      const generic = member.typeParameters ? text(member.typeParameters) : ''
      value = generic + '(' + member.parameters.map(text).join(', ') + ') => ' + value
    }
    props.push({ name, type: value, required: !member.optional })
  }
  return props
}

function hasJSX(fn: View) {
  return t.traverseFast(fn.body, (node) => {
    if (t.isFunction(node) || t.isClass(node)) return t.traverseFast.skip
    if (t.isJSXElement(node) || t.isJSXFragment(node)) return t.traverseFast.stop
  })
}

/** Discover local JSX exports. Optionally resolve their prop types with an existing TypeScript program. */
export function describeComponents(
  source: string,
  options: { filename?: string; project?: Project; communication?: boolean } = {},
): ComponentDescription[] {
  const filename = options.filename ?? 'Component.tsx'
  try {
    const ast = parseSync(source, {
      filename,
      configFile: false,
      babelrc: false,
      parserOpts: { plugins: ['jsx', 'typescript'] },
    })
    if (!ast) throw new Error('BingoX: failed to parse ' + filename)
    const resolve = options.project && projectContracts(options.project, filename, source)
    const channels = options.communication
      ? communicationMap(ast, filename, options.project)
      : undefined
    const shapes: Shapes = new Map()
    const locals = new Map<string, { name: string; fn: View; location: t.Node }>()
    const exports: [string, string][] = []
    // Resolve local export aliases and types after collecting the entire module.
    for (const statement of ast.program.body) {
      const named = t.isExportNamedDeclaration(statement)
      const primary = t.isExportDefaultDeclaration(statement)
      if (named && !statement.source && statement.exportKind !== 'type') {
        for (const spec of statement.specifiers) {
          if (!t.isExportSpecifier(spec) || spec.exportKind === 'type') continue
          const alias = spec.exported
          exports.push([spec.local.name, t.isIdentifier(alias) ? alias.name : alias.value])
        }
      }
      const node = named || primary ? statement.declaration : statement
      if (t.isTSInterfaceDeclaration(node) || t.isTSTypeAliasDeclaration(node)) {
        const name = node.id.name
        const members = t.isTSInterfaceDeclaration(node)
          ? node.extends?.length
            ? null
            : node.body.body
          : t.isTSTypeLiteral(node.typeAnnotation)
            ? node.typeAnnotation.members
            : null
        shapes.set(name, shapes.has(name) || node.typeParameters ? null : members)
      } else if (
        t.isFunctionDeclaration(node) ||
        (primary && (t.isArrowFunctionExpression(node) || t.isFunctionExpression(node)))
      ) {
        const name = (!t.isArrowFunctionExpression(node) && node.id?.name) || 'default'
        // A named default function expression only binds its name inside the function.
        const binding = t.isFunctionExpression(node) ? 'default' : name
        locals.set(binding, { name, fn: node, location: node })
        if (named || primary) exports.push([binding, primary ? 'default' : name])
      } else if (t.isVariableDeclaration(node)) {
        for (const { id, init } of node.declarations) {
          if (
            !t.isIdentifier(id) ||
            !(t.isArrowFunctionExpression(init) || t.isFunctionExpression(init))
          )
            continue
          locals.set(id.name, { name: id.name, fn: init, location: id })
          if (named) exports.push([id.name, id.name])
        }
      } else if (primary && t.isIdentifier(node)) exports.push([node.name, 'default'])
    }
    const result: ComponentDescription[] = []
    for (const [binding, exportName] of exports) {
      const entry = locals.get(binding)
      if (!entry || (exportName !== 'default' && !/^[A-Z]/.test(entry.name))) continue
      const { name, fn, location } = entry
      if (fn.async || fn.generator || !hasJSX(fn)) continue
      const { line, column } = location.loc!.start
      const description: ComponentDescription = {
        name,
        exportName,
        filename,
        line,
        column,
        ...(channels ? { communication: { ...channels(fn) } } : {}),
        props: resolve ? null : describeProps(fn, shapes, source),
      }
      if (resolve) resolve(description, fn)
      result.push(description)
    }
    return result
  } catch (error) {
    throw withDiagnostic(error, filename)
  }
}
