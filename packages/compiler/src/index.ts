import { template, transformSync, type NodePath, type PluginObj } from '@babel/core'
import * as t from '@babel/types'
import { branchReaders } from './branch.js'
import { committedInputs, passwordBinding } from './features.js'
import { actionButton, fieldKey, smartControl, stateMacro } from './features.js'
import { transformCommunication } from './communication.js'
import { planContexts } from './context.js'
import { isComponentFunction, outerExpression, tagRoot, unboundRead } from './component.js'
import { transformDestructuredProps } from './destructure.js'
import { expandSpreads } from './spread.js'
import { createForwarder } from './forward.js'
import { inlineComponents } from './inline.js'
import { checkBinding, componentModel } from './model.js'
import { projectProps, staticAttribute } from './props.js'
import {
  automaticMode,
  collection,
  inferCalculation,
  isAutomaticDirective,
  signalHandle,
  reactiveOrigin,
  type AutomaticSource,
} from './automatic.js'
import { hotEntry } from './hot.js'
import { lowerKeyedMaps } from './keyed.js'
import { withDiagnostic, compilerError, type CompilerDiagnostic } from './diagnostics.js'
export {
  describeComponents,
  type CommunicationDescription,
  type ComponentDescription,
  type PropDescription,
} from './describe.js'
export { toDiagnostic, type CompilerDiagnostic } from './diagnostics.js'

export interface CompileOptions {
  filename?: string
  runtime?: string
  store?: string
  automatic?: boolean
  /** Set to false to keep 1.0 setup snapshots for destructured component props. */
  reactiveProps?: boolean
  hot?: boolean
  /** Shared dev-only context supplied by the Vite plugin. */
  hotRuntime?: string
  server?: boolean
  hydrate?: boolean
  debug?: boolean
  /** Non-fatal guidance for keyed maps that retain ordinary JavaScript semantics. */
  onWarning?: (warning: CompilerDiagnostic) => void
}
type Helper =
  | 'reactive'
  | 'deepSignal'
  | 'signal'
  | 'branch'
  | 'branchGuard'
  | 'childSlots'
  | 'selectSource'
  | 'For'
  | 'traceList'
  | 'computed'
  | 'component'
  | 'element'
  | 'formElement'
  | 'smartInput'
  | 'fragment'
  | 'template'
  | 'listBlock'

function isComponent(path: NodePath) {
  const fn = path.parentPath?.parentPath?.parentPath
  return !!fn && fn.isFunction() && t.isBlockStatement(fn.node.body) && isComponentFunction(fn)
}

// Render paths accept a live selector. Other expressions can pass the
// result to DOM APIs, including via an ordinary factory or a JSX prop.
function rendersSelector(path: NodePath, seen?: Map<t.Identifier, boolean>): boolean {
  const value = outerExpression(path)
  const parent = value.parentPath
  if (parent?.isJSXElement() || parent?.isJSXFragment()) return true
  if (parent?.isJSXExpressionContainer()) return !parent.parentPath.isJSXAttribute()
  if (
    (parent?.isLogicalExpression() && (value.key === 'right' || parent.node.operator !== '&&')) ||
    (parent?.isConditionalExpression() && value.key !== 'test') ||
    parent?.isArrayExpression()
  )
    return rendersSelector(parent, seen)
  // A DocumentFragment drains on insertion. Keep a saved view lazy when
  // every use renders it, so each new branch owns a fresh live region.
  if (parent?.isVariableDeclarator() && value.key === 'init' && t.isIdentifier(parent.node.id)) {
    const binding = parent.scope.getBinding(parent.node.id.name)
    if (
      binding?.kind !== 'const' ||
      !binding.constant ||
      !binding.referencePaths.length ||
      parent.scope.hasGlobal('eval')
    )
      return false
    seen ??= new Map()
    const known = seen.get(binding.identifier)
    if (known !== undefined) return known
    // Reject cycles and visit shared aliases only once.
    seen.set(binding.identifier, false)
    const renders = binding.referencePaths.every((ref) => rendersSelector(ref, seen))
    seen.set(binding.identifier, renders)
    return renders
  }
  if (!parent?.isReturnStatement() && !parent?.isArrowFunctionExpression()) return false
  const fn = path.getFunctionParent()
  if (!fn) return false
  if (isComponentFunction(fn)) return true
  if (fn.node.async || fn.node.generator) return false
  // A reader returned as a child is itself rendered. Invoked factories may
  // supply their result to arbitrary code and must still produce a node.
  return (fn.isArrowFunctionExpression() || fn.isFunctionExpression()) && rendersSelector(fn, seen)
}

function transformState(
  program: NodePath<t.Program>,
  helper: (key: Helper) => t.Identifier,
  enabled: (path: NodePath) => boolean,
  debug: boolean,
  debugStore: boolean,
  reactiveProps: boolean,
  server: boolean,
  filename: string,
  warn: CompileOptions['onWarning'],
) {
  const contexts = planContexts(program, reactiveProps)
  const sources = new Map<t.Identifier, AutomaticSource>()
  const sensitiveFields = new Set<t.Identifier>()
  const tracked = new Map<t.Identifier, 'signal' | 'computed'>()
  // Discover declarations first. A closure may reference a variable declared later.
  program.traverse({
    VariableDeclarator(path) {
      if (!isComponent(path) || !path.parentPath.isVariableDeclaration()) return
      const { id, init } = path.node
      const kind = path.parentPath.node.kind
      if (!t.isIdentifier(id)) return
      const auto = enabled(path)
      const consumer = contexts.reads.get(id)
      if (consumer && init) {
        path.node.init = contexts.read(consumer, init)
        id.typeAnnotation = null
        tracked.set(id, 'computed')
        sources.set(id, undefined)
        return
      }
      const sensitive = passwordBinding(path, id.name)
      if (sensitive) sensitiveFields.add(id)
      const special = stateMacro(path, kind, helper, server, filename, sensitive)
      if (special) {
        id.typeAnnotation = null
        const original = t.isCallExpression(init) ? init.arguments[0] : undefined
        sources.set(id, special === 'signal' && original ? collection(original) : undefined)
        tracked.set(id, special)
        return
      }
      const providers = !auto && contexts.deep.get(id)
      const deep = (auto || providers) && init ? collection(init) : undefined
      // Check bindings before the next traversal removes automatic directives.
      // A literal is wrapped here. Expressions, aliases and reassigned variables
      // may instead refer to plain data by the time of the call.
      if (warn && auto && deep && (kind === 'const' || kind === 'let')) {
        const binding = path.scope.getBinding(id.name)
        if (binding?.constant)
          for (const ref of binding.referencePaths) {
            const parent = ref.parentPath
            if (
              !parent?.isCallExpression() ||
              parent.node.arguments[0] !== ref.node ||
              !t.isIdentifier(parent.node.callee, { name: 'structuredClone' }) ||
              ref.scope.getBinding('structuredClone')
            )
              continue
            warn({
              code: 'BINGO_REACTIVE_CLONE',
              message: 'structuredClone cannot copy this automatically reactive object or array.',
              hint: 'Use snapshot from @bingox/store for an independent copy of form data.',
              filename,
              line: ref.node.loc?.start.line,
              column: ref.node.loc?.start.column,
            })
          }
      }
      let mode: 'signal' | 'computed'
      let inferred: ReturnType<typeof inferCalculation> = false
      if (kind === 'let') {
        mode = 'signal'
        // A typed ref such as let node!: HTMLElement now has an initializer.
        path.node.definite = null
        path.node.init = t.callExpression(helper(deep ? 'deepSignal' : 'signal'), [
          init ?? t.unaryExpression('void', t.numericLiteral(0)),
        ])
      } else if (kind === 'const' && init && deep) {
        path.node.init = t.callExpression(helper('reactive'), [init])
        if (debugStore && !sensitive) path.node.init.arguments.push(t.stringLiteral(id.name))
        if (providers) path.node.init = contexts.guard(providers, path.node.init, init)
        sources.set(id, deep)
        return
      } else if (
        kind === 'const' &&
        init &&
        auto &&
        (inferred = inferCalculation(path, init, sources, reactiveProps))
      ) {
        mode = 'computed'
        path.node.init = t.callExpression(helper('computed'), [t.arrowFunctionExpression([], init)])
      } else if (kind === 'const' && t.isCallExpression(init) && t.isIdentifier(init.callee)) {
        const imported = path.scope.getBinding(init.callee.name)?.path
        const macro =
          imported?.isImportSpecifier() &&
          t.isIdentifier(imported.node.imported, { name: 'derived' }) &&
          imported.parentPath.isImportDeclaration() &&
          imported.parentPath.node.source.value === 'bingox'
        if (!macro) {
          if (auto && signalHandle(path, init.callee)) sources.set(id, 'handle')
          return
        }
        mode = 'computed'
        init.callee = helper('computed')
      } else return
      if (!sensitive && t.isCallExpression(path.node.init)) {
        if (deep ? debugStore : debug) path.node.init.arguments.push(t.stringLiteral(id.name))
        const primitive =
          kind === 'let' &&
          (t.isStringLiteral(init) || t.isNumericLiteral(init) || t.isBooleanLiteral(init))
        if (primitive && !server)
          path.node.init.arguments.push(
            t.stringLiteral(
              fieldKey(path, id.name, filename === 'Component.tsx' ? undefined : filename),
            ),
          )
      }
      if (providers && init && deep && t.isCallExpression(path.node.init)) {
        const shallow = t.callExpression(helper('signal'), [t.cloneNode(init, true)])
        path.node.init = contexts.guard(providers, path.node.init, shallow)
      }
      id.typeAnnotation = null
      sources.set(id, inferred === 'array' ? 'array' : deep)
      tracked.set(id, mode)
    },
  })
  contexts.link(tracked)
  program.traverse({
    // Keyed maps and state discovery have both consumed module and function directives.
    Directive(path) {
      if (isAutomaticDirective(path.node)) path.remove()
    },
    Identifier(path) {
      const binding = path.scope.getBinding(path.node.name)
      if (!binding || !tracked.has(binding.identifier)) return
      const parent = path.parentPath
      if (path.node === binding.identifier || parent.isTSType()) return
      const write =
        (parent.isAssignmentExpression() && path.key === 'left') || parent.isUpdateExpression()
      if (!write && !path.isReferencedIdentifier()) return
      if (write && tracked.get(binding.identifier) === 'computed') {
        throw compilerError(
          path,
          contexts.reads.has(binding.identifier) ? 'BINGO_CONTEXT_READ' : 'BINGO_DERIVED_WRITE',
        )
      }
      if (parent.isObjectProperty() && parent.node.shorthand) parent.node.shorthand = false
      const read = t.memberExpression(t.identifier(path.node.name), t.identifier('value'))
      path.replaceWith(unboundRead(path, read))
      path.skip()
    },
    AssignmentExpression(path) {
      const left = path.node.left
      if (!t.isPattern(left)) return
      for (const name of Object.keys(t.getBindingIdentifiers(left))) {
        const binding = path.scope.getBinding(name)
        if (binding && tracked.has(binding.identifier)) {
          throw compilerError(path, 'BINGO_DESTRUCTURE')
        }
      }
    },
  })
  return { tracked, sensitiveFields, sources, contexts }
}

function jsxName(name: t.JSXIdentifier | t.JSXNamespacedName) {
  return t.isJSXIdentifier(name) ? name.name : name.namespace.name + ':' + name.name.name
}

function componentName(
  name: t.JSXIdentifier | t.JSXMemberExpression,
  source?: t.Expression,
): t.Expression {
  return t.isJSXIdentifier(name)
    ? (source ?? t.identifier(name.name))
    : t.memberExpression(componentName(name.object, source), t.identifier(name.property.name))
}

function isSvg(path: NodePath<t.JSXElement>) {
  let parent: NodePath | null = path
  while (parent) {
    if (parent.isJSXElement()) {
      const name = parent.node.openingElement.name
      if (t.isJSXIdentifier(name, { name: 'svg' })) return true
      if (parent !== path && t.isJSXIdentifier(name, { name: 'foreignObject' })) return false
    }
    parent = parent.parentPath
  }
  return false
}

function getter(key: string, expr: t.Expression) {
  return t.objectMethod(
    'get',
    t.stringLiteral(key),
    [],
    t.blockStatement([t.returnStatement(expr)]),
  )
}

// Whitespace between expressions on a single line is visible; indentation on empty lines is not.
function jsxText(value: string) {
  const lines = value.replace(/\t/g, ' ').split(/\r\n|\n|\r/)
  return lines
    .map((s, i) => {
      if (i) s = s.trimStart()
      if (i !== lines.length - 1) s = s.trimEnd()
      return s
    })
    .filter(Boolean)
    .join(' ')
}

// A barrel or a local alias hides the original binding. Check identity once at
// invocation, without re-evaluating a dynamic tag or inspecting unrelated props.
const indirectList = template.statement(
  `
  function %%name%%(view, props) {
    return %%component%%(view, view === %%owner%% ? {
      get each() { return %%select%%(props.each) },
      get by() { return props.by },
      get children() { return props.children }
    } : props)
  }
  `,
  { syntacticPlaceholders: true },
)

// Projection is safe only when parameter reads are immediate zero-argument accessor calls.
// Escaped accessors, nested functions, JSX subtrees and dynamic attributes keep ordinary row scopes.
function planLists(program: NodePath<t.Program>) {
  const planned = new WeakMap<t.JSXElement, t.Expression[]>()
  const owners = new WeakSet<t.JSXElement>()
  program.traverse({
    JSXElement(path) {
      const tag = path.node.openingElement.name
      const namespace = t.isJSXMemberExpression(tag) && tag.property.name === 'For'
      const local = namespace ? tag.object : tag
      if (!t.isJSXIdentifier(local)) return
      const binding = path.scope.getBinding(local.name)?.path
      if (
        !binding?.parentPath?.isImportDeclaration() ||
        binding.parentPath.node.source.value !== 'bingox' ||
        (namespace
          ? !binding.isImportNamespaceSpecifier()
          : !binding.isImportSpecifier() || !t.isIdentifier(binding.node.imported, { name: 'For' }))
      )
        return
      // A rest bag may supply or override each. Resolve its live winning
      // property before applying the selector, even for a direct For import.
      if (path.node.openingElement.attributes.some((attr) => t.isJSXSpreadAttribute(attr))) return
      // Both explicit For and lowered maps can own nested selectors. Register the
      // parent before creating its rows, including outside a direct HTML host.
      owners.add(path.node)
      const parent = path.parentPath
      if (namespace || !parent.isJSXElement() || isSvg(path)) return
      const host = parent.node.openingElement.name
      if (!t.isJSXIdentifier(host) || !/^[a-z]/.test(host.name)) return
      const slots = path
        .get('children')
        .filter((child) => !child.isJSXText() || jsxText(child.node.value))
      if (slots.length !== 1 || !slots[0].isJSXExpressionContainer()) return
      const fn = slots[0].get('expression')
      if (!fn.isArrowFunctionExpression() || fn.node.async) return
      planned.set(path.node, [])
      const body = fn.node.body
      if (!t.isJSXElement(body) || !t.isJSXIdentifier(body.openingElement.name)) return
      const name = body.openingElement.name.name
      if (!/^[a-z][a-z0-9]*$/.test(name) || name === 'svg') return
      const attrs: t.ObjectProperty[] = []
      for (const attr of body.openingElement.attributes) {
        if (
          !t.isJSXAttribute(attr) ||
          !t.isJSXIdentifier(attr.name) ||
          /^(on|ref$|value$|selected$|checked$)/i.test(attr.name.name)
        )
          return
        if (attr.value && !t.isStringLiteral(attr.value)) return
        attrs.push(
          t.objectProperty(t.stringLiteral(attr.name.name), attr.value ?? t.booleanLiteral(true)),
        )
      }
      const content = body.children.filter((c) => !t.isJSXText(c) || jsxText(c.value))
      if (content.length !== 1 || !t.isJSXExpressionContainer(content[0])) return
      const slot = content[0]
      if (!t.isExpression(slot.expression)) return
      let unsafe = false
      t.traverseFast(slot.expression, (n) => {
        if (t.isFunction(n) || t.isJSXElement(n) || t.isJSXFragment(n) || t.isClass(n))
          unsafe = true
      })
      if (unsafe || fn.node.params.length > 2) return
      const reads: NodePath[] = []
      for (const param of fn.node.params) {
        if (!t.isIdentifier(param)) return
        const parameter = fn.scope.getBinding(param.name)
        if (!parameter || !parameter.constant) return
        for (const ref of parameter.referencePaths) {
          if (
            ref.key !== 'callee' ||
            !ref.parentPath?.isCallExpression() ||
            ref.parentPath.node.arguments.length
          )
            return
          reads.push(ref.parentPath)
        }
      }
      for (const call of reads)
        call.replaceWith(t.cloneNode((call.node as t.CallExpression).callee))
      fn.node.body = slot.expression
      // Projected text rows have no nested selector to order.
      owners.delete(path.node)
      planned.set(path.node, [
        t.stringLiteral(name),
        attrs.length ? t.objectExpression(attrs) : t.nullLiteral(),
        t.booleanLiteral(fn.node.params.length === 2),
      ])
    },
  })
  return { planned, owners }
}

// Clone an empty, inert control with its literal attributes. Only attach the
// two-way binding to the instance. Leave event/ref order and other controls alone.
function boundInput(node: t.JSXElement) {
  const { attributes } = node.openingElement
  if (node.children.length) return false
  const binding = attributes.at(-1)
  if (
    !t.isJSXAttribute(binding) ||
    !t.isJSXNamespacedName(binding.name) ||
    binding.name.namespace.name !== 'bind'
  )
    return false
  let type = 'text'
  const names = new Set<string>()
  for (const attr of attributes.slice(0, -1)) {
    if (!t.isJSXAttribute(attr) || !t.isJSXIdentifier(attr.name) || !t.isStringLiteral(attr.value))
      return false
    const key = attr.name.name
    if (names.has(key)) return false
    names.add(key)
    if (key === 'type') type = attr.value.value
    else if (
      !/^(class|className|placeholder|min|max|step|maxlength|aria-[a-z-]+|data-[a-z-]+)$/.test(key)
    )
      return false
  }
  return type === 'checkbox'
    ? jsxName(binding.name) === 'bind:checked'
    : /^(text|search|number|email|tel|url)$/.test(type) && jsxName(binding.name) === 'bind:value'
}

function plugin({
  filename = 'Component.tsx',
  server = false,
  debug = false,
  hydrate = false,
  runtime = server ? 'bingox/server' : hydrate ? 'bingox/hydrate' : 'bingox',
  store = '@bingox/store',
  automatic = false,
  reactiveProps = true,
  hot = false,
  hotRuntime,
  onWarning,
}: CompileOptions): PluginObj {
  return {
    name: 'bingo',
    visitor: {
      Program(program) {
        const helpers = new Map<Helper, t.Identifier>()
        const helper = (key: Helper) => {
          let id = helpers.get(key)
          if (!id) {
            id = program.scope.generateUidIdentifier('bg_' + key)
            helpers.set(key, id)
          }
          return t.cloneNode(id)
        }
        // Direct eval can call or reassign a component without leaving a binding reference.
        const dynamicScope = program.scope.hasGlobal('eval')
        let expanded = false
        const checkCommitted = committedInputs(program)
        program.traverse({
          JSXElement(path) {
            checkCommitted(path)
            if (path.node.openingElement.attributes.some((a) => t.isJSXSpreadAttribute(a))) {
              expandSpreads(path, isSvg(path), jsxText)
              expanded = true
            }
            actionButton(path)
          },
        })
        // Re-index references moved out of literals before binding analysis.
        if (expanded) program.scope.crawl()
        const forward = createForwarder(program)
        transformCommunication(program, server)
        const enabled = automaticMode(program, automatic)
        const trace = debug && !server
        const fallback = trace ? new WeakSet<t.Expression>() : undefined
        const keyedImport = lowerKeyedMaps(
          program,
          enabled,
          filename,
          onWarning,
          fallback && ((node) => fallback.add(node)),
        )
        if (!dynamicScope) inlineComponents(program)
        const debugStore = trace && store === '@bingox/store'
        const { tracked, sensitiveFields, sources, contexts } = transformState(
          program,
          helper,
          enabled,
          trace,
          debugStore,
          reactiveProps,
          server,
          filename,
          store === '@bingox/store' ? onWarning : undefined,
        )
        const { planned: lists, owners: listOwners } = planLists(program)
        keyedImport?.remove()
        const projected = dynamicScope
          ? undefined
          : projectProps(
              program,
              !server && !hydrate && !hot && !debug && runtime === 'bingox',
              reactiveProps,
            )
        const tagProps =
          dynamicScope || !reactiveProps
            ? undefined
            : transformDestructuredProps(program, projected?.specialized)
        const lazy = (expr: t.Expression) => t.arrowFunctionExpression([], expr)
        const built = new WeakSet<t.Expression>()
        const branches =
          !server && (runtime === 'bingox' || runtime === 'bingox/hydrate') && !dynamicScope
            ? branchReaders(program, built, helper)
            : undefined
        const hoisted: t.Statement[] = []
        let indirect: t.Identifier | undefined
        function listCandidate() {
          if (!indirect) {
            indirect = program.scope.generateUidIdentifier('bg_listCandidate')
            hoisted.push(
              indirectList({
                name: t.cloneNode(indirect),
                component: helper('component'),
                owner: helper('For'),
                select: helper('selectSource'),
              }),
            )
          }
          return t.cloneNode(indirect)
        }
        // A shell contains only ordinary HTML and literal attributes. Each dynamic
        // region owns all children of its host, so earlier bindings can never shift
        // a sibling's address. Keep expressions and static DOM construction separate.
        type Slot = { path: (number | 'last')[]; args: t.Expression[] }
        type Shell = { create: t.CallExpression; slots: Slot[]; count: number }
        const shells = new WeakMap<t.Expression, Shell>()
        const hoist = (shell: Shell, direct = false) => {
          const id = program.scope.generateUidIdentifier('view')
          const create = t.callExpression(helper('template'), [lazy(shell.create)])
          t.addComment(create, 'leading', '#__PURE__')
          hoisted.push(t.variableDeclaration('const', [t.variableDeclarator(id, create)]))
          const clone = t.callExpression(t.cloneNode(id), [])
          if (!shell.slots.length) return clone
          // A recursive host has no static siblings. Bind the root clone
          // directly to skip the slot traversal wrapper.
          if (direct && shell.count === 1 && shell.slots.length === 1)
            return t.callExpression(helper('element'), [clone, ...shell.slots[0].args])
          // Use a fresh name in the JSX scope. The arrow keeps lexical this and arguments.
          const root = program.scope.generateUidIdentifier('root')
          const bindings = shell.slots.map((slot) => {
            let node: t.Expression = t.cloneNode(root)
            for (const index of slot.path)
              node =
                index === 0 || index === 'last'
                  ? t.memberExpression(node, t.identifier(index === 0 ? 'firstChild' : 'lastChild'))
                  : t.memberExpression(
                      t.memberExpression(node, t.identifier('childNodes')),
                      t.numericLiteral(index),
                      true,
                    )
            return t.callExpression(helper('element'), [node, ...slot.args])
          })
          return t.callExpression(
            t.arrowFunctionExpression(
              [t.cloneNode(root)],
              t.sequenceExpression([...bindings, t.cloneNode(root)]),
            ),
            [clone],
          )
        }
        // Decide which trees can share a skeleton before JSX children are lowered.
        // Components, refs and events break the shell. Safe field bindings become slots.
        const candidates = new WeakSet<t.JSXElement>()
        // Server snapshots and claimed DOM both need the full structure of each subtree.
        if (!server && !hydrate)
          program.traverse({
            JSXElement: {
              exit(path) {
                const { node } = path
                const { name, attributes } = node.openingElement
                if (!t.isJSXIdentifier(name)) return
                if (name.name === 'input') {
                  if (!hot && !isSvg(path) && boundInput(node)) candidates.add(node)
                  return
                }
                if (
                  !/^[a-z][a-z0-9]*$/.test(name.name) ||
                  // Named controls can shadow firstChild, childNodes or cloneNode on a form.
                  /^(script|style|template|form|textarea|select|option|svg|math|iframe|object|video|audio|img|link)$/.test(
                    name.name,
                  ) ||
                  isSvg(path)
                )
                  return
                if (!attributes.every(staticAttribute)) return
                const kids = node.children.filter((child) =>
                  t.isJSXText(child)
                    ? !!jsxText(child.value)
                    : !t.isJSXExpressionContainer(child) ||
                      !t.isJSXEmptyExpression(child.expression),
                )
                if (
                  kids.every(
                    (child) =>
                      t.isJSXText(child) || (t.isJSXElement(child) && candidates.has(child)),
                  ) ||
                  (kids.length === 1 &&
                    t.isJSXExpressionContainer(kids[0]) &&
                    t.isExpression(kids[0].expression) &&
                    !t.isJSXElement(kids[0].expression) &&
                    !t.isJSXFragment(kids[0].expression))
                )
                  candidates.add(node)
              },
            },
          })

        function lower(path: NodePath<t.JSXElement | t.JSXFragment>) {
          const node = path.node
          const opening = t.isJSXElement(node) ? node.openingElement : null
          const name = opening?.name
          if (t.isJSXNamespacedName(name)) throw compilerError(path, 'BINGO_TAG')
          const native = t.isJSXIdentifier(name) && /^[a-z]/.test(name.name)
          let props: (t.ObjectMethod | t.ObjectProperty)[] = []
          let parts: t.Expression[] | undefined
          let identity: t.ObjectMethod | undefined
          function forwarded(svg: boolean) {
            if (props.length) parts!.push(t.objectExpression(props))
            return forward(native, svg, native ? name.name : '', parts!)
          }
          const attributes = path.isJSXElement() ? path.get('openingElement').get('attributes') : []
          let each = false
          let extendedField = false
          let smart: ReturnType<typeof smartControl>
          for (const attrPath of attributes) {
            const attr = attrPath.node
            if (t.isJSXSpreadAttribute(attr)) {
              parts ??= []
              if (props.length) parts.push(t.objectExpression(props))
              parts.push(t.arrayExpression([attr.argument]))
              props = []
              continue
            }
            const key = jsxName(attr.name)
            const expr = t.isJSXExpressionContainer(attr.value)
              ? attr.value.expression
              : (attr.value ?? t.booleanLiteral(true))
            if (!t.isExpression(expr)) throw compilerError(attrPath, 'BINGO_ATTRIBUTE')
            if (key.startsWith('bind:') && t.isMemberExpression(expr)) {
              checkBinding(attrPath, expr, tracked, contexts, native)
            }
            if (!native) {
              if (key.startsWith('bind:')) {
                const model = key.slice(5)
                const update = componentModel(attrPath, model, expr, opening!.attributes)
                props.push(getter(model, expr), update)
                continue
              }
              // Static literals and stable function parameters do not need a getter per instance.
              // Leave live bindings, mutable variables and late-initialized declarations lazy.
              const source = t.isIdentifier(expr) ? path.scope.getBinding(expr.name) : undefined
              const fixed =
                t.isStringLiteral(expr) ||
                t.isBooleanLiteral(expr) ||
                t.isNumericLiteral(expr) ||
                t.isNullLiteral(expr) ||
                (source?.kind === 'param' &&
                  source.constant &&
                  source.scope.path.isFunction() &&
                  !!path.find((p) => p.key === 'body' && p.parentPath === source.scope.path))
              if (key === 'each') each = true
              const selector =
                branches && key === 'each' && t.isJSXElement(node) && listOwners.has(node)
              const field =
                fixed && !selector && key !== '__proto__'
                  ? t.objectProperty(t.stringLiteral(key), expr)
                  : getter(key, selector ? t.callExpression(helper('selectSource'), [expr]) : expr)
              if (key === 'key' && t.isObjectMethod(field)) identity = field
              props.push(field)
              continue
            }
            if (
              /^on/i.test(key) &&
              (!/^on[A-Z]/.test(key) || !t.isJSXExpressionContainer(attr.value))
            ) {
              throw compilerError(attrPath, 'BINGO_EVENT')
            }
            if (key === 'ref' && !t.isJSXExpressionContainer(attr.value)) {
              throw compilerError(attrPath, 'BINGO_REF')
            }
            let value: t.Expression
            if (key.startsWith('bind:')) {
              let valid = ['bind:value', 'bind:checked', 'bind:committed', 'bind:values'].includes(
                key,
              )
              smart = smartControl(attrPath, opening!, key)
              if (smart) {
                valid = true
                extendedField = true
              }
              if (key === 'bind:value' && t.isJSXIdentifier(name, { name: 'select' }))
                extendedField = true
              if (key === 'bind:values' || key === 'bind:committed') {
                extendedField = true
                // The control must keep the same kind throughout its lifetime.
                const tag = t.isJSXIdentifier(name) ? name.name : ''
                const attrs = opening!.attributes.filter((a): a is t.JSXAttribute =>
                  t.isJSXAttribute(a),
                )
                const find = (key: string) => attrs.find((a) => jsxName(a.name) === key)
                const multiple = find('multiple')
                const compatible =
                  key === 'bind:values'
                    ? tag === 'select' &&
                      multiple &&
                      (!multiple.value ||
                        t.isStringLiteral(multiple.value) ||
                        (t.isJSXExpressionContainer(multiple.value) &&
                          t.isBooleanLiteral(multiple.value.expression, { value: true })))
                    : tag === 'textarea' || tag === 'input'
                if (
                  !compatible ||
                  find('value') ||
                  find('checked') ||
                  attrs.filter((a) => jsxName(a.name).startsWith('bind:')).length !== 1
                ) {
                  throw compilerError(attrPath, 'BINGO_FORM_BINDING')
                }
              }
              if (!valid || !t.isMemberExpression(expr)) {
                throw compilerError(attrPath, 'BINGO_BINDING')
              }
              const binding = t.isIdentifier(expr.object) && path.scope.getBinding(expr.object.name)
              if (
                binding &&
                tracked.get(binding.identifier) === 'signal' &&
                !expr.computed &&
                t.isIdentifier(expr.property, { name: 'value' })
              ) {
                props.push(t.objectProperty(t.stringLiteral(key), expr.object))
                continue
              }
              // Capture the receiver and key together for delayed writes and
              // IME sessions. Keep the getter/setter pair for hydration.
              let target: t.Expression | undefined
              if (
                (smart || (key === 'bind:committed' && !server)) &&
                !t.isSuper(expr.object) &&
                !t.isPrivateName(expr.property)
              ) {
                const property =
                  !expr.computed && t.isIdentifier(expr.property)
                    ? t.stringLiteral(expr.property.name)
                    : expr.property
                target = lazy(t.arrayExpression([t.cloneNode(expr.object), t.cloneNode(property)]))
                if (smart) {
                  props.push(t.objectProperty(t.stringLiteral(key), target))
                  continue
                }
              }
              const input = path.scope.generateUidIdentifier('input')
              value = t.arrayExpression([
                lazy(expr),
                t.arrowFunctionExpression(
                  [input],
                  t.assignmentExpression('=', t.cloneNode(expr), input),
                ),
                ...(target ? [target] : []),
              ])
            } else {
              value = !attr.value || t.isStringLiteral(attr.value) ? expr : lazy(expr)
            }
            props.push(t.objectProperty(t.stringLiteral(key), value))
          }
          const children: t.Expression[] = []
          for (const child of node.children) {
            if (t.isJSXText(child)) {
              const text = jsxText(child.value)
              if (text) children.push(t.stringLiteral(text))
            } else if (t.isJSXExpressionContainer(child)) {
              const expr = child.expression
              if (t.isJSXEmptyExpression(expr)) continue
              if ((!name || native) && fallback?.has(expr)) {
                const file = filename.split(/[\\/]/).pop()!
                const at = expr.loc?.start
                children.push(
                  t.callExpression(helper('traceList'), [
                    t.stringLiteral(
                      'List rebuild ' + file + (at ? ':' + at.line + ':' + (at.column + 1) : ''),
                    ),
                    lazy(expr),
                  ]),
                )
                continue
              }
              children.push(
                (!name || native) && !built.has(expr)
                  ? (branches?.reader(expr) ?? lazy(expr))
                  : expr,
              )
            } else {
              throw compilerError(path, 'BINGO_CHILD')
            }
          }
          let out: t.CallExpression
          let dynamicTag: t.Expression | undefined
          if (!name) out = t.callExpression(helper('fragment'), [t.arrayExpression(children)])
          else if (native && t.isJSXIdentifier(name)) {
            const svg = path.isJSXElement() && isSvg(path)
            const single =
              !svg &&
              name.name !== 'script' &&
              !name.name.includes('-') &&
              !parts &&
              (!props.length || projected?.direct.has(node)) &&
              children.length === 1 &&
              t.isArrowFunctionExpression(children[0])
                ? children[0]
                : undefined
            // A stable local can be passed by reference. Read .value inside the binding,
            // including on the first run, so getters and computed values remain tracked.
            const member = single?.body
            let source: t.Identifier | undefined
            if (
              t.isMemberExpression(member) &&
              !member.computed &&
              t.isIdentifier(member.property, { name: 'value' }) &&
              t.isIdentifier(member.object)
            ) {
              const binding = path.scope.getBinding(member.object.name)
              if (
                projected?.direct.has(node) ||
                (binding?.constant &&
                  binding.kind === 'const' &&
                  binding.path.isVariableDeclarator() &&
                  binding.path.node.end != null &&
                  node.start != null &&
                  binding.path.node.end < node.start)
              )
                source = member.object
            }
            let properties: t.Expression = parts
              ? forwarded(svg)
              : (source ?? (props.length ? t.objectExpression(props) : t.nullLiteral()))
            if (smart)
              properties = t.callExpression(helper('smartInput'), [
                t.objectExpression(props),
                t.stringLiteral(smart.name),
                smart.codec,
                t.booleanLiteral(server),
              ])
            const args: t.Expression[] = [
              t.stringLiteral(name.name),
              properties,
              source ? t.nullLiteral() : (single ?? t.arrayExpression(children)),
            ]
            if (svg) args.push(t.booleanLiteral(true))
            out = t.callExpression(
              helper(extendedField && !server && !hydrate ? 'formElement' : 'element'),
              args,
            )
          } else {
            if (children.length === 1) branches?.guard(children[0], path, tracked)
            if (children.length)
              props.push(
                getter(
                  'children',
                  children.length === 1
                    ? children[0]
                    : (branches?.siblings(children) ?? t.arrayExpression(children)),
                ),
              )
            // Evaluate only the selector in the surrounding binding. Component setup
            // stays untracked and the previous view is disposed when the selector changes.
            const root = tagRoot(name)
            const binding = path.scope.getBinding(root.name)
            dynamicTag = tagProps?.get(root)
            if (!dynamicTag && binding && tracked.has(binding.identifier))
              dynamicTag = t.memberExpression(t.identifier(root.name), t.identifier('value'))
            if (
              !dynamicTag &&
              binding &&
              t.isJSXMemberExpression(name) &&
              (contexts.propSources.has(binding.path.node) || reactiveOrigin(binding.path, sources))
            )
              dynamicTag = t.identifier(root.name)
            const plan = t.isJSXElement(node) ? lists.get(node) : undefined
            const indirectOwner =
              branches && t.isJSXElement(node) && (each || parts) && !listOwners.has(node)
            out = plan
              ? t.callExpression(helper('listBlock'), [t.objectExpression(props), ...plan])
              : t.callExpression(indirectOwner ? listCandidate() : helper('component'), [
                  componentName(name, dynamicTag),
                  parts
                    ? forwarded(false)
                    : ((t.isJSXElement(node) ? projected?.calls.get(node) : undefined) ??
                      t.objectExpression(props)),
                ])
          }
          if (t.isJSXElement(node) && candidates.has(node) && t.isJSXIdentifier(name)) {
            const slots: Slot[] = []
            let count = 1
            const base: t.Expression[] = []
            for (let i = 0; i < children.length; i++) {
              const child = children[i]
              const sub = shells.get(child)
              if (sub) {
                count += sub.count
                base.push(sub.create)
                for (const slot of sub.slots)
                  slots.push({
                    path: [i > 0 && i === children.length - 1 ? 'last' : i, ...slot.path],
                    args: slot.args,
                  })
              } else if (t.isStringLiteral(child)) {
                base.push(child)
                count++
              } else {
                // Only a sole expression reaches this branch. Never move it into the factory.
                const args = t.isNullLiteral(out.arguments[2])
                  ? [out.arguments[1] as t.Expression, t.nullLiteral()]
                  : [t.nullLiteral(), t.isArrowFunctionExpression(child) ? child : lazy(child)]
                slots.push({ path: [], args })
              }
            }
            const control = name.name === 'input'
            const fixedProps = control ? props.slice(0, -1) : props
            if (control)
              slots.push({
                path: [],
                args: [t.objectExpression([props.at(-1)!]), t.arrayExpression([])],
              })
            const shell: Shell = {
              create: t.callExpression(helper('element'), [
                t.stringLiteral(name.name),
                fixedProps.length ? t.objectExpression(fixedProps) : t.nullLiteral(),
                t.arrayExpression(base),
              ]),
              slots,
              count,
            }
            if (path.parentPath.isJSXElement() && candidates.has(path.parentPath.node))
              shells.set(out, shell)
            else if (!control && (count > 1 || props.length > 0))
              out = hoist(shell, projected?.direct.has(node))
          }
          let result: t.Expression = out
          if (dynamicTag) {
            const read = lazy(out)
            // A fragment moves the live region and its anchors into the target DOM.
            result =
              server || hydrate || rendersSelector(path)
                ? read
                : t.callExpression(helper('fragment'), [t.arrayExpression([read])])
          }
          if (identity) branches?.key(result, identity)
          built.add(result)
          t.inherits(result, node)
          path.replaceWith(
            path.parentPath.isJSXElement() || path.parentPath.isJSXFragment()
              ? t.jsxExpressionContainer(result)
              : result,
          )
        }
        program.traverse({ JSXElement: { exit: lower }, JSXFragment: { exit: lower } })
        projected?.finish()
        if (hot && !server && !dynamicScope) {
          for (const field of sensitiveFields) tracked.delete(field)
          hotEntry(
            program,
            runtime,
            tracked,
            { get: (key) => helpers.get(key), indirect },
            hotRuntime,
          )
        }
        if (hoisted.length) program.unshiftContainer('body', hoisted)
        branches?.finish()
        const imports = new Map<string, t.ImportSpecifier[]>()
        for (const [key, id] of helpers) {
          const source =
            key === 'For'
              ? 'bingox'
              : key === 'traceList'
                ? 'bingox/debug'
                : key === 'branch' ||
                    key === 'branchGuard' ||
                    key === 'childSlots' ||
                    key === 'selectSource'
                  ? 'bingox/components'
                  : key === 'smartInput' || key === 'formElement'
                    ? 'bingox/forms'
                    : key === 'deepSignal' || key === 'reactive'
                      ? debugStore
                        ? '@bingox/store/debug'
                        : store
                      : trace && (key === 'signal' || key === 'computed')
                        ? 'bingox/debug'
                        : runtime
          const specifiers = imports.get(source) ?? []
          specifiers.push(t.importSpecifier(id, t.identifier(key)))
          imports.set(source, specifiers)
        }
        for (const [source, specifiers] of imports) {
          program.unshiftContainer('body', t.importDeclaration(specifiers, t.stringLiteral(source)))
        }
      },
    },
  }
}

/** Transforms JSX and reactive bindings. Any remaining TS syntax is handled by Vite. */
export function compile(source: string, options: CompileOptions = {}) {
  const filename = options.filename ?? 'Component.tsx'
  try {
    const result = transformSync(source, {
      filename,
      sourceFileName: filename,
      sourceMaps: true,
      configFile: false,
      babelrc: false,
      parserOpts: { plugins: ['jsx', 'typescript'] },
      plugins: [plugin(options)],
    })
    if (result?.code == null) throw new Error('BingoX: failed to compile ' + filename)
    return { code: result.code, map: result.map ?? null }
  } catch (error) {
    throw withDiagnostic(error, filename)
  }
}
