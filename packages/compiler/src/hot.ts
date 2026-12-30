import { template, type NodePath } from '@babel/core'
import * as t from '@babel/types'
import { keyedComponentRows } from './keyed.js'

// Only a standalone entry can accept its own replacement without leaving importers
// pointing at stale exports. Other modules continue to use Vite's normal propagation.
function declaration(node: t.Statement) {
  return (
    t.isImportDeclaration(node) ||
    t.isFunctionDeclaration(node) ||
    t.isTSTypeAliasDeclaration(node) ||
    t.isTSInterfaceDeclaration(node) ||
    (t.isVariableDeclaration(node, { kind: 'const' }) &&
      node.declarations.every(
        (d) =>
          t.isIdentifier(d.id) &&
          (t.isArrowFunctionExpression(d.init) || t.isFunctionExpression(d.init)),
      ))
  )
}

const boundary = template.statements(
  `
  const %%slots%% = []
  function %%restore%%(key, state) {
    const initial = state.value
    const saved = import.meta.hot?.data.bingo?.find(entry => entry.key === key)
    const compatible = saved && initial === saved.initial && typeof saved.value === typeof initial
    if (compatible) state.value = saved.value
    const slot = { key, initial, state, focus: compatible && saved.focus }
    %%slots%%.push(slot)
    // A conditional branch may be replaced many times between module edits.
    // Snapshot only fields that still have a live owner.
    %%cleanup%%(() => {
      const index = %%slots%%.indexOf(slot)
      if (index !== -1) %%slots%%.splice(index, 1)
    })
    return state
  }
  function %%control%%(key, node) {
    const slot = %%slots%%.find(entry => entry.key === key)
    if (slot) {
      slot.node = slot.node === undefined ? node : null
      %%cleanup%%(() => {
        if (slot.node === node) slot.node = undefined
      })
    }
    return node
  }
  const %%dispose%% = %%mount%%
  if (import.meta.hot) {
    delete import.meta.hot.data.bingo
    import.meta.hot.accept()
    for (const { node, focus } of %%slots%%) {
      if (!node || !focus || node.tagName !== focus.tag || node.type !== focus.type ||
          node.id !== focus.id || node.name !== focus.name || !node.isConnected) continue
      const doc = node.ownerDocument
      if (doc.activeElement !== doc.body && doc.activeElement !== node) continue
      node.focus({ preventScroll: true })
      if (focus.start != null && node.selectionStart != null && doc.activeElement === node)
        node.setSelectionRange(focus.start, focus.end, focus.direction)
    }
    import.meta.hot.dispose(data => {
      // Persist only primitive data. Never retain previous cells or DOM nodes.
      data.bingo = %%slots%%.map(({ key, initial, state, node }) => {
        const compatible = typeof state.value === typeof initial
        const saved = { key, initial, value: compatible ? state.value : initial }
        if (compatible && node && node.ownerDocument.activeElement === node)
          saved.focus = {
            tag: node.tagName, type: node.type, id: node.id, name: node.name,
            start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection
          }
        return saved
      })
      %%slots%%.length = 0
      %%dispose%%()
    })
  }
`,
  { syntacticPlaceholders: true, sourceType: 'module' },
)

// Local keyed children also work for compile({ hot: true }) without the Vite bridge.
// A descendant captures its owner at setup. Restore the parent even if setup throws.
const localKeys = template.statements(
  `
  let %%current%% = { restore: %%restore%%, control: %%control%% }
  function %%keyed%%(key, render, parent = %%current%%) {
    const prior = %%current%%
    %%current%% = key === null ? {restore: (_, state) => state, control: (_,node) => node} : {
      restore: (field, signal) => parent.restore(key + field, signal),
      control: (field, node) => parent.control(key + field, node)
    }
    try { return render() }
    finally { %%current%% = prior }
  }
`,
  { syntacticPlaceholders: true },
)

type Helpers = {
  indirect?: t.Identifier
  get(
    key: 'listBlock' | 'component' | 'element' | 'formElement' | 'fragment',
  ): t.Identifier | undefined
}

// Indirect list candidates still invoke ordinary components with the same
// argument layout. Recognize only the exact generated helper at those sites.
function componentCallee(node: t.Node, helpers: Helpers) {
  return (
    t.isIdentifier(node) &&
    (node.name === helpers.get('component')?.name || node.name === helpers.indirect?.name)
  )
}

// A literal key is available without evaluating a prop getter. Keep number and
// string identities distinct and leave the original props intact for the component.
function instanceKey(props: t.Node | undefined): string | null | undefined {
  if (t.isUnaryExpression(props, { operator: 'void' })) return null
  if (!t.isObjectExpression(props)) return
  let key: string | null = null
  for (const property of props.properties) {
    if (t.isSpreadElement(property) || property.computed) return
    if (!t.isStringLiteral(property.key, { value: 'key' })) continue
    if (key !== null || !t.isObjectProperty(property)) return
    const value = property.value
    if (!t.isStringLiteral(value) && !(t.isNumericLiteral(value) && Number.isFinite(value.value)))
      return
    key = JSON.stringify(value.value)
  }
  return key
}

// The development helpers are emitted only for eligible list sites. For already
// evaluates by() before constructing its rows. Capture that result without running
// the selector twice, or using the row's temporary position as its identity.
const forRows = template.statement(
  `
  function %%rows%%(props) {
    const { Number, JSON } = globalThis
    let keys
    return {
      get each() { return props.each },
      get by() {
        const select = props.by
        keys = []
        return item => {
          const id = select(item)
          keys.push(typeof id === 'string' || Number.isFinite(id) ? JSON.stringify(id) : null)
          return id
        }
      },
      get children() {
        const render = props.children
        return (item, index) => render(keys[index()] ?? null, item, index)
      }
    }
  }`,
  { syntacticPlaceholders: true },
)

// Reading a lazy key prop for HMR could invoke application getters. Inspect
// only own data descriptors on dense arrays. A single collision or unsafe
// descriptor disables the entire group before any draft can be restored.
const mapRows = template.statement(
  `
  function %%rows%%(items, path, render) {
    const { Object, Number, JSON, Array, Set, Reflect } = globalThis
    const map = items.map
    const identify = item => {
      try {
        let id = item
        for (const key of path) id = Object.getOwnPropertyDescriptor(id, key)?.value
        if (typeof id === 'string' || Number.isFinite(id)) return id
      } catch {}
    }
    let keys
    if (map === Array.prototype.map && Array.isArray(items)) {
      try {
        const unique = new Set()
        for (let i = 0; i < items.length; i++) {
          const id = identify(Object.getOwnPropertyDescriptor(items, i)?.value)
          if (id === undefined || unique.has(id)) break
          unique.add(id)
        }
        if (unique.size === items.length) keys = unique
      } catch {}
    }
    // A reactive array may expose a proxy for the stored object.
    const take = item => {
      const key = keys && identify(item)
      return keys?.delete(key) ? JSON.stringify(key) : null
    }
    const callback = render.length === 2
      ? item => render(take(item), item)
      : (item, index) => render(take(item), item, index)
    return Reflect.apply(map, items, [callback])
  }`,
  { syntacticPlaceholders: true },
)

type Row = {
  key: t.Identifier
  call: t.CallExpression
  render: t.ArrowFunctionExpression
  path?: string[]
  used?: boolean
}

type Site = {
  key: string | null
  branch: boolean
  row?: Row
}

function resultOf(view: t.Function) {
  if (!t.isBlockStatement(view.body)) return view.body
  const block = view.body.body
  const last = block.at(-1)
  if (
    t.isReturnStatement(last) &&
    block
      .slice(0, -1)
      .every(
        (s) =>
          t.isVariableDeclaration(s) ||
          t.isFunctionDeclaration(s) ||
          t.isExpressionStatement(s) ||
          t.isTSTypeAliasDeclaration(s) ||
          t.isTSInterfaceDeclaration(s),
      )
  )
    return last.argument
}

function returned(node: t.Node | undefined) {
  if (t.isObjectMethod(node) || t.isBlockStatement(node)) {
    const block = t.isObjectMethod(node) ? node.body.body : node.body
    if (block.length === 1 && t.isReturnStatement(block[0])) return block[0].argument
    return
  }
  return node
}

function isRowRenderer(fn: t.Node | null | undefined): fn is t.ArrowFunctionExpression {
  return (
    t.isArrowFunctionExpression(fn) &&
    !fn.async &&
    fn.params.length >= 1 &&
    fn.params.length <= 2 &&
    fn.params.every((p) => t.isIdentifier(p))
  )
}

// Rows must use the item or a direct property path on it. Do not try to
// reconstruct identity from a mutable index, a call, a closure or a getter.
function mapPath(props: t.Node | undefined, render: t.ArrowFunctionExpression) {
  if (!t.isObjectExpression(props)) return
  const fields = props.properties.filter(
    (p) => !t.isSpreadElement(p) && t.isStringLiteral(p.key, { value: 'key' }),
  )
  const field = fields[0]
  if (fields.length !== 1 || t.isSpreadElement(field)) return
  const param = render.params[0]
  if (!t.isIdentifier(param)) return
  let value = t.isObjectProperty(field) ? field.value : returned(field)
  const names: string[] = []
  while (t.isMemberExpression(value) && !value.computed && t.isIdentifier(value.property)) {
    names.unshift(value.property.name)
    value = value.object
  }
  if (t.isIdentifier(value, { name: param.name })) return names
}

function rowSite(node: t.CallExpression, path: NodePath, helpers: Helpers) {
  if (!t.isIdentifier(node.callee)) return
  const [first, second] = node.arguments
  let props: t.Node | undefined
  if (node.callee.name === helpers.get('listBlock')?.name && node.arguments.length === 1)
    props = first
  if (componentCallee(node.callee, helpers) && t.isIdentifier(first)) {
    const binding = path.scope.getBinding(first.name)?.path
    if (
      binding?.isImportSpecifier() &&
      t.isIdentifier(binding.node.imported, { name: 'For' }) &&
      binding.parentPath.isImportDeclaration() &&
      binding.parentPath.node.source.value === 'bingox'
    )
      props = second
  }
  if (!t.isObjectExpression(props) || props.properties.length !== 3) return
  const fields = props.properties.filter(
    (p) =>
      !t.isSpreadElement(p) &&
      t.isStringLiteral(p.key) &&
      ['by', 'each', 'children'].includes(p.key.value),
  )
  if (fields.length !== 3) return
  const slot = fields.find(
    (p) => !t.isSpreadElement(p) && t.isStringLiteral(p.key, { value: 'children' }),
  )
  const fn = returned(slot)
  if (isRowRenderer(fn)) return fn
}

// Walk only generated HTML children, result arms, and statically verified row
// callbacks. Event handlers, arbitrary functions and slots remain opaque.
function sites(root: t.Node, helpers: Helpers, path: NodePath) {
  const groups = new Map<string, Map<t.CallExpression, Site>>()
  const lists: Row[] = []
  function collect(node: t.Node | null | undefined, branch = false, row?: Row) {
    if (t.isArrowFunctionExpression(node) && !node.loc) return collect(node.body, branch, row)
    if (t.isConditionalExpression(node)) {
      collect(node.consequent, true, row)
      collect(node.alternate, true, row)
      return
    }
    if (t.isLogicalExpression(node, { operator: '&&' })) return collect(node.right, true, row)
    if (!t.isCallExpression(node)) return
    const [view, props, children] = node.arguments
    const add = (name: string, call: t.CallExpression, site: Site) => {
      let group = groups.get(name)
      if (!group) groups.set(name, (group = new Map()))
      group.set(call, site)
    }
    if (!row && !path.scope.getProgramParent().hasOwnBinding('globalThis')) {
      const render = rowSite(node, path, helpers)
      if (render) {
        const slot = { call: node, render, key: path.scope.generateUidIdentifier('bg_row') }
        lists.push(slot)
        collect(returned(render.body), false, slot)
        return
      }
      const callee = node.callee
      if (
        t.isMemberExpression(callee) &&
        !callee.computed &&
        t.isExpression(callee.object) &&
        t.isIdentifier(callee.property, { name: 'map' }) &&
        node.arguments.length === 1 &&
        isRowRenderer(view)
      ) {
        const call = returned(view.body)
        if (
          t.isCallExpression(call) &&
          componentCallee(call.callee, helpers) &&
          t.isIdentifier(call.arguments[0])
        ) {
          const keys = mapPath(call.arguments[1], view)
          if (!keys) return
          const slot = {
            call: node,
            render: view,
            key: path.scope.generateUidIdentifier('bg_row'),
            path: keys,
          }
          lists.push(slot)
          add(call.arguments[0].name, call, { key: null, branch: false, row: slot })
        }
        return
      }
    }
    if (!t.isIdentifier(node.callee)) return
    const name = node.callee.name
    if (componentCallee(node.callee, helpers) && t.isIdentifier(view)) {
      const key =
        row && keyedComponentRows.has(row.render) && row.render.body === node
          ? null
          : instanceKey(props)
      if (key === undefined || (branch && key === null)) return
      add(view.name, node, { key, branch, row })
      return
    }
    const list =
      name === helpers.get('element')?.name || name === helpers.get('formElement')?.name
        ? children
        : name === helpers.get('fragment')?.name
          ? view
          : undefined
    if (t.isArrayExpression(list)) for (const item of list.elements) collect(item, branch, row)
    else if (t.isArrowFunctionExpression(list)) collect(list, branch, row)
  }
  collect(root)
  return { groups, lists }
}

function compatible(group: Map<t.CallExpression, Site>) {
  const sites = [...group.values()]
  if (sites.some((s) => s.branch !== sites[0].branch || s.row !== sites[0].row)) return false
  const keys = new Set(sites.map((s) => s.key))
  return keys.size === group.size && !(keys.has(null) && group.size > 1)
}

type Binding = NonNullable<ReturnType<NodePath['scope']['getBinding']>>

function references(binding: Binding, helpers: Helpers) {
  const target = functionPath(binding.path)
  const refs = binding.referencePaths.filter(
    (ref) =>
      !ref.parentPath?.isJSXClosingElement() &&
      !(
        ref.parentPath?.isCallExpression() &&
        componentCallee(ref.parentPath.node.callee, helpers) &&
        ref.parentPath.node.arguments[0] === ref.node
      ),
  )
  const self = refs.filter((ref) => ref.findParent((p) => p.node === target.node))
  const external = refs.filter((ref) => !self.includes(ref))
  return { self, external, target }
}

function safeRecursion(binding: Binding, helpers: Helpers) {
  const { self, target } = references(binding, helpers)
  if (!self.length || !target.isFunction()) return false
  const root = resultOf(target.node)
  if (!root) return false
  const group = sites(root, helpers, target).groups.get(binding.identifier.name)
  return (
    group &&
    group.size === self.length &&
    compatible(group) &&
    [...group.values()].every((s) => s.row || s.key !== null)
  )
}

function functionPath(binding: NodePath) {
  return binding.isVariableDeclarator() ? binding.get('init') : binding
}

function findEntry(program: NodePath<t.Program>, runtime: string) {
  const { body } = program.node
  const last = body.at(-1)
  if (!t.isExpressionStatement(last) || !t.isCallExpression(last.expression)) return
  const call = last.expression
  if (
    !t.isIdentifier(call.callee) ||
    call.arguments.length !== 2 ||
    !body.slice(0, -1).every(declaration)
  )
    return
  const imported = program.scope.getBinding(call.callee.name)?.path
  if (
    !imported?.isImportSpecifier() ||
    !t.isIdentifier(imported.node.imported, { name: 'mount' }) ||
    !imported.parentPath.isImportDeclaration() ||
    imported.parentPath.node.source.value !== runtime
  )
    return
  const [id, host] = call.arguments
  if (!t.isIdentifier(id) || !t.isStringLiteral(host) || !/^[A-Z]/.test(id.name)) return
  const binding = program.scope.getBinding(id.name)
  if (
    !binding ||
    (!binding.constant && binding.kind !== 'module') ||
    binding.constantViolations.length ||
    binding.referencePaths.length !== 1 ||
    binding.referencePaths[0].node !== id
  )
    return
  return { binding, call, name: id.name, host: host.value }
}

// Preserve the export's public identity, even when the importer changes its local alias.
// Reject repeated imports of the same export, including aliases declared in separate statements.
function importKeys(program: t.Program) {
  const keys = new Map<t.Node, string>()
  const used = new Map<string, t.Node>()
  for (const statement of program.body) {
    if (!t.isImportDeclaration(statement) || statement.importKind === 'type') continue
    const source = statement.source.value
    if (!/^\.\.?\//.test(source) || /[?#]/.test(source)) continue
    for (const spec of statement.specifiers) {
      if (
        t.isImportNamespaceSpecifier(spec) ||
        (t.isImportSpecifier(spec) && spec.importKind === 'type')
      )
        continue
      const name = t.isImportDefaultSpecifier(spec)
        ? 'default'
        : t.isIdentifier(spec.imported)
          ? spec.imported.name
          : spec.imported.value
      const key = JSON.stringify([source, name])
      const first = used.get(key)
      if (first) keys.delete(first)
      else {
        used.set(key, spec)
        keys.set(spec, key)
      }
    }
  }
  return keys
}

const claim = template.statement(
  'const %%context%% = %%bridge%%.claim(%%view%%, import.meta.url)',
  { syntacticPlaceholders: true, sourceType: 'module' },
)

export function hotEntry(
  program: NodePath<t.Program>,
  runtime: string,
  signals: Map<t.Identifier, 'signal' | 'computed'>,
  helpers: Helpers,
  shared?: string,
) {
  const { body } = program.node
  const entry = findEntry(program, runtime)
  if (!entry && !shared) return
  const imports = shared ? importKeys(program.node) : new Map<t.Node, string>()
  const uid = (name: string) => program.scope.generateUidIdentifier(name)
  const restore = uid('bg_restore')
  const control = uid('bg_control')
  const cleanup = uid('bg_cleanup')
  const fields = new Map<t.Identifier, { key: string; bind: t.Expression }>()
  const seen = new Set<t.Node>()
  const bridge = uid('bg_hot')
  let linked = false
  const current = uid('bg_current')
  const keyed = uid('bg_keyed')
  let localInstances = false
  let listHelper: t.Identifier | undefined
  let mapHelper: t.Identifier | undefined

  function enter(
    context: t.Identifier | undefined,
    key: t.Expression,
    view: t.Identifier,
    expr: t.CallExpression,
  ) {
    linked = true
    const parent = context
      ? t.cloneNode(context)
      : t.objectExpression([
          t.objectProperty(t.identifier('restore'), t.cloneNode(restore)),
          t.objectProperty(t.identifier('control'), t.cloneNode(control)),
        ])
    return t.callExpression(t.memberExpression(t.cloneNode(bridge), t.identifier('enter')), [
      parent,
      key,
      t.cloneNode(view),
      t.arrowFunctionExpression([], expr),
    ])
  }

  function instrument(path: ReturnType<typeof functionPath>, names: string[], scoped = false) {
    if (!(
      path.isFunctionDeclaration() ||
      path.isArrowFunctionExpression() ||
      path.isFunctionExpression()
    ))
      return
    const view = path.node
    if (view.async || view.generator || seen.has(view)) return
    if (
      t.isFunctionExpression(view) &&
      view.id &&
      path.scope.getOwnBinding(view.id.name)?.referenced
    )
      return
    const context = entry && !scoped ? undefined : uid('bg_context')
    const local = names.at(-1)!
    // Refer to the exact exported/local function, never a parameter shadowing that name.
    if (
      !entry &&
      path.scope.getOwnBinding(local) &&
      !(t.isFunctionExpression(view) && view.id?.name === local)
    )
      return
    seen.add(view)
    const handler = (key: 'restore' | 'control') =>
      context
        ? t.memberExpression(t.cloneNode(context), t.identifier(key))
        : t.cloneNode(key === 'restore' ? restore : control)
    const block = t.isBlockStatement(view.body) ? view.body.body : []
    const last = block.at(-1)
    for (const statement of block) {
      if (!t.isVariableDeclaration(statement, { kind: 'let' })) continue
      for (const local of statement.declarations) {
        if (
          !t.isIdentifier(local.id) ||
          signals.get(local.id) !== 'signal' ||
          !t.isCallExpression(local.init)
        )
          continue
        const literal = local.init.arguments[0]
        if (
          !t.isNumericLiteral(literal) &&
          !t.isBooleanLiteral(literal) &&
          !t.isStringLiteral(literal)
        )
          continue
        const key = JSON.stringify([...names, local.id.name])
        fields.set(local.id, { key, bind: handler('control') })
        local.init = t.callExpression(handler('restore'), [t.stringLiteral(key), local.init])
      }
    }

    const output = resultOf(view)
    const { groups, lists } = output
      ? sites(output, helpers, path)
      : { groups: new Map<string, Map<t.CallExpression, Site>>(), lists: [] as Row[] }
    for (const [name, group] of groups) {
      if (!/^[A-Z]/.test(name) || !compatible(group)) continue
      const child = path.scope.getBinding(name)
      if (!child || child.constantViolations.length || (!child.constant && child.kind !== 'module'))
        continue
      const { self, external, target } = references(child, helpers)
      const recursive = !!self.length
      if (recursive && !safeRecursion(child, helpers)) continue
      const refs = target.node === view ? self : external
      // Never instrument a shadowed parameter or a component escaping through
      // an event listener, a second list or an arbitrary function call.
      if (refs.length !== group.size || !refs.every((ref) => ref.parentPath?.isJSXOpeningElement()))
        continue
      const imported = imports.get(child.path.node)
      if (!imported) {
        if (!target.isFunction()) continue
        const first = [...group.values()][0]
        instrument(
          target,
          entry ? [...names, name] : [name],
          scoped || recursive || !!first.row || first.key !== null,
        )
        if (!seen.has(target.node)) continue
      }
      for (const [expr, site] of group) {
        if (entry && !imported && site.key === null && !site.row && !recursive) continue
        const identity = [...names, imported ?? name]
        if (site.key !== null) identity.push(site.key)
        let key: t.Expression = t.stringLiteral(JSON.stringify(identity))
        if (site.row) {
          const id = site.row.key
          key = t.conditionalExpression(
            t.binaryExpression('===', t.cloneNode(id), t.nullLiteral()),
            t.nullLiteral(),
            t.binaryExpression('+', key, t.cloneNode(id)),
          )
          site.row.used = true
        }
        const original = t.cloneNode(expr)
        if (imported || !entry)
          Object.assign(expr, enter(context, key, t.identifier(name), original))
        else {
          localInstances = true
          Object.assign(
            expr,
            t.callExpression(t.cloneNode(keyed), [
              key,
              t.arrowFunctionExpression([], original),
              ...(context ? [t.cloneNode(context)] : []),
            ]),
          )
        }
      }
    }

    for (const row of lists) {
      if (!row.used) continue
      const { call, render, key } = row
      render.params.unshift(key)
      if (row.path && t.isMemberExpression(call.callee) && t.isExpression(call.callee.object)) {
        mapHelper ??= uid('bg_mapRows')
        Object.assign(
          call,
          t.callExpression(t.cloneNode(mapHelper), [
            call.callee.object,
            t.arrayExpression(row.path.map((name) => t.stringLiteral(name))),
            render,
          ]),
        )
      } else {
        listHelper ??= uid('bg_forRows')
        const index = call.arguments.length - 1
        call.arguments[index] = t.callExpression(t.cloneNode(listHelper), [
          call.arguments[index] as t.ObjectExpression,
        ])
      }
    }

    function controlNode(expr: t.Node | null | undefined): t.Expression | undefined {
      if (t.isArrowFunctionExpression(expr) && !expr.loc) {
        const child = controlNode(expr.body)
        if (child) expr.body = child
        return
      }
      if (t.isConditionalExpression(expr)) {
        expr.consequent = controlNode(expr.consequent) ?? expr.consequent
        expr.alternate = controlNode(expr.alternate) ?? expr.alternate
        return
      }
      if (t.isLogicalExpression(expr, { operator: '&&' })) {
        expr.right = controlNode(expr.right) ?? expr.right
        return
      }
      if (!t.isCallExpression(expr) || !t.isIdentifier(expr.callee)) return
      const helper = expr.callee.name
      const [first, props, children] = expr.arguments
      const element =
        helper === helpers.get('element')?.name || helper === helpers.get('formElement')?.name
      const list = element ? children : helper === helpers.get('fragment')?.name ? first : undefined
      if (t.isArrowFunctionExpression(list)) controlNode(list)
      if (!t.isArrayExpression(list)) return
      for (const [i, child] of list.elements.entries()) {
        const bound = controlNode(child)
        if (bound) list.elements[i] = bound
      }

      // Bind control identity to the same primitive slot as its value. Never guess
      // from a DOM index or transfer focus between two inputs using the same state.
      if (
        !element ||
        !t.isStringLiteral(first) ||
        !/^(input|textarea|select)$/.test(first.value) ||
        !t.isObjectExpression(props)
      )
        return
      const bindings = props.properties.filter(
        (p) =>
          t.isObjectProperty(p) &&
          t.isStringLiteral(p.key) &&
          /^bind:(value|committed|checked)$/.test(p.key.value),
      )
      const field = bindings[0]
      if (bindings.length !== 1 || !t.isObjectProperty(field) || !t.isIdentifier(field.value))
        return
      const source = path.scope.getBinding(field.value.name)
      // A nested component can bind a field closed over from a parent scope.
      const owner = source && fields.get(source.identifier)
      if (owner)
        return t.callExpression(t.cloneNode(owner.bind), [t.stringLiteral(owner.key), expr])
    }
    if (output) {
      const replacement = controlNode(output)
      if (replacement && !t.isBlockStatement(view.body)) view.body = replacement
      else if (replacement && t.isReturnStatement(last)) last.argument = replacement
    }
    if (context) {
      if (!entry) linked = true
      if (!t.isBlockStatement(view.body))
        view.body = t.blockStatement([t.returnStatement(view.body)])
      view.body.body.unshift(
        entry
          ? t.variableDeclaration('const', [t.variableDeclarator(context, t.cloneNode(current))])
          : claim({ context, bridge: t.cloneNode(bridge), view: t.identifier(local) }),
      )
    }
  }

  if (entry) {
    const { binding, call, name, host } = entry
    const imported = imports.get(binding.path.node)
    if (imported) {
      const view = t.identifier(name)
      call.arguments[0] = t.arrowFunctionExpression(
        [],
        enter(
          undefined,
          t.stringLiteral(JSON.stringify([host, imported])),
          view,
          t.callExpression(view, []),
        ),
      )
    } else {
      const root = functionPath(binding.path)
      if (
        !root.isFunction() ||
        root.node.async ||
        root.node.generator ||
        !t.isBlockStatement(root.node.body)
      )
        return
      instrument(root, [name, host])
    }
    body.splice(
      body.length - 1,
      1,
      ...(localInstances ? localKeys({ current, keyed, restore, control }) : []),
      ...boundary({
        restore,
        control,
        cleanup,
        slots: uid('bg_slots'),
        dispose: uid('bg_dispose'),
        mount: call,
      }),
    )
    program.unshiftContainer(
      'body',
      t.importDeclaration(
        [t.importSpecifier(cleanup, t.identifier('onCleanup'))],
        t.stringLiteral(runtime),
      ),
    )
  } else {
    // Imported modules propagate updates to the entry. They never accept themselves.
    if (
      !body.every(
        (s) =>
          declaration(s) ||
          (t.isExportNamedDeclaration(s) && (!s.declaration || declaration(s.declaration))) ||
          (t.isExportDefaultDeclaration(s) &&
            (t.isIdentifier(s.declaration) || t.isFunctionDeclaration(s.declaration))),
      )
    )
      return
    for (const [name, binding] of Object.entries(program.scope.bindings)) {
      if (!/^[A-Z]/.test(name) || !binding.constant) continue
      const { self, external } = references(binding, helpers)
      if (
        !external.length ||
        (self.length > 0 && !safeRecursion(binding, helpers)) ||
        !external.every(
          (ref) =>
            ref.isExportDeclaration() ||
            ref.parentPath?.isExportSpecifier() ||
            ref.parentPath?.isExportDefaultDeclaration(),
        )
      )
        continue
      instrument(functionPath(binding.path), [name])
    }
  }
  if (listHelper) program.unshiftContainer('body', forRows({ rows: listHelper }))
  if (mapHelper) program.unshiftContainer('body', mapRows({ rows: mapHelper }))
  if (linked && shared)
    program.unshiftContainer(
      'body',
      t.importDeclaration([t.importNamespaceSpecifier(bridge)], t.stringLiteral(shared)),
    )
}
