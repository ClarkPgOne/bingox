# Components and APIs

Use [the npm starter](getting-started.md#create-an-app) for the JSX examples in this guide. It sets up TypeScript, Vite and the BingoX compiler. For an existing JavaScript or TypeScript project, [install the runtime](getting-started.md#install-the-runtime) and start with [explicit signals](#3-reactivity-in-plain-typescript).

The [order editor](interactive-state.md#edit-an-order) combines numeric inputs, draft recovery, cancelable actions and incremental totals in the [1.3 starter](getting-started.md#create-an-app). Add optional [form state](forms.md#track-form-state) and [draft controls](interactive-state.md#save-or-discard-a-draft) to manage unsaved changes.

## 1. State and expressions

In `.jsx` and `.tsx` files with the BingoX plugin enabled, the compiler transforms top-level variables in capitalized components and default-exported components. It respects lexical scope, so parameters and local declarations with the same name stay independent.

```tsx
import { derived, effect, onCleanup } from 'bingox'

export function Greeting() {
  let name = 'BingoX'
  const greeting = derived(() => name.trim() || 'friend')

  effect(() => {
    document.title = greeting
  })

  const id = setTimeout(() => {
    name = 'World'
  }, 3000)
  onCleanup(() => clearTimeout(id))

  return (
    <section>
      <input bind:value={name} />
      <p>Hello, {greeting}!</p>
      {name && <button onClick={() => (name = '')}>Clear</button>}
    </section>
  )
}
```

- A simple top-level declaration such as `let x = ...` becomes a signal. Assignments, compound assignments, increments and decrements in event handlers write to that signal. Block variables and ordinary module variables keep their JavaScript semantics. Since 1.1 the compiler recognizes simple component prop patterns as described below.
- `derived` is a compiler macro. Use a named import and a top-level `const`. Its value is computed on demand and recomputed after dependencies change. Keep the calculation pure.
- Replace objects and arrays with expressions such as `profile = {...profile, name}` and `list = [...list, item]`. Direct mutations such as `profile.name = name` and `list.push(item)` do not notify shallow subscribers. For in-place updates, see [reactive and mutable](deep.md).
- Put state-dependent branches in JSX expressions. A plain `if` during component setup runs only once.
- Use `onClick={handler}` and similar props for native events. BingoX inserts text through `Text` nodes by default. Your application must validate the sources of URL attributes.
- Use `bind:value` on text inputs and single-select dropdowns. If the initial value is numeric, BingoX converts input with `Number`, which turns an empty string into 0. Use `bind:checked` for checkboxes. See [form bindings](forms.md) for multiple selection arrays and text committed after IME composition.

For edits that can remain incomplete, use [`bind:number` or `bind:money`](interactive-state.md#input-bindings-and-query-parameters). Import `createForm` from `bingox/forms` to track changed fields, delayed input and validation errors. Attach it with `<form ref={form.ref}>` and give controls names matching the fields returned by the reader.

For a component that edits plain arrays in place, try [automatic mode](automatic.md). The directive also enables inferred calculations and keyed array maps. Check [compiler diagnostics](diagnostics.md) for error codes and hints.

## 2. Components, props and lists

```tsx
import { For } from 'bingox'

function Label(props: { title: string }) {
  return <span>{props.title}</span>
}

export function List() {
  let rows = [
    { id: 1, title: 'A' },
    { id: 2, title: 'B' },
  ]
  return (
    <section>
      <button onClick={() => (rows = [...rows].reverse())}>Reverse</button>
      <ul>
        <For each={rows} by={(row) => row.id}>
          {(row, index) => (
            <li>
              {index() + 1}. <Label title={row().title} />
            </li>
          )}
        </For>
      </ul>
    </section>
  )
}
```

Dynamic props use getters. Read `props.title` to get the current value. In 1.0.0, destructuring captures the initial value. Since 1.1 the [compiler](communication.md#live-props-and-defaults) tracks simple destructured props, aliases and literal defaults. To keep 1.0 snapshots during an upgrade, [set `reactiveProps: false`](migration.md#check-prop-reads). Access child content through `props.children`. The 1.8.0 compiler requires explicit props. The [1.9 compiler](communication.md#forwarding-jsx-attributes) can forward known attributes and component rest props.

The `by` function on `For` must return a stable key unique within the list. The row callback receives two readers, `row()` and `index()`, for the latest values. A new object with the same key replaces the row data and preserves the mounted DOM. Duplicate keys throw an error. An unkeyed `array.map()` rebuilds its output. The [1.9 compiler](automatic.md#reusing-rows) also recognizes direct component rows with a stable key.

### Keeping an editor mounted

In 1.9, an `&&` or ternary expression that selects JSX directly inside an HTML element or a fragment keeps the active branch while the choice stays the same. Removing one of three tabs leaves the two remaining editors and their drafts intact.

```tsx
<section>
  {tabs.length > 0 && <Toolbar count={tabs.length} />}
  {tabs.map(tab => <Editor key={tab.id} tab={tab} />)}
</section>
```

A component at the root of a conditional arm can opt into replacement with a changing key, for example `{open && <Editor key={record.id} tab={record} />}`. The component receives the sampled key. The other props remain live. A real branch change still runs cleanup. To preserve a draft while a panel is closed, move its state to the parent or keep the panel mounted and hide it. Use `length > 0` when an empty list should render nothing. The expression `length && ...` renders zero.

See [Component communication](communication.md) for custom two-way bindings, events, context, instance refs and named slots in BingoX 1.1 and later.

In 1.8.1, `For` reads each array entry once per update. If an index getter returns a different value on a second read, the key and the row still agree. In 1.8.0, pass a snapshot such as `items.slice()` when using such getters.

## 3. Reactivity in plain TypeScript

```ts
import { signal, computed, effect, nextTick } from 'bingox'

const count = signal(1)
const double = computed(() => count.value * 2)
const stop = effect(() => console.log(double.value))
count.value++
count.value++
await nextTick()
stop()
```

The effect first prints 2. The two synchronous writes are batched and it then prints 6. Signals compare values with `Object.is`. Reading a computed value immediately after a write returns the latest result.

- `effect(fn)` runs immediately and returns a stop function. It collects dependencies again on every run. Reads after an `await` in an asynchronous callback are outside automatic tracking.
- `untrack(fn)` temporarily suspends dependency collection. Writes still work.
- `onCleanup(fn)` releases resources when the owning effect reruns, a branch disappears or the component unmounts. Register it during synchronous setup.
- `createRoot(dispose => ...)` manages subscriptions outside components. Save `dispose` and call it when finished.
- `nextTick()` waits for queued updates to finish. The browser may paint later. Use `flushSync()` only when an external library needs to read the DOM synchronously.

### DOM timing and transitions

In the [1.9 release](release.md), import `onMounted`, `Transition` and `TransitionGroup` from `bingox/components`. An element `ref` still runs during setup. Use it to save the element, then read layout or start a library in `onMounted`. The callback runs once after insertion or hydration, before the usual `await nextTick()` resumes. A detached mount target stays detached. Server snapshots skip the callback, as do scopes disposed before the queue drains.

```tsx
import { onMounted, Transition, TransitionGroup } from 'bingox/components'

function Panel() {
  let panel!: HTMLDivElement
  let color = 'navy'
  onMounted(() => {
    const observer = new ResizeObserver(([entry]) => {
      panel.style.setProperty('--width', entry.contentRect.width + 'px')
    })
    observer.observe(panel)
    return () => observer.disconnect()
  })
  return (
    <div ref={el => { panel = el }} style={{ color }}
      onPointerMove={event => { panel.style.setProperty('--x', event.clientX + 'px') }}>
      <button onClick={() => { color = 'teal' }}>Recolor</button>
    </div>
  )
}

function Gallery() {
  let open = true
  let ids = [1, 2, 3]
  return (
    <section>
      <button onClick={() => { open = !open }}>Toggle</button>
      <Transition show={open} leave={el => el.animate([{ opacity: 1 }, { opacity: 0 }], 160)}>
        <Panel />
      </Transition>
      <button onClick={() => { ids = [...ids].reverse() }}>Reverse</button>
      <ul>
        <TransitionGroup each={ids} by={id => id} move>
          {id => <li><button onClick={() => { ids = ids.filter(n => n !== id()) }}>Remove {id()}</button></li>}
        </TransitionGroup>
      </ul>
    </section>
  )
}
```

Object styles update changed declarations and remove keys that disappear or become nullish. An unchanged declaration leaves an imperative edit in place. Keep a single writer for a property and its shorthand, such as `background` and `backgroundColor`. A CSS string still replaces the entire inline attribute. JSX pointer, composition, keyboard, animation and transition handlers infer native events and the specific HTML or SVG type of `currentTarget`. For example, `onCompositionEnd={event => save(event.currentTarget.value, event.data)}` on an input receives a `CompositionEvent`.

Mount callbacks run in registration order and read state without subscribing. Calling `flushSync()` in setup or a ref does not force them to run before insertion. `nextTick()` includes the DOM updates they schedule. If hot replacement recreates the component, the old cleanup runs before the new mount callback. Return a synchronous disposer or call `onCleanup` to release resources. Put the callback in the component that owns the element so each new branch gets its own setup and cleanup.

Both transition components require one element per child or keyed row. They add no wrapper. Client rendering, server rendering and hydration reject fragments, even if a fragment has just one element. A child component can return an element directly. Use a single container around multiple children. Keep the transition itself mounted and change `show` or `each`. Ordinary `For` still removes rows immediately. During leave the node stays in the DOM, inert, with its original scope. Restoring the same key cancels the leave and reuses that node. Its next enter hook sees the restored row data and index. Disposing the parent cancels animations and removes the subtree immediately.

- The built-in fade uses `duration` in milliseconds (default 180). Set `appear` to animate the initial insertion. Enable `move` on a group for position changes. Built-in animations respect reduced motion and finish immediately when Web Animations is unavailable.
- Custom `enter(element, signal)`, `leave(element, signal)` and `move(element, { x, y }, signal)` hooks can return an `Animation`, a promise, or nothing for immediate completion. Return a finite animation or settle the promise to finish leaving. Handle reduced motion and cancel custom asynchronous work on abort. BingoX cancels returned animations itself.
- Failed hooks release the pending transition and call `onError(error)` or log the error. Cancellation is silent.

### Watching a mounted element

Use the optional 1.9 helpers in `bingox/components` for work that depends on a particular element or value. A callback ref clears its `current` element when its owning branch goes away. Pass a different ref to each simultaneously mounted element.

```tsx
import { createElementRef, onDOMUpdate } from 'bingox/components'

function Search(props: { active: boolean }) {
  const input = createElementRef<HTMLInputElement>()
  onDOMUpdate(() => [input.current, props.active] as const, ([node, active], scope) => {
    if (!node || !active) return
    node.focus()
    scope.listen(node, 'keydown', event => {
      if (event.key === 'Escape') node.blur()
    })
  })
  return <input ref={input} />
}
```

The first callback runs after mounting or hydration. Only the reader subscribes to changes. A rerun or disposal aborts `scope.signal`, removes `scope.listen` handlers, disconnects `scope.resize(element, callback)` observers and cancels outstanding `scope.timeout(callback, ms)` work. You can also return a cleanup. Server rendering skips the reader and callback. Use `nextTick()` to wait for an entire queued batch and a frame callback to wait for a browser frame.

## 4. Shared state, routing and lazy loading

The generated app resolves `bingox`, `@bingox/store`, `@bingox/router` and `@bingox/vite-plugin` from [its local packages](getting-started.md#keep-the-starter-packages-together). The [store admin example](../examples/playground/src/admin/Admin.tsx) combines the three runtime packages. In the [repository playground](../README.md#run-the-playground), try the inventory filter at `#/admin/inventory?stock=low`.

```tsx
import { lazy, mount } from 'bingox'
import { createStore } from '@bingox/store'
import { createRouter } from '@bingox/router'

const profile = createStore({ name: 'BingoX', online: true })
const About = lazy(() => import('./About'), {
  fallback: () => <p>Loading...</p>,
  error: () => <p>Could not load the page.</p>,
})

function App() {
  const router = createRouter({
    '/': () => <h1>{profile.state.name}</h1>,
    '/users/:id': (props) => (
      <p>
        {props.params.id} / {props.query.get('lang')}
      </p>
    ),
    '/about': About,
    '*': () => <p>Page not found</p>,
  })
  return (
    <main>
      <a href="#/">Home</a>
      <a href="#/users/42?lang=en">User</a>
      <button onClick={() => router.navigate('/about')}>About</button>
      <button onClick={() => profile.patch({ name: 'New name' })}>Rename</button>
      <router.View />
    </main>
  )
}

const unmount = mount(App, '#app')
```

Import `cancellableLazy` from `bingox/lazy` when a module request should stop after its last mounted consumer leaves. Its loader receives an `AbortSignal` and shared consumers reuse the same request. The stable root `lazy` helper keeps its existing `(load, options)` signature.

```tsx
import { cancellableLazy } from 'bingox/lazy'

const Reports = cancellableLazy((signal) => import('./Reports'), {
  fallback: () => <p>Loading reports...</p>,
})
```

The initial object defines the store fields. `patch` notifies subscribers only for changed fields, and `reset` restores the initial values. Create the router inside a component or root scope so unmounting removes its listeners. Static routes take precedence over parameterized routes. Lazy modules should export a component as the default. Instances share the load request, and a result that arrives after unmounting cannot update the page.

In the [guarded editor](interactive-state.md#guard-navigation), each record has a `Remember` boundary and a child calls `useDraft(form)` from `bingox/memory`. The [router](router.md) waits for a choice when the form contains unsaved edits. The editor can stay open, save before leaving or discard the draft. Pass accepted values to `createForm` when restoring a draft so the guard can see that it differs from the saved record.

## 5. Hot updates

The standalone starter passes `{ hot: true }` to the Vite plugin in `vite.config.ts`. Click its counter and change the heading in `src/main.tsx`. Vite disposes the old root and mounts the new code with the saved counter value. Change the initial count to give that field a fresh start. The compiler omits this code from production builds, server transforms and the compiled-source viewer.

Use one entry ending in `mount(App, '#app')` with an imported `mount` and a literal selector. The root can be a local capitalized function with a block body or a relative import. Only the mount call can reference it. Keep the other top-level statements to imports, type declarations and functions. Exports in the entry, multiple roots and top-level side effects fall back to Vite's normal update behavior.

The plugin follows directly rendered components across `.tsx` and `.jsx` files. Use a named or default export with a capitalized function name or variable binding. Keep these modules to imports, types and function declarations or function-valued constants. Editing a child propagates through its importers to the mounting entry. For example, typing into the field below and then editing its label preserves the field's value and selection.

```tsx
// src/main.tsx
import { mount } from 'bingox'
import App from './App'
mount(App, '#app')
```

```tsx
// src/App.tsx
import { Editor } from './Editor'
export default function App() {
  return (
    <main>
      <Editor />
    </main>
  )
}
```

```tsx
// src/Editor.tsx
export function Editor() {
  let title = ''
  return (
    <label>
      Title <input bind:value={title} />
    </label>
  )
}
```

The compiler saves `let` fields initialized with string, number or boolean literals. Identity follows the selector, component chain, import path, export and field name. Renaming an import alias or adding an HTML wrapper keeps the same identity. Changing a default, its type or the source module resets the field. Objects, arrays and function results start fresh.

A single directly rendered component can omit its key. For multiple instances of the same local or imported component, give every instance a unique string or numeric literal key. Declare `key` in the component's props when using TypeScript. BingoX passes it through to the component.

```tsx
function Draft(props: { key: string }) {
  let text = ''
  return <input aria-label={props.key} bind:value={text} />
}

function Editors() {
  return (
    <section>
      <Draft key="title" />
      <Draft key="subtitle" />
    </section>
  )
}
```

Reordering the two fields during an edit preserves each draft. Removing one and restoring it in a later edit starts a fresh draft. A number such as `key={1}` and a string such as `key="1"` identify separate instances.

A component rendered directly on the right of `&&` or in a `?:` arm can keep its state across edits when each instance has a distinct literal key.

```tsx
function Addresses() {
  let shipping = true
  return (
    <section>
      <button onClick={() => (shipping = !shipping)}>Switch address</button>
      {shipping ? <Draft key="shipping" /> : <Draft key="billing" />}
    </section>
  )
}
```

A hot update keeps the visible draft. Switching addresses unmounts the previous draft and clears its saved fields. Returning to that address starts fresh. Use a parent field to keep a draft beyond the lifetime of its branch.

Hot updates also follow nested `&&` and `?:` branches under HTML elements and fragments. Give each possible arm a distinct literal key. When the condition turns false during normal use, BingoX discards the old fields immediately.

For a changing list, put the component inside a `For` callback. The development transform reuses the key returned by `by` for each row. A row can contain several distinct components. A repeated component in the same row still needs a unique literal key per occurrence.

```tsx
import { For } from 'bingox'

function RowEditor(props: { label: string }) {
  let draft = ''
  return <input aria-label={props.label} bind:value={draft} />
}

function Editors(props: { rows: { id: string; label: string }[] }) {
  return (
    <section>
      <For each={props.rows} by={(item) => item.id}>
        {(item) => <RowEditor label={item().label} />}
      </For>
    </section>
  )
}
```

For a dense array with a standard `map` method, return a component directly from an inline arrow function and use `key={item}` or an own data property such as `key={item.id}`. In a recursive component, each child key belongs to its parent. Two different parents can both have a child named `notes`. Moving a child to a new parent starts it with fresh state.

```tsx
type Folder = { id: string; children?: Folder[] }

function Branch(props: { folder: Folder; key?: string }): JSX.Element {
  let note = ''
  return (
    <section>
      <input aria-label={props.folder.id} bind:value={note} />
      {props.folder.children &&
        props.folder.children.map((child) => <Branch key={child.id} folder={child} />)}
    </section>
  )
}
```

Use stable strings or finite numbers. Duplicate keys, holes, accessor keys and custom `map` methods skip array draft restoration. Duplicate `For` keys remain an application error. Keep the renderer as a single expression or a single return. A component used by multiple independent lists, by both conditional and unconditional sites, in arbitrary callbacks or through ambiguous aliases skips the handoff. Namespace imports and package imports also skip it. BingoX never matches a draft by DOM position or array index.

A unique directly bound control can restore focus and text selection, including selection direction. The field, tag, input type, ID and name must be compatible. Ambiguous bindings and controls that have lost their identity skip focus restoration. Vite stores the snapshot in memory. Register external resources with `onCleanup` during setup. A full page refresh starts over.
