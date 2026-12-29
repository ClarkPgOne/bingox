import type { NodePath } from '@babel/core'
import * as t from '@babel/types'
import { methodWrite, unwrap } from './automatic.js'
import type { CompilerDiagnostic } from './diagnostics.js'

// Hot updates can use the list's actual key even though the component still
// receives a lazy key prop. Never infer this connection for a handwritten For.
export const keyedSources = new WeakSet<t.JSXAttribute>()
export const keyedComponentRows = new WeakSet<t.ArrowFunctionExpression>()

// Keyed maps describe dense arrays. Leave known custom collections,
// arbitrary factory calls and array literals with holes on the ordinary JS path.
function arraySource(
  source: t.Node,
  path: NodePath,
  component: boolean,
  seen?: Set<t.Identifier>,
): boolean {
  if (t.isMemberExpression(source)) {
    if (!component) return true
    let root = source.object
    while (t.isMemberExpression(root)) root = root.object
    return !t.isIdentifier(root) || !!path.scope.getBinding(root.name)
  }
  if (t.isCallExpression(source))
    return (
      t.isMemberExpression(source.callee) &&
      !source.callee.computed &&
      t.isIdentifier(source.callee.property) &&
      /^(filter|slice|concat|toSorted|toReversed|toSpliced)$/.test(source.callee.property.name) &&
      (!component || arraySource(source.callee.object, path, true, seen))
    )
  if (t.isIdentifier(source)) {
    const binding = path.scope.getBinding(source.name)
    if (
      component &&
      (!binding ||
        seen?.has(binding.identifier) ||
        binding.referencePaths.some((ref) => methodWrite(ref, 'map')))
    )
      return false
    if (!binding?.path.isVariableDeclarator() || !binding.path.node.init) return true
    const init = component ? unwrap(binding.path.node.init) : binding.path.node.init
    // Follow aliases and array pipelines, guarding against cyclic declarations.
    if (
      component &&
      (t.isIdentifier(init) || t.isCallExpression(init) || t.isMemberExpression(init))
    ) {
      seen ??= new Set()
      seen.add(binding.identifier)
      if (t.isCallExpression(init) && t.isIdentifier(init.callee)) {
        const factory = binding.path.scope.getBinding(init.callee.name)?.path
        if (!factory?.isImportSpecifier() || !factory.parentPath.isImportDeclaration()) return false
        const name = factory.node.imported
        const from = factory.parentPath.node.source.value
        if (from === 'bingox' && t.isIdentifier(name, { name: 'derived' })) return true
        return (
          (from === '@bingox/store' || from === '@bingox/store/debug') &&
          t.isIdentifier(name, { name: 'reactive' }) &&
          t.isExpression(init.arguments[0]) &&
          arraySource(unwrap(init.arguments[0]), binding.path, true, seen)
        )
      }
      return arraySource(init, binding.path, true, seen)
    }
    if (!t.isArrayExpression(init)) return !t.isObjectExpression(init) && !t.isNewExpression(init)
    source = init
  }
  return t.isArrayExpression(source) && !source.elements.includes(null)
}

function html(tag: t.JSXOpeningElement['name']) {
  return (
    t.isJSXIdentifier(tag) && /^[a-z][a-z0-9]*$/.test(tag.name) && !/^(svg|math)$/.test(tag.name)
  )
}

function stableComponent(tag: t.JSXOpeningElement['name'], path: NodePath) {
  if (!t.isJSXIdentifier(tag) || !/^[A-Z]/.test(tag.name)) return false
  const binding = path.scope.getBinding(tag.name)
  return (
    binding &&
    !binding.constantViolations.length &&
    (binding.kind === 'module' ||
      binding.path.isFunctionDeclaration() ||
      (binding.kind === 'const' &&
        binding.path.isVariableDeclarator() &&
        binding.path.node.id === binding.identifier))
  )
}

// Extract only item or item.field paths. Keys must not depend on a changing
// position, another binding or a call that would run separately from the row.
function keyPath(node: t.Node, name: string) {
  while (t.isMemberExpression(node) && !node.computed && t.isIdentifier(node.property))
    node = node.object
  return t.isIdentifier(node, { name })
}

/** Reuse the For compiler and runtime, including its projected text-row path. */
export function lowerKeyedMaps(
  program: NodePath<t.Program>,
  enabled: (path: NodePath) => boolean,
  filename: string,
  warn?: (warning: CompilerDiagnostic) => void,
  onFallback?: (node: t.CallExpression | t.OptionalCallExpression) => void,
) {
  const dynamic = program.scope.hasGlobal('eval')
  if (dynamic && !warn && !onFallback) return
  let local: t.Identifier | undefined
  program.traverse({
    JSXExpressionContainer(path) {
      const parent = path.parentPath
      if (!parent.isJSXElement() && !parent.isJSXFragment()) return
      const call = path.get('expression')
      if (!call.isCallExpression() && !call.isOptionalCallExpression()) return
      const expr = call.node
      const { callee } = expr
      if (
        (!t.isMemberExpression(callee) && !t.isOptionalMemberExpression(callee)) ||
        callee.computed ||
        !t.isIdentifier(callee.property, { name: 'map' })
      )
        return
      const fn = call.get('arguments.0') as NodePath
      if (!fn?.isArrowFunctionExpression() && !fn?.isFunctionExpression()) return
      const { body, params } = fn.node
      const last = t.isBlockStatement(body) ? body.body.at(-1) : body
      const row = t.isReturnStatement(last) ? last.argument : last
      if (!t.isJSXElement(row)) return
      const { name, attributes: attrs } = row.openingElement
      const keys = attrs.filter(
        (a): a is t.JSXAttribute =>
          t.isJSXAttribute(a) && t.isJSXIdentifier(a.name, { name: 'key' }),
      )
      if (!keys.length) return
      const skip = (hint: string) => {
        onFallback?.(expr)
        const start = keys[0].loc?.start
        warn?.({
          code: 'BINGO_KEYED_MAP',
          message: 'This .map() can rebuild every row on update despite the key.',
          hint: hint + ' Use <For> for explicit row identity.',
          filename,
          line: start?.line,
          column: start?.column,
        })
      }
      const item = params[0]
      if (dynamic) return skip('Direct eval prevents safe rewriting of row parameters.')
      if (
        !parent.isJSXElement() ||
        !html(parent.node.openingElement.name) ||
        path.findParent(
          (p) =>
            p.isJSXElement() &&
            t.isJSXIdentifier(p.node.openingElement.name) &&
            /^(svg|math)$/.test(p.node.openingElement.name.name),
        )
      )
        return skip('Place the map directly inside an HTML element outside SVG or MathML.')
      if (
        !call.isCallExpression() ||
        !t.isMemberExpression(callee) ||
        call.node.arguments.length !== 1 ||
        !fn.isArrowFunctionExpression() ||
        fn.node.async ||
        params.length > 2 ||
        !t.isIdentifier(item) ||
        row !== body
      )
        return skip('Use items.map((item, index) => <Row ... />) with a single expression.')
      const component = !html(name)
      if (component ? !stableComponent(name, fn) : !enabled(path))
        return skip(
          component
            ? 'Use an imported or locally declared component with a stable name.'
            : 'Enable automatic mode for keyed HTML rows.',
        )
      if (!t.isExpression(callee.object) || !arraySource(callee.object, path, component))
        return skip('Map a dense array with the standard array methods.')
      if (attrs.some((attr) => t.isJSXSpreadAttribute(attr)))
        return skip('Pass row attributes explicitly.')
      const key = t.isJSXExpressionContainer(keys[0].value) && keys[0].value.expression
      if (keys.length !== 1 || !key || !t.isExpression(key) || !keyPath(key, item.name))
        return skip('Use one stable item key such as key={item.id}, independent of the index.')

      // Validate the whole callback before touching it. A nested function may
      // shadow either parameter, so only rewrite references to these bindings.
      const reads: NodePath<t.Identifier>[] = []
      const invalid = () => skip('Use simple, read-only item and index parameters.')
      for (const param of params) {
        if (!t.isIdentifier(param)) return invalid()
        const binding = fn.scope.getBinding(param.name)
        if (!binding?.constant || binding.identifier !== param) return invalid()
        for (const ref of binding.referencePaths) {
          if (ref.findParent((p) => (!component && p.node === keys[0]) || p.isTSType())) continue
          if (!ref.isIdentifier()) return invalid()
          reads.push(ref)
        }
      }
      // Clone the selector before rewriting the component's key prop to use
      // the same live item accessor as every other prop and event handler.
      const by = t.arrowFunctionExpression([t.identifier(item.name)], t.cloneNode(key))
      for (const ref of reads) {
        if (ref.parentPath.isObjectProperty()) ref.parentPath.node.shorthand = false
        ref.replaceWith(t.callExpression(t.identifier(ref.node.name), []))
      }
      if (component) keyedComponentRows.add(fn.node)
      else attrs.splice(attrs.indexOf(keys[0]), 1)
      local ??= program.scope.generateUidIdentifier('BingoFor')
      const tag = () => t.jsxIdentifier(local!.name)
      const prop = (name: string, value: t.Expression) =>
        t.jsxAttribute(t.jsxIdentifier(name), t.jsxExpressionContainer(value))
      const each = prop('each', callee.object)
      if (component) keyedSources.add(each)
      path.replaceWith(
        t.jsxElement(
          t.jsxOpeningElement(tag(), [each, prop('by', by)]),
          t.jsxClosingElement(tag()),
          [t.jsxExpressionContainer(fn.node)],
        ),
      )
    },
  })
  if (!local) return
  const [synthetic] = program.unshiftContainer(
    'body',
    t.importDeclaration([t.importSpecifier(local, t.identifier('For'))], t.stringLiteral('bingox')),
  )
  // planLists needs both the synthesized import and the updated parameter uses.
  program.scope.crawl()
  // All generated tags are planned as listBlock calls. Do not leave a second
  // runtime import behind when the user supplies a custom compiler runtime.
  return synthetic
}
