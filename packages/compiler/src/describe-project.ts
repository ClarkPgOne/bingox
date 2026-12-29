import * as t from '@babel/types'
import type ts from 'typescript'
import type { CommunicationDescription, ComponentDescription, PropDescription } from './describe.js'
import { isModelName } from './model.js'

// The editor supplies its compiler and module graph. No TypeScript runtime
// dependency, file access or evaluation is needed on the source-only path.
export interface Project {
  ts: typeof ts
  program: ts.Program
}

function unwrap(node: t.Node): t.Node {
  while (
    t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSNonNullExpression(node)
  )
    node = node.expression
  return node
}

function literal(node: t.Node): boolean {
  node = unwrap(node)
  return (
    t.isStringLiteral(node) ||
    (t.isTemplateLiteral(node) && node.expressions.length === 0) ||
    t.isBooleanLiteral(node) ||
    t.isNumericLiteral(node) ||
    t.isNullLiteral(node) ||
    (t.isUnaryExpression(node, { operator: '-' }) && t.isNumericLiteral(node.argument)) ||
    (t.isArrayExpression(node) && node.elements.every((e) => e && literal(e))) ||
    (t.isObjectExpression(node) &&
      node.properties.every((p) => t.isObjectProperty(p) && !p.computed && literal(p.value)))
  )
}

// Only inspect direct bindings and setup initializers. A fallback inside
// a handler, nested scope or composed expression need not be a prop default.
function defaults(fn: t.Function, source: string) {
  const values = new Map<string, string | undefined>()
  const first = fn.params[0]
  const param = t.isAssignmentPattern(first) ? first.left : first
  function record(name: string, expr: t.Node) {
    expr = unwrap(expr)
    const text = literal(expr) ? source.slice(expr.start!, expr.end!) : undefined
    values.set(name, values.has(name) && values.get(name) !== text ? undefined : text)
  }
  function pattern(node: t.ObjectPattern) {
    for (const member of node.properties) {
      if (!t.isObjectProperty(member) || member.computed || !t.isAssignmentPattern(member.value))
        continue
      if (t.isIdentifier(member.key)) record(member.key.name, member.value.right)
      if (t.isStringLiteral(member.key)) record(member.key.value, member.value.right)
    }
  }
  if (t.isObjectPattern(param)) pattern(param)
  if (t.isIdentifier(param) && t.isBlockStatement(fn.body)) {
    for (const statement of fn.body.body) {
      if (!t.isVariableDeclaration(statement)) continue
      for (const { id, init } of statement.declarations) {
        if (!init) continue
        const value = unwrap(init)
        if (t.isObjectPattern(id) && t.isIdentifier(value, { name: param.name })) pattern(id)
        if (!t.isIdentifier(id) || !t.isLogicalExpression(value, { operator: '??' })) continue
        const left = unwrap(value.left)
        if (
          !(t.isMemberExpression(left) || t.isOptionalMemberExpression(left)) ||
          !t.isIdentifier(unwrap(left.object), { name: param.name })
        )
          continue
        if (!left.computed && t.isIdentifier(left.property)) record(left.property.name, value.right)
        if (left.computed && t.isStringLiteral(left.property))
          record(left.property.value, value.right)
      }
    }
  }
  return values
}

export function projectContracts({ ts, program }: Project, filename: string, source: string) {
  const file = program.getSourceFile(filename)
  if (!file || file.text !== source) {
    throw new Error('BingoX: provide a TypeScript program with the current source for ' + filename)
  }
  const checker = program.getTypeChecker()
  const module = checker.getSymbolAtLocation(file)
  const exports = new Map(
    module ? checker.getExportsOfModule(module).map((item) => [item.name, item]) : [],
  )
  const read = (symbol: ts.Symbol) => checker.getTypeOfSymbolAtLocation(symbol, file)
  const print = (type: ts.Type) => checker.typeToString(type, file, ts.TypeFormatFlags.NoTruncation)
  const parts = (type: ts.Type) => (type.isUnion() ? type.types : [type])
  const optional = (symbol: ts.Symbol) => !!(symbol.flags & ts.SymbolFlags.Optional)
  const absent = ts.TypeFlags.Never | ts.TypeFlags.Undefined
  const unsafe =
    absent | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Null

  function finite(type: ts.Type) {
    return (
      !!(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) &&
      !type.isClass() &&
      !type.getCallSignatures().length &&
      !type.getConstructSignatures().length &&
      !checker.getIndexInfosOfType(type).length &&
      !type.getProperties().some((prop) => prop.name.startsWith('__@'))
    )
  }

  function parameter(symbol: ts.Symbol) {
    const decl = symbol.valueDeclaration
    const param = decl && ts.isParameter(decl) ? decl : undefined
    return {
      name: symbol.name,
      type: print(read(symbol)),
      ...(optional(symbol) || param?.questionToken || param?.initializer ? { optional: true } : {}),
      ...(param?.dotDotDotToken ? { rest: true } : {}),
    }
  }

  // A nested any can make unrelated payloads mutually assignable. Walk
  // data properties, including recursive records, without exploring the
  // methods and implementation details of built-in types.
  function containsAny(type: ts.Type, seen = new Set<ts.Type>(), depth = 0): boolean {
    if (seen.has(type)) return false
    if (depth > 24 || type.flags & ts.TypeFlags.Any) return true
    seen.add(type)
    const visit = (child: ts.Type) => containsAny(child, seen, depth + 1)
    if (type.isUnionOrIntersection()) return type.types.some(visit)
    if (!(type.flags & ts.TypeFlags.Object)) return false
    if (
      (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference &&
      checker.getTypeArguments(type as ts.TypeReference).some(visit)
    )
      return true
    if (checker.getIndexInfosOfType(type).some((index) => visit(index.type))) return true
    if (
      type.symbol?.declarations?.some((decl) =>
        program.isSourceFileDefaultLibrary(decl.getSourceFile()),
      )
    )
      return false
    for (const signature of [...type.getCallSignatures(), ...type.getConstructSignatures()]) {
      if (
        (signature.thisParameter && visit(read(signature.thisParameter))) ||
        signature.getParameters().some((arg) => visit(read(arg))) ||
        visit(signature.getReturnType())
      )
        return true
    }
    return type.getProperties().some((member) => visit(read(member)))
  }

  // Test both directions in a single branch. A listener that accepts a
  // wider type could send an invalid value back to the bound parent.
  function compatible(prop: ts.Symbol, signature: ts.Signature) {
    const args = signature.getParameters()
    if (
      args.length !== 1 ||
      (signature.thisParameter && !(read(signature.thisParameter).flags & ts.TypeFlags.Void)) ||
      signature.typeParameters?.length ||
      !(signature.getReturnType().flags & ts.TypeFlags.Void)
    )
      return false
    const decl = args[0].valueDeclaration
    if (decl && ts.isParameter(decl) && (decl.questionToken || decl.initializer)) return false
    let payload = read(args[0])
    if (decl && ts.isParameter(decl) && decl.dotDotDotToken) {
      if (!checker.isTupleType(payload)) return false
      const tuple = checker.getTypeArguments(payload as ts.TypeReference)
      if (tuple.length !== 1 || (payload as ts.TupleTypeReference).target.minLength !== 1)
        return false
      payload = tuple[0]
    }
    const value = read(prop)
    return (
      !(value.flags & unsafe) &&
      !(payload.flags & unsafe) &&
      checker.isTypeAssignableTo(payload, value) &&
      !containsAny(payload) &&
      !containsAny(value) &&
      parts(value).every(
        (part) =>
          (optional(prop) && !!(part.flags & ts.TypeFlags.Undefined)) ||
          checker.isTypeAssignableTo(part, payload),
      )
    )
  }

  function callbacks(info: CommunicationDescription, branches: readonly ts.Type[]) {
    const pairs = new Map<string, number[]>()
    const events: NonNullable<CommunicationDescription['eventSignatures']> = []
    branches.forEach((type, index) => {
      for (const prop of type.getProperties()) {
        if (!/^on[A-Z]/.test(prop.name)) continue
        const listener = checker.getNonNullableType(read(prop))
        for (const part of parts(listener)) {
          for (const signature of part.getCallSignatures()) {
            events.push({
              listener: prop.name,
              parameters: signature.getParameters().map(parameter),
              ...(branches.length > 1 ? { branch: index } : {}),
            })
          }
        }
        if (!/^onUpdate[A-Z]/.test(prop.name) || listener.isUnion()) continue
        const key = prop.name[8].toLowerCase() + prop.name.slice(9)
        const value = type.getProperty(key)
        const signatures = listener.getCallSignatures()
        if (
          !value ||
          !isModelName(key) ||
          signatures.length !== 1 ||
          !compatible(value, signatures[0])
        )
          continue
        const indices = pairs.get(key) ?? []
        indices.push(index)
        pairs.set(key, indices)
      }
    })
    const declared = new Set(info.models)
    info.models = [...new Set([...declared, ...pairs.keys()])]
    info.modelDetails = info.models.map((name) => ({
      name,
      origin: declared.has(name) ? 'declared' : 'inferred',
      ...(branches.length > 1 && pairs.has(name) ? { branches: pairs.get(name) } : {}),
    }))
    info.eventSignatures = events
  }

  return (description: ComponentDescription, fn: t.Function) => {
    const symbol = exports.get(description.exportName)
    if (!symbol) return
    const signatures = read(symbol).getCallSignatures()
    if (!signatures.length) return
    const alternatives: ts.Type[] = []
    let contract: ts.Type | undefined
    for (const signature of signatures) {
      const params = signature.getParameters()
      if (
        signatures.length > 1 &&
        (params.length !== 1 || signature.typeParameters?.length || signature.thisParameter)
      )
        return
      const [param] = params
      if (!param) break
      const decl = param.valueDeclaration
      if (decl && ts.isParameter(decl) && decl.dotDotDotToken) return
      const value = read(param)
      const optionalParam = decl && ts.isParameter(decl) && (decl.questionToken || decl.initializer)
      if (signatures.length === 1 && !optionalParam) contract = value
      // The omitted argument is not a props object. Keep field requirements
      // for callers that supply an object, including each callable overload.
      const variants = parts(value).filter(
        (part) => !(optionalParam && part.flags & ts.TypeFlags.Undefined),
      )
      if (!variants.length) return
      alternatives.push(...variants)
    }
    const resolved = alternatives.every(finite)
    if (description.communication)
      callbacks(description.communication, resolved ? alternatives : [])
    if (!resolved) return
    const known = defaults(fn, source)
    function describe(prop: ts.Symbol): PropDescription {
      const value = read(prop)
      const fallback = known.get(prop.name)
      return {
        name: prop.name,
        type: print(value),
        required: !optional(prop),
        ...(fallback !== undefined && !(value.flags & absent) ? { defaultValue: fallback } : {}),
      }
    }
    const branches = alternatives.map((type) => type.getProperties().map(describe))
    if (branches.length <= 1) {
      description.props = branches[0] ?? []
      return
    }
    description.branches = branches
    // TypeScript only exposes *common* keys on the union. Preserve the
    // other keys too, with their types confined to the branches declaring them.
    const groups = new Map<string, PropDescription[]>()
    for (const branch of branches) {
      for (const prop of branch) {
        const group = groups.get(prop.name) ?? []
        group.push(prop)
        groups.set(prop.name, group)
      }
    }
    description.props = [...groups].map(([name, group]) => {
      const common = contract?.getProperty(name)
      if (common) {
        const result = describe(common)
        const value = read(common)
        // Distinct declarations of the same callback otherwise appear once
        // for each controlled/uncontrolled variant in the printed union.
        if (value.isUnion() && value.types.some((part) => part.getCallSignatures().length)) {
          const seen = new Set(
            value.types.map((part) =>
              part.getCallSignatures().length ? '(' + print(part) + ')' : print(part),
            ),
          )
          if (seen.size < value.types.length) result.type = [...seen].join(' | ')
        }
        return result
      }
      const variants = [...new Set(group.map((prop) => prop.type))]
      const type =
        variants.length === 1 ? variants[0] : variants.map((text) => '(' + text + ')').join(' | ')
      const required = group.length === branches.length && group.every((prop) => prop.required)
      const representative = group.find((prop) => prop.defaultValue !== undefined) ?? group[0]
      return { ...representative, type, required }
    })
  }
}
