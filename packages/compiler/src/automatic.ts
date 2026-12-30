import type { NodePath } from '@babel/core'
import * as t from '@babel/types'
import { isDestructuredProp } from './destructure.js'

export function isAutomaticDirective(directive: t.Directive) {
  const name = directive.value.value
  return name === 'use bingox' || name === 'use bingo'
}

function optedIn(block: t.BlockStatement | t.Program) {
  return block.directives.some(isAutomaticDirective)
}

// Directives belong to their module or enclosing function, including nested row callbacks.
export function automaticMode(program: NodePath<t.Program>, all: boolean) {
  if (all || optedIn(program.node)) return () => true
  return (path: NodePath) =>
    !!path.findParent(
      (p) => p.isFunction() && t.isBlockStatement(p.node.body) && optedIn(p.node.body),
    )
}

export function unwrap(node: t.Node) {
  while (
    t.isTSAsExpression(node) ||
    t.isTSSatisfiesExpression(node) ||
    t.isTSNonNullExpression(node) ||
    t.isTSTypeAssertion(node) ||
    t.isParenthesizedExpression(node)
  )
    node = node.expression
  return node
}

export function collection(node: t.Node) {
  const value = unwrap(node)
  return t.isArrayExpression(value) || t.isObjectExpression(value) ? value : undefined
}

// Return callback bindings only for destructuring that has no defaults, rest
// elements or computed keys. Such patterns have predictable reads.
function simplePatternNames(pattern: t.Node): string[] | undefined {
  if (t.isIdentifier(pattern)) return [pattern.name]
  if (t.isObjectPattern(pattern)) {
    const names: string[] = []
    for (const property of pattern.properties) {
      if (!t.isObjectProperty(property) || property.computed) return
      const nested = simplePatternNames(property.value)
      if (!nested) return
      names.push(...nested)
    }
    return names
  }
  if (t.isArrayPattern(pattern)) {
    const names: string[] = []
    for (const element of pattern.elements) {
      if (!element) continue
      const nested = simplePatternNames(element)
      if (!nested) return
      names.push(...nested)
    }
    return names
  }
  return
}

// Direct overrides can turn a normally pure array operation into a setup
// side effect. Do not move those calls into a lazy calculation.
export function methodWrite(ref: NodePath, method: string) {
  const member = ref.parentPath
  if (ref.key !== 'object' || !member?.isMemberExpression()) return false
  const { property, computed } = member.node
  if (
    computed
      ? t.isNumericLiteral(property) || (t.isStringLiteral(property) && property.value !== method)
      : !t.isIdentifier(property, { name: method })
  )
    return false
  const use = member.parentPath
  return (
    (use.isAssignmentExpression() && member.key === 'left') ||
    use.isUpdateExpression() ||
    use.isUnaryExpression({ operator: 'delete' })
  )
}

// A derived array is a read-only view. A signal handle remains an ordinary
// object unless the expression explicitly reads its value.
export type AutomaticSource =
  t.ArrayExpression | t.ObjectExpression | 'array' | 'handle' | undefined

function reactiveFactory(path: NodePath, fn: t.Node) {
  let spec: NodePath | undefined
  let name: string
  if (t.isIdentifier(fn)) {
    spec = path.scope.getBinding(fn.name)?.path
    if (!spec?.isImportSpecifier() || !t.isIdentifier(spec.node.imported)) return
    name = spec.node.imported.name
  } else {
    if (
      !t.isMemberExpression(fn) ||
      fn.computed ||
      !t.isIdentifier(fn.object) ||
      !t.isIdentifier(fn.property)
    )
      return
    spec = path.scope.getBinding(fn.object.name)?.path
    if (!spec?.isImportNamespaceSpecifier()) return
    name = fn.property.name
  }
  if (!spec.parentPath.isImportDeclaration()) return
  const source = spec.parentPath.node.source.value
  if (source === 'bingox/forms' && name === 'useModel') return 'handle'
  if (source === 'bingox' || source === 'bingox/debug') {
    if (name === 'signal' || name === 'computed') return 'handle'
  } else if (source === '@bingox/store' || source === '@bingox/store/debug') {
    if (name === 'deepSignal') return 'handle'
    if (name === 'reactive' || name === 'mutable' || name === 'createStore') return 'store'
  }
}

export function signalHandle(path: NodePath<t.VariableDeclarator>, fn: t.Identifier) {
  return reactiveFactory(path, fn) === 'handle'
}

// A context provider can defer a known handle read. JSX selectors also
// follow store factories and state introduced by the component transform.
export function reactiveOrigin(path: NodePath, sources?: Map<t.Identifier, AutomaticSource>) {
  const seen = new Set<t.Identifier>()
  while (path.isVariableDeclarator() && t.isIdentifier(path.node.id) && path.node.init) {
    const { id, init } = path.node
    if (sources?.has(id)) return 'local'
    if (!sources && !path.scope.getBinding(id.name)?.constant) break
    if (seen.has(id)) break
    seen.add(id)
    const value = unwrap(init)
    if (t.isCallExpression(value)) return reactiveFactory(path, unwrap(value.callee))
    if (!t.isIdentifier(value)) break
    const target = path.scope.getBinding(value.name)
    if (!target?.constant) break
    path = target.path
  }
}

// Only lift read expressions with a known state dependency. No arbitrary calls,
// mutations, assignments, block callbacks or escapes. A bare alias stays a snapshot.
export function inferCalculation(
  path: NodePath<t.VariableDeclarator>,
  expression: t.Expression,
  sources: Map<t.Identifier, AutomaticSource>,
  reactiveProps: boolean,
) {
  if (t.isIdentifier(unwrap(expression))) return false
  let reactive = false
  function read(input: t.Node, params: ReadonlySet<string>): boolean {
    const node = unwrap(input)
    if (t.isIdentifier(node)) {
      if (params.has(node.name)) return true
      const binding = path.scope.getBinding(node.name)
      if (!binding) return node.name === 'undefined'
      if (sources.get(binding.identifier) === 'handle') return false
      if (
        sources.has(binding.identifier) ||
        (reactiveProps &&
          (binding.path.node.end ?? Infinity) < (path.node.start ?? 0) &&
          isDestructuredProp(binding.path))
      ) {
        reactive = true
        return true
      }
      // Don't turn a read before a declaration into a lazy forward reference.
      return (
        binding.kind === 'const' &&
        binding.constant &&
        binding.path.isVariableDeclarator() &&
        (binding.path.node.end ?? Infinity) < (path.node.start ?? 0) &&
        t.isLiteral(binding.path.node.init) &&
        !t.isTemplateLiteral(binding.path.node.init)
      )
    }
    if (t.isTemplateLiteral(node)) return node.expressions.every((e) => read(e, params))
    if (t.isLiteral(node)) return true
    if (t.isUnaryExpression(node)) return node.operator !== 'delete' && read(node.argument, params)
    if (t.isBinaryExpression(node) || t.isLogicalExpression(node))
      return read(node.left, params) && read(node.right, params)
    if (t.isConditionalExpression(node))
      return (
        read(node.test, params) && read(node.consequent, params) && read(node.alternate, params)
      )
    if (t.isMemberExpression(node) || t.isOptionalMemberExpression(node)) {
      if (
        !node.computed &&
        t.isIdentifier(node.property, { name: 'value' }) &&
        t.isIdentifier(node.object) &&
        !params.has(node.object.name)
      ) {
        const binding = path.scope.getBinding(node.object.name)
        if (binding && sources.get(binding.identifier) === 'handle') {
          reactive = true
          return true
        }
      }
      return (
        read(node.object, params) &&
        (node.computed ? read(node.property, params) : t.isIdentifier(node.property))
      )
    }
    return arrayRead(node, params, false)
  }

  let arrayResult = false
  // Follow only calls whose receiver is a known local array. Intermediate
  // map/filter/slice results are arrays too, whereas find/reduce may return anything.
  function arrayRead(node: t.Node, params: ReadonlySet<string>, needsArray: boolean): boolean {
    if (
      !t.isCallExpression(node) ||
      !t.isMemberExpression(node.callee) ||
      node.callee.computed ||
      !t.isIdentifier(node.callee.property)
    )
      return false
    const method = node.callee.property.name
    const returnsArray = /^(map|filter|slice)$/.test(method)
    if (needsArray && !returnsArray) return false
    const receiver = unwrap(node.callee.object)
    if (t.isIdentifier(receiver) && !params.has(receiver.name)) {
      const binding = path.scope.getBinding(receiver.name)
      if (!binding) return false
      const source = sources.get(binding.identifier)
      if (source !== 'array' && (source === 'handle' || !t.isArrayExpression(source))) return false
      if (binding.referencePaths.some((ref) => methodWrite(ref, method))) return false
      reactive = true
    } else if (!arrayRead(receiver, params, true)) return false
    if (node === unwrap(expression)) arrayResult = returnsArray
    const args = node.arguments
    if (/^(at|slice|includes|indexOf|lastIndexOf|join)$/.test(method)) {
      const min = method === 'slice' || method === 'join' ? 0 : 1
      const max = method === 'at' || method === 'join' ? 1 : 2
      return args.length >= min && args.length <= max && args.every((arg) => read(arg, params))
    }
    const reduce = method === 'reduce' || method === 'reduceRight'
    if (!reduce && !/^(map|filter|some|every|find|findIndex|findLast|findLastIndex)$/.test(method))
      return false
    if (args.length !== (reduce ? 2 : 1)) return false
    const [fn, initial] = args
    if (!t.isArrowFunctionExpression(fn) || fn.async || t.isBlockStatement(fn.body)) return false
    const shadowed = new Set(params)
    for (const p of fn.params) {
      const names = simplePatternNames(p)
      if (!names) return false
      for (const name of names) shadowed.add(name)
    }
    return (!reduce || read(initial, params)) && read(fn.body, shadowed)
  }
  if (!read(expression, new Set()) || !reactive) return false
  return arrayResult ? 'array' : 'value'
}
