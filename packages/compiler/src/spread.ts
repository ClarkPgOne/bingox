import type { NodePath } from '@babel/core'
import * as t from '@babel/types'
import { unwrap } from './automatic.js'
import { isRestProps } from './destructure.js'
import { compilerError } from './diagnostics.js'

type Spread = NodePath<t.JSXSpreadAttribute>

// A const object contributes its declared keys. Read the actual receiver on
// each access so getters, automatic stores and deleted keys behave like JSX.
function shape(path: Spread, source: t.Expression) {
  if (t.isObjectExpression(source)) return source
  let scope = path.scope
  let value: t.Node = source
  const seen = new Set<t.Identifier>()
  while (t.isIdentifier(value)) {
    const binding = scope.getBinding(value.name)
    if (
      !binding?.constant ||
      binding.kind !== 'const' ||
      seen.has(binding.identifier) ||
      !binding.path.isVariableDeclarator() ||
      binding.path.node.id !== binding.identifier ||
      !binding.path.node.init
    )
      return
    seen.add(binding.identifier)
    scope = binding.path.scope
    value = unwrap(binding.path.node.init)
    if (t.isCallExpression(value) && t.isIdentifier(value.callee)) {
      const spec = scope.getBinding(value.callee.name)?.path
      if (
        !spec?.isImportSpecifier() ||
        !t.isIdentifier(spec.node.imported, { name: 'reactive' }) ||
        !spec.parentPath.isImportDeclaration() ||
        !['@bingox/store', '@bingox/store/debug'].includes(spec.parentPath.node.source.value) ||
        !t.isExpression(value.arguments[0])
      )
        return
      value = unwrap(value.arguments[0])
    }
  }
  if (t.isObjectExpression(value)) return value
}

function owner(name: string, svg: boolean) {
  if (name === 'className') return 'class'
  if (name === 'htmlFor') return 'for'
  if (name === 'onDoubleClick') return 'ondblclick'
  return svg && !/^on[A-Z]/.test(name) ? name : name.toLowerCase()
}

// Expand before state, projection and template planning. Each winning key
// follows the ordinary JSX path. Rest keys are known only at component setup.
export function expandSpreads(
  path: NodePath<t.JSXElement>,
  svg: boolean,
  jsxText: (text: string) => string,
) {
  const opening = path.get('openingElement')
  const tag = opening.node.name
  const native = t.isJSXIdentifier(tag) && /^[a-z]/.test(tag.name)
  const button = native && tag.name === 'button'
  const attrs = opening.get('attributes')
  const bound = new Set<string>()
  const reserved = new Set<string>()
  for (const attr of attrs) {
    if (!attr.isJSXAttribute()) continue
    const { name, value } = attr.node
    if (t.isJSXNamespacedName(name)) {
      if (native && /^bind$/i.test(name.namespace.name) && name.namespace.name !== 'bind')
        throw compilerError(attr, 'BINGO_SPREAD')
      if (name.namespace.name === 'bind') {
        const field = name.name.name
        bound.add(field)
        bound.add('onUpdate' + field[0].toUpperCase() + field.slice(1))
      }
      continue
    }
    const key = name.name
    if (native && /^ref$/i.test(key) && key !== 'ref') throw compilerError(attr, 'BINGO_SPREAD')
    if (/^(ref|key|children)$/.test(key)) {
      if (
        key === 'children' &&
        path.node.children.some((child) =>
          t.isJSXText(child)
            ? !!jsxText(child.value)
            : !(t.isJSXExpressionContainer(child) && t.isJSXEmptyExpression(child.expression)),
        )
      )
        throw compilerError(attr, 'BINGO_SPREAD')
      if (reserved.has(key)) throw compilerError(attr, 'BINGO_SPREAD')
      reserved.add(key)
    }
    if (
      button &&
      key === 'action' &&
      t.isJSXExpressionContainer(value) &&
      !t.isStringLiteral(value.expression)
    )
      throw compilerError(attr, 'BINGO_ACTION')
    if (
      native &&
      /^on/i.test(key) &&
      (!/^on[A-Z]/.test(key) ||
        !t.isJSXExpressionContainer(value) ||
        t.isStringLiteral(unwrap(value.expression)) ||
        t.isTemplateLiteral(unwrap(value.expression)))
    )
      throw compilerError(attr, 'BINGO_EVENT')
  }

  const result: typeof opening.node.attributes = []
  const winners = new Map<string, t.JSXAttribute>()
  function add(attr: t.JSXAttribute) {
    const name = attr.name
    if (t.isJSXIdentifier(name)) winners.set(native ? owner(name.name, svg) : name.name, attr)
    result.push(attr)
  }
  for (const attr of attrs) {
    if (attr.isJSXAttribute()) {
      add(attr.node)
      continue
    }
    if (!attr.isJSXSpreadAttribute()) continue
    if (isRestProps(attr)) {
      if (bound.size) throw compilerError(attr, 'BINGO_SPREAD')
      result.push(attr.node)
      continue
    }
    const source = unwrap(attr.node.argument)
    const object = t.isExpression(source) && shape(attr, source)
    if (!object) throw compilerError(attr, 'BINGO_SPREAD')
    for (const field of object.properties) {
      if (
        t.isSpreadElement(field) ||
        field.computed ||
        (!t.isIdentifier(field.key) && !t.isStringLiteral(field.key))
      )
        throw compilerError(attr, 'BINGO_SPREAD')
      const key = t.isIdentifier(field.key) ? field.key.name : field.key.value
      if (
        !/^[a-z_:][\w:.-]*$/i.test(key) ||
        /^(?:key$|ref$|children$|bind:|__proto__$|constructor$|prototype$|srcdoc$)/i.test(key) ||
        (button && /^(action|pending)$/i.test(key)) ||
        (bound.size &&
          (native
            ? /^(value|checked|selected|type|multiple|debounce)$/i.test(key)
            : bound.has(key)))
      )
        throw compilerError(attr, 'BINGO_SPREAD')
      const raw = t.isObjectProperty(field) ? unwrap(field.value) : field
      if (
        native &&
        /^on/i.test(key) &&
        (!/^on[A-Z]/.test(key) || t.isStringLiteral(raw) || t.isTemplateLiteral(raw))
      )
        throw compilerError(attr, 'BINGO_EVENT')
      const value = t.isIdentifier(source)
        ? t.memberExpression(t.cloneNode(source), t.stringLiteral(key), true)
        : t.isObjectProperty(field) && t.isExpression(field.value)
          ? field.value
          : undefined
      if (!value) throw compilerError(attr, 'BINGO_SPREAD')
      const next = t.jsxAttribute(t.jsxIdentifier(key), t.jsxExpressionContainer(value))
      t.inherits(next, attr.node)
      add(next)
    }
  }
  opening.node.attributes = result.filter(
    (attr) =>
      !t.isJSXAttribute(attr) ||
      !t.isJSXIdentifier(attr.name) ||
      attr === winners.get(native ? owner(attr.name.name, svg) : attr.name.name),
  )
}
