import { template, type NodePath } from '@babel/core'
import * as t from '@babel/types'

// Explicit segments already use the target runtime's calling convention.
// A single-item array marks a live rest projection. Read only the winning
// property's value, and only when its consumer actually needs it.
const forward = template.statement(
  `
  function %%forward%%(tag, svg, ...parts) {
    const { Object, Array, TypeError } = globalThis
    const props = {}
    for (const part of parts) {
      const rest = Array.isArray(part)
      const source = rest ? part[0] : part
      for (const key of Object.keys(source)) {
        if (rest && (!/^[a-z_:][\\w:.-]*$/i.test(key) ||
            /^(children$|ref$|key$|bind:|__proto__$|constructor$|prototype$|srcdoc$)/i.test(key) ||
            (tag === 'button' && /^(action|pending)$/i.test(key))))
          throw new TypeError('BINGO_SPREAD: cannot forward ' + key)

        if (!tag) {
          Object.defineProperty(props, key, rest
            ? { configurable: true, enumerable: true, get: () => source[key] }
            : Object.getOwnPropertyDescriptor(source, key))
          continue
        }

        const event = /^on/i.test(key)
        if (event && !/^on[A-Z]/.test(key))
          throw new TypeError('BINGO_EVENT: invalid event name ' + key)
        const name = key === 'className' ? 'class' : key === 'htmlFor' ? 'for'
          : key === 'onDoubleClick' ? 'onDblclick'
          : event ? key.slice(0, 3) + key.slice(3).toLowerCase()
          : svg ? key : key.toLowerCase()
        props[name] = !rest ? source[key] : () => {
          const value = source[key]
          if (event && value && typeof value !== 'function')
            throw new TypeError('BINGO_EVENT: expected a function for ' + key)
          return value
        }
      }
    }
    return props
  }
  `,
  { syntacticPlaceholders: true },
)

/** Only a module forwarding a rest bag needs the runtime key checks. */
export function createForwarder(program: NodePath<t.Program>) {
  let id: t.Identifier | undefined
  return (native: boolean, svg: boolean, tag: string, parts: t.Expression[]) => {
    if (!id) {
      if (program.scope.hasOwnBinding('globalThis')) program.scope.rename('globalThis')
      id = program.scope.generateUidIdentifier('bg_forward')
      program.unshiftContainer('body', forward({ forward: t.cloneNode(id) }))
    }
    return t.callExpression(t.cloneNode(id), [
      t.stringLiteral(native ? tag : ''),
      t.booleanLiteral(svg),
      ...parts,
    ])
  }
}
