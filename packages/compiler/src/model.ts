import type { NodePath } from '@babel/core'
import * as t from '@babel/types'
import { unwrap } from './automatic.js'
import { restBinding } from './destructure.js'
import { compilerError } from './diagnostics.js'
import { isComponentFunction, outerExpression } from './component.js'

// Record aliases of the entire parameter before projection can rewrite
// "const field = props.field" into "const field = props". A projected field
// can be a writable signal, while the original props object is read-only.
export function collectPropSources(
  fn: NodePath<t.Function>,
  props: WeakSet<t.Node>,
  reactiveProps: boolean,
) {
  const [param] = fn.node.params
  if (!param || !isComponentFunction(fn)) return
  // Babel binds a defaulted parameter to the assignment pattern. Keep that
  // path for consumers, and follow aliases through the identifier on its left.
  props.add(param)
  const input = t.isAssignmentPattern(param) ? param.left : param
  const root = t.isIdentifier(input) ? fn.scope.getBinding(input.name) : undefined
  const pending = root?.constant ? [root] : []
  // A live rest view is read-only, but a named prop in the same pattern can
  // still contain a writable signal. Track the rest identifier individually.
  if (reactiveProps) {
    function addRest(path: NodePath) {
      const rest = restBinding(path)
      if (!rest) return
      props.add(rest)
      pending.push(fn.scope.getBinding(rest.name)!)
    }
    if (t.isObjectPattern(param)) addRest(fn.get('params')[0])
    if (root?.constant)
      for (const ref of root.referencePaths)
        if (ref.key === 'init' && ref.parentPath?.isVariableDeclarator()) addRest(ref.parentPath)
  }
  while (pending.length) {
    for (const ref of pending.pop()!.referencePaths) {
      const value = outerExpression(ref)
      const alias = value.parentPath
      if (
        value.key !== 'init' ||
        !alias?.isVariableDeclarator() ||
        !alias.parentPath.isVariableDeclaration({ kind: 'const' }) ||
        !t.isIdentifier(alias.node.id) ||
        props.has(alias.node)
      )
        continue
      const binding = alias.scope.getBinding(alias.node.id.name)
      if (!binding?.constant) continue
      props.add(alias.node)
      pending.push(binding)
    }
  }
}

function computedHandle(receiver: t.CallExpression, path: NodePath) {
  const { callee } = receiver
  let source: NodePath | undefined
  if (t.isIdentifier(callee)) {
    source = path.scope.getBinding(callee.name)?.path
    if (!source?.isImportSpecifier() || !t.isIdentifier(source.node.imported, { name: 'computed' }))
      return false
  } else {
    if (
      !t.isMemberExpression(callee) ||
      callee.computed ||
      !t.isIdentifier(callee.object) ||
      !t.isIdentifier(callee.property, { name: 'computed' })
    )
      return false
    source = path.scope.getBinding(callee.object.name)?.path
    if (!source?.isImportNamespaceSpecifier()) return false
  }
  return source.parentPath.isImportDeclaration() && source.parentPath.node.source.value === 'bingox'
}

// A destructured field still belongs to the source. Rest containers are
// writable shallow copies and defaults can come from unrelated objects.
function aliasesSource(pattern: t.Node, id: t.Identifier, nested: boolean): boolean {
  if (t.isObjectPattern(pattern))
    return pattern.properties.some((item) =>
      aliasesSource(t.isObjectProperty(item) ? item.value : item, id, nested),
    )
  if (t.isArrayPattern(pattern))
    return pattern.elements.some((item) => item && aliasesSource(item, id, nested))
  if (t.isRestElement(pattern)) return nested && pattern.argument === id
  return pattern === id
}

// Native and component bindings both generate a writer. Reject a known
// read-only receiver at build time, before either writer can be installed.
export function checkBinding(
  path: NodePath,
  expr: t.MemberExpression,
  tracked: Map<t.Identifier, 'signal' | 'computed'>,
  {
    readonlySources,
    propSources,
  }: { readonlySources: WeakSet<t.Node>; propSources: WeakSet<t.Node> },
  native: boolean,
) {
  let receiver = unwrap(expr.object)
  let owner = path
  let direct = true
  const seen = new Set<t.Identifier>()
  // Computed handles only protect their own value. Context views also protect
  // nested data, even through a chain of local const aliases.
  for (;;) {
    if (t.isMemberExpression(receiver) || t.isOptionalMemberExpression(receiver)) {
      receiver = unwrap(receiver.object)
      direct = false
      continue
    }
    if (!t.isIdentifier(receiver)) break
    const binding = owner.scope.getBinding(receiver.name)
    if (!binding || seen.has(binding.identifier)) return
    // A destructured field can itself hold a writable signal.
    if (
      direct &&
      owner === path &&
      (propSources.has(binding.identifier) ||
        (propSources.has(binding.path.node) &&
          (binding.path.isIdentifier() ||
            binding.path.isVariableDeclarator() ||
            (binding.path.isAssignmentPattern() && t.isIdentifier(binding.path.node.left)))))
    )
      throw compilerError(path, native ? 'BINGO_PROP_BINDING' : 'BINGO_COMPONENT_BINDING')
    if (direct && tracked.get(binding.identifier) === 'computed')
      throw compilerError(path, 'BINGO_DERIVED_BINDING')
    if (readonlySources.has(binding.identifier)) throw compilerError(path, 'BINGO_CONTEXT_READ')
    if (
      !binding.constant ||
      binding.kind !== 'const' ||
      !binding.path.isVariableDeclarator() ||
      !binding.path.node.init
    )
      return
    const pattern = binding.path.node.id
    if (!t.isIdentifier(pattern)) {
      if (!aliasesSource(pattern, binding.identifier, !direct)) return
      direct = false
    }
    seen.add(binding.identifier)
    owner = binding.path
    receiver = unwrap(binding.path.node.init)
  }
  if (readonlySources.has(receiver)) throw compilerError(path, 'BINGO_CONTEXT_READ')
  if (direct && t.isCallExpression(receiver) && computedHandle(receiver, owner))
    throw compilerError(path, 'BINGO_DERIVED_BINDING')
}

export function isModelName(name: string) {
  return (
    /^[a-z][a-zA-Z0-9_$]*$/.test(name) &&
    !/^(children|ref|key|constructor|prototype)$|^onUpdate[A-Z]/.test(name)
  )
}

export function componentModel(
  path: NodePath,
  name: string,
  expr: t.Expression,
  attrs: (t.JSXAttribute | t.JSXSpreadAttribute)[],
) {
  const event = 'onUpdate' + name.charAt(0).toUpperCase() + name.slice(1)
  if (
    !isModelName(name) ||
    !t.isMemberExpression(expr) ||
    attrs.some((attr) => {
      if (attr === path.node || !t.isJSXAttribute(attr)) return false
      const key = attr.name
      return t.isJSXIdentifier(key)
        ? key.name === name || key.name === event
        : key.namespace.name === 'bind' && key.name.name === name
    })
  ) {
    throw compilerError(path, 'BINGO_COMPONENT_BINDING')
  }
  // Resolve the receiver on every write. A keyed row can change object identity.
  const next = path.scope.generateUidIdentifier('next')
  return t.objectProperty(
    t.stringLiteral(event),
    t.arrowFunctionExpression([next], t.assignmentExpression('=', t.cloneNode(expr), next)),
  )
}
