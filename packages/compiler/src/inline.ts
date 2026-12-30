import type { NodePath } from '@babel/core'
import * as t from '@babel/types'

type View = { tree: t.JSXElement; fields: Set<string> }
const unsafeName = /^(ref$|on|children$|__proto__$|constructor$|prototype$|is$)/i
const excluded =
  /^(svg|math|foreignObject|script|style|template|form|input|textarea|select|option|iframe|object|video|audio|img|link)$/
const literal = (node: t.Node): node is t.StringLiteral | t.NumericLiteral =>
  t.isStringLiteral(node) || t.isNumericLiteral(node)

// Inspect the already-expanded return value. Limit the resulting tree, not just
// nesting depth: a chain of components can duplicate its child at every level.
function inspect(fn: t.FunctionDeclaration): View | undefined {
  const { body, directives } = fn.body
  if (fn.async || fn.generator || directives.length || body.length !== 1 || fn.params.length > 1)
    return
  const param = fn.params[0]
  if (param && !t.isIdentifier(param)) return
  const propName = param?.name
  const statement = body[0]
  if (!t.isReturnStatement(statement) || !t.isJSXElement(statement.argument)) return
  const fields = new Set<string>()
  let budget = 64
  function safe(node: t.JSXElement): boolean {
    const { name, attributes } = node.openingElement
    if (
      --budget < 0 ||
      !t.isJSXIdentifier(name) ||
      !/^[a-z][a-z0-9]*$/.test(name.name) ||
      excluded.test(name.name)
    )
      return false
    for (const attr of attributes) {
      if (
        --budget < 0 ||
        !t.isJSXAttribute(attr) ||
        !t.isJSXIdentifier(attr.name) ||
        unsafeName.test(attr.name.name) ||
        /^(value|selected|checked)$/i.test(attr.name.name) ||
        (attr.value && !t.isStringLiteral(attr.value))
      )
        return false
    }
    for (const child of node.children) {
      if (t.isJSXElement(child)) {
        if (!safe(child)) return false
      } else if (--budget < 0) return false
      else if (t.isJSXText(child)) continue
      else if (t.isJSXExpressionContainer(child)) {
        const expr = child.expression
        if (t.isJSXEmptyExpression(expr) || literal(expr)) continue
        if (
          !propName ||
          !t.isMemberExpression(expr) ||
          expr.computed ||
          !t.isIdentifier(expr.object, { name: propName }) ||
          !t.isIdentifier(expr.property) ||
          unsafeName.test(expr.property.name)
        )
          return false
        fields.add(expr.property.name)
      } else return false
    }
    return true
  }
  const tree = statement.argument
  if (safe(tree)) return { tree, fields }
}

// A caller's member read stays in the JSX text expression, where the normal
// compiler creates its subscription. No calls, computed keys or delayed bindings.
function safeRead(value: t.Expression, path: NodePath<t.JSXElement>) {
  if (literal(value)) return true
  let base: t.Expression = value
  while (t.isMemberExpression(base) && !base.computed && t.isIdentifier(base.property))
    base = base.object
  if (!t.isIdentifier(base)) return false
  const binding = path.scope.getBinding(base.name)
  if (!binding || !['param', 'const', 'let'].includes(binding.kind)) return false
  if (binding.path.isVariableDeclarator() && t.isFunction(binding.path.node.init)) return false
  return (
    binding.path.node.end != null &&
    path.node.start != null &&
    binding.path.node.end < path.node.start
  )
}

function expand(view: View, path: NodePath<t.JSXElement>) {
  if (path.node.children.length) return
  const args = new Map<string, t.Expression>()
  for (const attr of path.node.openingElement.attributes) {
    if (!t.isJSXAttribute(attr) || !t.isJSXIdentifier(attr.name)) return
    const name = attr.name.name
    // A keyed component is an identity boundary, even for a pure text view.
    if (name === 'key') return
    const value = t.isJSXExpressionContainer(attr.value) ? attr.value.expression : attr.value
    if (
      !view.fields.has(name) ||
      args.has(name) ||
      !t.isExpression(value) ||
      !safeRead(value, path)
    )
      return
    args.set(name, value)
  }
  if (args.size !== view.fields.size) return
  const tree = t.cloneNode(view.tree)
  t.traverseFast(tree, (node) => {
    if (!t.isJSXElement(node)) return
    node.children = node.children.map((child) => {
      if (!t.isJSXExpressionContainer(child)) return child
      const expr = child.expression
      const value =
        t.isMemberExpression(expr) && t.isIdentifier(expr.property)
          ? args.get(expr.property.name)
          : expr
      if (!value || t.isJSXEmptyExpression(value)) return child
      // JSX indentation normalization must never trim a prop's string value.
      if (literal(value) && String(value.value) && !/[\r\n\t]/.test(String(value.value)))
        return t.jsxText(String(value.value))
      return t.jsxExpressionContainer(t.cloneNode(value))
    })
  })
  path.replaceWith(tree)
  path.skip()
}

export function inlineComponents(program: NodePath<t.Program>): void {
  const views = new WeakMap<t.Node, View>()
  program.traverse({
    FunctionDeclaration: {
      exit(path) {
        const id = path.node.id
        if (!id || !/^[A-Z]/.test(id.name)) return
        const view = inspect(path.node)
        if (view) views.set(path.node, view)
      },
    },
    JSXElement: {
      exit(path) {
        const tag = path.node.openingElement.name
        if (!t.isJSXIdentifier(tag) || !/^[A-Z]/.test(tag.name)) return
        const binding = path.scope.getBinding(tag.name)
        if (!binding?.constant) return
        const view = views.get(binding.path.node)
        if (!view) return
        if (
          path.findParent(
            (p) =>
              p.isJSXElement() &&
              t.isJSXIdentifier(p.node.openingElement.name) &&
              excluded.test(p.node.openingElement.name.name),
          )
        )
          return
        expand(view, path)
      },
    },
  })
}
