# Component communication

BingoX has included these APIs since 1.1.0. Use a matching compiler and runtime. If you started with 1.0.0, [upgrade all four vendor packages](migration.md). Follow [Run the playground](../README.md#run-the-playground), select **Props**, and switch between the source and compiled views. For a standalone project, use the [matching starter](release.md#create-an-app).

## Choose a communication pattern

| Goal | Use |
| --- | --- |
| Show a parent's data | Read a prop in JSX. Destructure it for a shorter local name. |
| Notify a parent | Call a callback prop or use `emit('save', value)`. |
| Edit state owned by the parent | Pair `bind:value` with `emit('update:value', next)`. |
| Keep siblings in sync | Own the state in their common parent and pass it down. |
| Share a setting through several levels | Call `Theme.provide(theme)` in the parent and `const theme = Theme.use()` in a descendant. |
| Request a child action | Keep a ref to the methods published by `expose`. |
| Customize part of a child view | Pass a named render function and render it with `Slot`. |

## Try all the pieces together

Replace `src/main.tsx` in the local starter. Click **Add** twice. The selected count becomes 3 and the total reaches $54. **Reset** calls a child method and returns the total to $18. Click **Apply discount** to change the price to $12 per seat from inside the summary.

```tsx
import { mount } from 'bingox'
import {
  createContext, createRef, emit, expose, Slot,
  type EventProps, type ModelProps, type Slots, type WithRef,
} from 'bingox/components'

const Price = createContext(12)
type Handle = { reset(): void }
type Events = { change: [count: number] }
type PickerProps = ModelProps<'value', number> & WithRef<Handle> &
  EventProps<Events> & { label?: string, slots?: Slots<'summary', number> }

function Picker({ value, label = 'Seats', slots }: PickerProps) {
  function select(n: number) {
    emit('update:value', n)
    emit<Events>('change', n)
  }
  expose<Handle>({ reset: () => select(1) })
  return (
    <section>
      <p>{label}: {value}</p>
      <button onClick={() => select(value + 1)}>Add</button>
      <Slot name="summary" slots={slots} data={value}>No price available</Slot>
    </section>
  )
}

function Total({ seats }: { seats: number }) {
  const unit = Price.use()
  const setPrice = Price.useSetter()
  return (
    <div>
      <output>${seats * unit}</output>
      <button onClick={() => setPrice(unit === 18 ? 12 : 18)}>
        {unit === 18 ? 'Apply discount' : 'Remove discount'}
      </button>
    </div>
  )
}

function App() {
  let count = 1
  let message = 'Choose seats'
  const picker = createRef<Handle>()
  let price = 18
  Price.provide(price, next => { price = next })

  return (
    <main>
      <Picker
        ref={picker}
        bind:value={count}
        onChange={n => (message = 'Selected ' + n)}
        slots={{ summary: n => <Total seats={n} /> }}
      />
      <button onClick={() => picker.current?.reset()}>Reset</button>
      <p>{message}</p>
    </main>
  )
}

mount(App, '#app')
```

The [playground example](../examples/playground/src/demos/Props.tsx) also shows quantity limits, labels and a live status message.

## Live props and defaults

Read `props.title` in JSX for a live value. The compiler also tracks simple object destructuring in a component parameter or a top-level `const` declaration from the props parameter.

```tsx
function Badge({ title: text = 'Guest' }: { title?: string }) {
  return <span>{text}</span>
}
```

The default applies only to `undefined`. A later update can switch between the default and a supplied value. Mark defaulted properties optional in TypeScript. In [automatic mode](automatic.md), arithmetic using these locals can also become a live calculation.

**Migration from 1.0.0.** [Compatibility mode](migration.md#check-prop-reads) keeps destructured bindings as snapshots when needed. To deliberately keep an initial value, write `const initial = props.title` during setup. In the 1.9 development build, [rest parameters](#forwarding-jsx-attributes) also keep named fields live. Keep `props.title` for patterns with nesting, computed keys or effectful default expressions. These patterns keep ordinary JavaScript destructuring behavior. Use `derived(() => ...)` for arbitrary calculations. Do not write to props. Bind a local variable, a writable signal or a writable field instead.

A constant alias of the whole props object, such as `const copy = props`, keeps the same read-only fields. A provider can follow `copy.title` just as it follows `props.title`. Both `bind:value={copy.title}` and `bind:value={props.title}` are compile errors. A writable signal passed as a prop can still be edited through its own `.value`.

## Forwarding JSX attributes

The [1.9 development compiler](release.md#local-archives) supports flat object literals, local `const` objects with known keys and the remaining props of a component. Rebuild both the server and the client with the same compiler. The published 1.8.0 compiler still requires explicit attributes.

```tsx
import type { Child } from 'bingox'

type ButtonProps = {
  variant?: 'plain' | 'accent'
  loading?: boolean
  disabled?: boolean
  title?: string
  'aria-label'?: string
  onClick?: (event: MouseEvent) => void
  children?: Child
}

function Button({
  variant = 'plain', loading, disabled, children, ...attrs
}: ButtonProps) {
  return (
    <button {...attrs} class={variant} disabled={!!loading || !!disabled}
      aria-busy={!!loading}>
      {children}
    </button>
  )
}

function Save() {
  let busy = false
  let label = 'Save'
  const defaults = { variant: 'accent' } as const
  return (
    <Button {...defaults} {...{ title: label, 'aria-label': label }}
      loading={busy} onClick={() => { busy = true; label = 'Saving' }}>
      {label}
    </Button>
  )
}
```

**Precedence.** Write defaults first and component-owned values last. The compiler processes keys from left to right. The final occurrence supplies the live value, including `undefined`. An earlier value does not reappear when a later one clears. The compiler skips overridden readers. Avoid side effects in JSX values. Class names, style objects and handlers replace earlier ones. Combine them explicitly if both should run or contribute. Native `className` and `class`, `htmlFor` and `for`, and handlers for the same DOM event share one owner. Component keys stay case-sensitive.

**Reactivity.** A literal inside JSX reads its expressions like explicit attributes. A local `const` object reads its declared properties, including getters. A plain object created during setup still captures initial values. For changing fields, use inline expressions, automatic state or `reactive({ ... })` from `@bingox/store`. Removing a declared reactive field clears the attribute or handler. Adding it back reuses the existing node. New keys added outside the declared set are ignored. An event calls the current handler once, and disposal removes its listener.

**Rest.** A component parameter or a top-level `const { title, ...attrs } = props` can forward the remaining own enumerable string keys. The compiler captures the keys during setup and reads through to the original props. Named fields keep [live defaults](#live-props-and-defaults). Extract `children` before forwarding and render it explicitly. With `reactiveProps: false`, destructuring keeps JavaScript snapshot behavior.

**Ownership.** Keep `key`, `ref`, `children` and `bind:*` explicit. A fixed spread beside a binding must leave its target, update handler and control configuration to the binding. Use explicit fields beside a binding or a button action when the other keys are unknown. Unknown bags, calls, computed keys, nested spreads and malformed names receive [diagnostics](diagnostics.md). Only a recognized rest bag can supply keys at setup, where the generated helper checks ownership. Use camelCase event names and function handlers. Server escaping and existing SVG rendering restrictions still apply.

## Switching components

A JSX tag can follow a component from an imported context. Declare the token once and keep a component-level reference to its value.

```tsx
import { ActiveView } from './views'

function Outlet() {
  const View = ActiveView.use()
  return <View />
}
```

When the provider changes the component, the previous view is disposed. Member tags such as `<page.Panel />` also follow a context record, an object created with `reactive()`, or an object literal in automatic mode. For a signal holding a component, write `<view.value />`. Plain module namespaces remain static. A dynamic member tag used with a DOM API such as `appendChild` produces a `DocumentFragment`. Insert it once and query the container if you need the current element after a switch. If a custom factory hides how a handle is created, use a known reactive source or an explicit conditional in JSX.

When a local such as `const panel = <props.View />` is used only for rendering, `{open.value && panel}` creates a fresh region each time it opens. If you also need an imperative DOM insertion, use a separate JSX expression for that insertion. A fragment empties when its children move into the DOM.

## Models and events

In 1.9 development builds, use [component models](forms.md#component-models) to bridge a read-only prop and its update callback to a writable native binding. This also supports a local default when the parent omits the value.

The child declares `ModelProps<'value', number>`, which provides a read-only `value` and an `onUpdateValue(next)` callback. In a parent with a writable `count`, these calls have the same meaning.

```tsx
<Picker bind:value={count} />
<Picker value={count} onUpdateValue={next => (count = next)} />
```

Use lower camel case names. Multiple models can coexist, for example `<Dialog bind:value={text} bind:visible={open} />`. Declare `ModelProps<'value', string> & ModelProps<'visible', boolean>` on that component. Each model supplies its own prop and callback. Passing either again is a compiler error. Native [form bindings](forms.md) keep their own input and composition rules. To forward a native input, use `value={props.value}` and `onInput={e => emit('update:value', e.currentTarget.value)}`.

Use named imports of `emit` and `expose` from `bingox/components` in JSX or TSX. For nonliteral defaults or complex parameter patterns, take a plain `props` parameter and destructure inside the function body. The compiler leaves those initializers in their original scope.

A named import of `emit` captures the enclosing component's props. `emit('save', id, text)` looks up the latest `onSave` and calls it synchronously. A missing listener does nothing. Events reach the immediate parent and do not bubble through the DOM. Use `type Events = { save: [id: number, text: string] }`, `EventProps<Events>` and `emit<Events>('save', id, text)` to check both ends. This also works after an asynchronous wait in a handler. Use a regular callback prop in plain JavaScript or a helper outside the component.

## Context and isolation

Create one token and share it between files through a named or default import. The nearest provider wins. In a compiled component, a single `const` captures the binding during setup. Read it directly in JSX or a later event handler. No `.value` or automatic-mode directive is needed.

```tsx
import { createContext } from 'bingox/components'

const Theme = createContext('light')

function Badge() {
  const theme = Theme.use()
  return <span>{theme}</span>
}

function Preferences() {
  let theme = 'dark'
  Theme.provide(theme)
  return (
    <section>
      <Badge />
      <button onClick={() => (theme = theme === 'dark' ? 'light' : 'dark')}>
        Switch theme
      </button>
    </section>
  )
}
```

A descendant outside `Preferences` reads `'light'`. A provider can explicitly supply `undefined` if its type allows it. Without a default, `createContext<User>()` returns a token whose read type includes `undefined`.

Use [context tracing](communication-debug.md) during development to match providers, readers and requested changes. A [client error boundary](errors.md) can isolate a failing descendant without discarding the parent state.

### Grant updates explicitly

A child can request a change only if its nearest provider supplies an update callback. The callback runs synchronously and can validate, transform or ignore the request. Capture the setter once during setup, then call it in the event handler.

```tsx
const Limit = createContext(10)

function Controls() {
  const limit = Limit.use()
  const setLimit = Limit.useSetter()
  return <button onClick={() => setLimit(limit + 1)}>{limit}</button>
}

function Parent() {
  let limit = 5
  Limit.provide(limit, next => { limit = Math.min(next, 10) })
  return <Controls />
}
```

A shallow copy such as `setProfile({ ...profile, name: 'Sam' })` can share nested fields with the current value. When accepting the proposal, this writer restores the provider's own writable references. References borrowed from a different provider stay read-only. When a writable type requires a mutable array, pass a copy such as `tags: [...profile.tags]`.

A nested read-only provider blocks an outer writer. Calling `useSetter()` without a writer throws. Do not call `use()` or `useSetter()` for the first time inside an event or after an asynchronous wait. Use the values captured in setup.

### Records and arrays

```tsx
const Profile = createContext({ name: '', address: { city: '' } })

function Address() {
  const profile = Profile.use()
  return <span>{profile.address.city}</span>
}

function Account() {
  const user = { name: 'Tom', address: { city: 'Oslo' } }
  Profile.provide(user)
  return (
    <section>
      <Address />
      <button onClick={() => (user.address.city = 'Bergen')}>Move</button>
    </section>
  )
}
```

The compiler tracks local object and array literals passed directly to a token. A `let` can also receive a replacement. Use [reactive](deep.md) for data from a factory or an API. Keep edits on the provider's reactive reference. For computed input, use `const price = derived(() => calculate(...))` and pass `price` directly.

`use()` gives consumers a deeply read-only view of plain objects and arrays. TypeScript rejects writes. Runtime checks also reject mutation without freezing the provider's data. Functions, class instances and native objects such as `Map` keep their identity and behavior. Expose plain data if children should have no access to their mutating methods.

### Plain modules and compatibility

In plain TypeScript or JavaScript, the methods read or provide the current value at the time of the call. Live local variables require the BingoX JSX compiler. The existing `provide(token, value)` and `inject(token)` functions still support explicitly shared signals, string keys and symbol keys. Low-level providers grant no setter. `inject(key, fallback)` supplies a fallback for a string or symbol.

Create mutable data per root when rendering on the server. Hydration, keyed rows and nested asynchronous server views retain their provider. Server loaders run outside setup. Pass data needed by a loader through props.

## Component refs

Use a named import of `expose` once at the top level of the child component. Only the supplied object is public. The parent can pass `createRef<Handle>()` or a callback accepting `Handle | null`. Read `ref.current` after mount, or after `await nextTick()` following a conditional update. Disposal clears the active ref. Replacing a ref target releases the old one. Server rendering skips `expose` and event dispatch. Native DOM ref callbacks keep their existing behavior.

If a keyed replacement fails during setup, the previous editor stays mounted and its handle is restored. Callback refs can receive a tentative handle before the previous one is restored. A successful replacement keeps the new assignment even if both instances expose the same object.

## Named and scoped slots

Read `props.children` for ordinary nested content. For named content, declare `slots?: Slots<'header' | 'footer'>` and pass `slots={{ header: () => <h2>Tickets</h2> }}`. Render the header with `<Slot name="header" slots={props.slots}>Untitled</Slot>`. Each slot is a render function. The fallback runs only for a missing function. Returning `null` explicitly leaves the area empty.

Use the second type argument of `Slots` for the data supplied by the outlet. In the picker above, the child provides a number and the parent decides how to display it.
