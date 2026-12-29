import type { NodePath } from '@babel/core'
import * as t from '@babel/types'
import { reactiveOrigin, unwrap } from './automatic.js'

export function branchReaders(
  program: NodePath<t.Program>,
  built: WeakSet<t.Expression>,
  helper: (name: 'branch' | 'branchGuard' | 'childSlots') => t.Identifier,
) {
  const candidates = new WeakSet<t.ArrowFunctionExpression>()
  const keys = new WeakMap<t.Expression, t.ReturnStatement>()

  function arm(expr: t.Expression) {
    const returned = keys.get(unwrap(expr) as t.Expression)
    const value = returned?.argument
    if (returned && value) {
      // A getter can have side effects. Supply the sampled key as a prop
      // even if the component reads it several times.
      const id = program.scope.generateUidIdentifier('identity')
      returned.argument = t.cloneNode(id)
      return {
        view: t.arrowFunctionExpression([id], expr),
        key: t.arrowFunctionExpression([], value),
      }
    }
    return { view: t.arrowFunctionExpression([], expr), key: undefined }
  }

  function lower(expr: t.Expression, select?: t.Identifier): t.CallExpression | undefined {
    const node = unwrap(expr)
    const ternary = t.isConditionalExpression(node)
    if (!ternary && !t.isLogicalExpression(node, { operator: '&&' })) return
    const yes = ternary ? node.consequent : node.right
    const no = ternary ? node.alternate : undefined
    // Each nested choice starts observing only after the outer arm is selected.
    const innerYes = lower(yes, select)
    const innerNo = no && lower(no, select)
    if (
      !innerYes &&
      !innerNo &&
      !built.has(unwrap(yes) as t.Expression) &&
      !(no && built.has(unwrap(no) as t.Expression))
    )
      return
    const a = arm(innerYes ?? yes)
    const b = no && arm(innerNo ?? no)
    const args: t.Expression[] = [
      t.arrowFunctionExpression([], ternary ? node.test : node.left),
      a.view,
    ]
    if (b || a.key) args.push(b?.view ?? t.nullLiteral())
    if (a.key || b?.key) args.push(a.key ?? t.nullLiteral())
    if (b?.key) args.push(b.key)
    return t.callExpression(select ?? helper('branch'), args)
  }

  return {
    key(node: t.Expression, method: t.ObjectMethod) {
      const statement = method.body.body[0]
      if (t.isReturnStatement(statement)) keys.set(node, statement)
    },
    siblings(children: t.Expression[]) {
      const indexes: t.Expression[] = []
      const values = children.map((child, index) => {
        const node = unwrap(child)
        if (!t.isConditionalExpression(node) && !t.isLogicalExpression(node, { operator: '&&' }))
          return child
        const select = program.scope.generateUidIdentifier('select')
        const choice = lower(child, select)
        if (!choice) return child
        indexes.push(t.numericLiteral(index))
        return t.arrowFunctionExpression([select], choice)
      })
      const array = t.arrayExpression(values)
      return indexes.length ? t.callExpression(helper('childSlots'), [array, ...indexes]) : array
    },
    // A component may inspect, return or render its children more than once.
    // Keep the getter lazy and only project a known signal test, never an arbitrary
    // getter, method call, or a logical expression that also returns the object.
    guard(expr: t.Expression, path: NodePath, tracked: ReadonlyMap<t.Identifier, unknown>) {
      const node = unwrap(expr)
      const ternary = t.isConditionalExpression(node)
      if (!ternary && !t.isLogicalExpression(node, { operator: '&&' })) return
      const yes = unwrap(ternary ? node.consequent : node.right) as t.Expression
      const no = ternary ? (unwrap(node.alternate) as t.Expression) : undefined
      if (!built.has(yes) && !(no && built.has(no))) return
      // Explicit component keys can request a new instance while the guard stays true.
      if (keys.has(yes) || (no && keys.has(no))) return
      const test = unwrap(ternary ? node.test : node.left)
      if (
        !t.isMemberExpression(test) ||
        test.computed ||
        !t.isIdentifier(test.property, { name: 'value' }) ||
        !t.isIdentifier(test.object)
      )
        return
      const binding = path.scope.getBinding(test.object.name)
      if (
        !binding ||
        (!tracked.has(binding.identifier) && reactiveOrigin(binding.path) !== 'handle')
      )
        return
      const guard = t.callExpression(helper('branchGuard'), [test.object])
      if (ternary) node.test = guard
      else node.left = guard
    },
    reader(expr: t.Expression) {
      const read = t.arrowFunctionExpression([], expr)
      const node = unwrap(expr)
      if (t.isConditionalExpression(node) || t.isLogicalExpression(node, { operator: '&&' }))
        candidates.add(read)
      return read
    },
    // Keep the original syntactic branches visible to the HMR identity pass.
    finish() {
      program.traverse({
        ArrowFunctionExpression: {
          exit(path) {
            if (!candidates.has(path.node) || !t.isExpression(path.node.body)) return
            const result = lower(path.node.body)
            if (result) path.replaceWith(result)
          },
        },
      })
    },
  }
}
