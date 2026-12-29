import type { NodePath } from '@babel/core'
import * as t from '@babel/types'
import { unwrap } from './automatic.js'

export function branchReaders(
  program: NodePath<t.Program>,
  built: WeakSet<t.Expression>,
  helper: (name: 'branch') => t.Identifier,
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

  function lower(expr: t.Expression): t.CallExpression | undefined {
    const node = unwrap(expr)
    const ternary = t.isConditionalExpression(node)
    if (!ternary && !t.isLogicalExpression(node, { operator: '&&' })) return
    const yes = ternary ? node.consequent : node.right
    const no = ternary ? node.alternate : undefined
    // Each nested choice starts observing only after the outer arm is selected.
    const innerYes = lower(yes)
    const innerNo = no && lower(no)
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
    return t.callExpression(helper('branch'), args)
  }

  return {
    key(node: t.Expression, method: t.ObjectMethod) {
      const statement = method.body.body[0]
      if (t.isReturnStatement(statement)) keys.set(node, statement)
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
