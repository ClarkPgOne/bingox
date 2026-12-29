import type { NodePath } from '@babel/core'
import * as t from '@babel/types'
import { collection, reactiveOrigin, unwrap } from './automatic.js'
import { isComponentFunction, outerExpression } from './component.js'
import { isDestructuredProp } from './destructure.js'
import { collectPropSources } from './model.js'
import { compilerError } from './diagnostics.js'

type Token = { id: t.Identifier; imported?: t.Identifier }
type Provider = Token & { call: t.CallExpression; source?: t.Identifier }

// Follow lexical bindings, never the spelling of an arbitrary object's methods.
// A token imported from another file needs a runtime check because a single-file
// transform cannot know which factory created the export.
export function token(path: NodePath, id: t.Identifier): Token | undefined {
  const seen = new Set<t.Node>()
  let binding = path.scope.getBinding(id.name)
  while (
    binding &&
    (binding.constant || binding.kind === 'module') &&
    !seen.has(binding.identifier)
  ) {
    seen.add(binding.identifier)
    const declaration = binding.path
    if (declaration.isImportSpecifier() || declaration.isImportDefaultSpecifier())
      return { id, imported: binding.identifier }
    if (!declaration.isVariableDeclarator() || !t.isIdentifier(declaration.node.id)) return
    const init = declaration.node.init && unwrap(declaration.node.init)
    if (t.isIdentifier(init)) {
      binding = declaration.scope.getBinding(init.name)
      continue
    }
    if (!t.isCallExpression(init)) return
    const callee = init.callee
    let spec: NodePath | undefined
    if (t.isIdentifier(callee)) {
      spec = declaration.scope.getBinding(callee.name)?.path
      if (
        !spec?.isImportSpecifier() ||
        !t.isIdentifier(spec.node.imported, { name: 'createContext' })
      )
        return
    } else if (
      t.isMemberExpression(callee) &&
      !callee.computed &&
      t.isIdentifier(callee.object) &&
      t.isIdentifier(callee.property, { name: 'createContext' })
    ) {
      spec = declaration.scope.getBinding(callee.object.name)?.path
      if (!spec?.isImportNamespaceSpecifier()) return
    } else return
    if (
      spec.parentPath.isImportDeclaration() &&
      spec.parentPath.node.source.value === 'bingox/components'
    )
      return { id }
    return
  }
}

function method(token: Token, name: string, args: t.Expression[], fallback: t.Expression) {
  const callee = t.memberExpression(t.cloneNode(token.id), t.identifier(name))
  if (!token.imported) return t.callExpression(callee, args)
  return t.logicalExpression('??', t.optionalCallExpression(callee, args, true), fallback)
}

export function planContexts(program: NodePath<t.Program>, reactiveProps: boolean) {
  const reads = new Map<t.Identifier, Token>()
  const propSources = new WeakSet<t.Node>()
  const readonlySources = new WeakSet<t.Node>()
  const providers: Provider[] = []
  const deep = new Map<t.Identifier, Token[]>()
  program.traverse({
    Function(path) {
      collectPropSources(path, propSources, reactiveProps)
    },
    CallExpression(path) {
      const { callee, arguments: args } = path.node
      if (
        !t.isMemberExpression(callee) ||
        callee.computed ||
        !t.isIdentifier(callee.object) ||
        !t.isIdentifier(callee.property) ||
        !['use', 'provide'].includes(callee.property.name)
      )
        return
      const fn = path.getFunctionParent()
      if (!fn || !isComponentFunction(fn)) return
      const receiver = token(path, callee.object)
      if (!receiver) return
      if (callee.property.name === 'use') {
        if (args.length) return
        // A cross-file import might have an unrelated use() API returning mutable state.
        if (!receiver.imported) readonlySources.add(path.node)
        const decl = outerExpression(path).parentPath
        if (
          !decl?.isVariableDeclarator() ||
          !t.isIdentifier(decl.node.id) ||
          !decl.parentPath.isVariableDeclaration() ||
          decl.parentPath.parentPath.node !== fn.node.body
        )
          return
        if (decl.parentPath.node.kind !== 'const') {
          if (!receiver.imported) throw compilerError(path, 'BINGO_CONTEXT_READ')
          return
        }
        if (!receiver.imported) readonlySources.add(decl.node.id)
        // A tag uses the same guarded reader as a text expression. The fallback
        // still calls an unrelated service's method once during setup.
        reads.set(decl.node.id, receiver)
        return
      }
      if (!t.isExpression(args[0])) return
      const first = unwrap(args[0])
      // Props (including aliases) and signal.value are already live reads.
      // Never defer arbitrary function calls or computed property names.
      if (t.isMemberExpression(first) && !first.computed) {
        const object = unwrap(first.object)
        if (!t.isIdentifier(object)) return
        const receiverBinding = path.scope.getBinding(object.name)
        if (!receiverBinding) return
        if (
          propSources.has(receiverBinding.path.node) ||
          propSources.has(receiverBinding.identifier) ||
          (t.isIdentifier(first.property, { name: 'value' }) &&
            reactiveOrigin(receiverBinding.path) === 'handle')
        )
          providers.push({ ...receiver, call: path.node })
        return
      }
      if (!t.isIdentifier(first)) return
      const source = path.scope.getBinding(first.name)
      if (!source) return
      if (reactiveProps && isDestructuredProp(source.path)) {
        providers.push({ ...receiver, call: path.node })
        return
      }
      if (!source.path.isVariableDeclarator()) return
      providers.push({ ...receiver, call: path.node, source: source.identifier })
      // Only the data literal actually provided needs deep observation. Never
      // rewrite an external factory call or enable automatic mode for siblings.
      const init = source.path.node.init
      if (!init || !collection(init) || source.path.getFunctionParent() !== fn) return
      // A local alias can be declared after the literal. Guard the original import
      // only where it still resolves to the same binding, avoiding a premature read.
      if (
        receiver.imported &&
        source.path.scope.getBinding(receiver.imported.name)?.identifier !== receiver.imported
      )
        return
      const list = deep.get(source.identifier) ?? []
      list.push(receiver)
      deep.set(source.identifier, list)
    },
  })
  return {
    reads,
    deep,
    readonlySources,
    propSources,
    read(receiver: Token, init: t.Expression) {
      return method(
        receiver,
        '__bingoxRead',
        [],
        t.objectExpression([t.objectProperty(t.identifier('value'), init)]),
      )
    },
    // Do not proxy a literal merely because some other library has a method named provide.
    guard(tokens: Token[], wrapped: t.Expression, original: t.Expression) {
      if (tokens.some((item) => !item.imported)) return wrapped
      const condition = tokens
        .map(
          (item) =>
            t.memberExpression(
              t.cloneNode(item.imported!),
              t.identifier('__bingoxLive'),
            ) as t.Expression,
        )
        .reduce((a, b) => t.logicalExpression('||', a, b))
      return t.conditionalExpression(condition, wrapped, t.cloneNode(original, true))
    },
    link(tracked: Map<t.Identifier, 'signal' | 'computed'>) {
      for (const provider of providers) {
        if (provider.source && !tracked.has(provider.source)) continue
        const input = provider.call.arguments[0] as t.Expression
        provider.call.arguments[0] = method(
          provider,
          '__bingoxLive',
          [t.arrowFunctionExpression([], t.cloneNode(input))],
          input,
        )
      }
    },
  }
}
