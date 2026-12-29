# Automatic mode

Put `'use bingox'` at the beginning of a component body or before the imports in a JSX or TSX module. The compiler also accepts `'use bingo'` as a compatibility alias. To enable automatic mode across your app, pass `{ automatic: true }` to the Vite plugin or to `compile`. Existing apps keep shallow `let` bindings and explicit `derived` by default.

## A small order

```tsx
export default function Order() {
  'use bingox'

  let products = [{ id: 1, price: 8, quantity: 1 }]
  let nextId = 2
  let discount = 1
  const subtotal = products.reduce((sum, item) => sum + item.price * item.quantity, 0)
  const total = subtotal * discount

  return (
    <section>
      <button onClick={() => products.push({ id: nextId++, price: 4, quantity: 1 })}>
        Add item
      </button>
      <button onClick={() => (discount = 0.5)}>Half price</button>
      {products.map((item, index) => (
        <div key={item.id}>
          <input type="number" bind:value={item.quantity} />
          <button onClick={() => products.splice(index, 1)}>Remove</button>
        </div>
      ))}
      <output>{total}</output>
    </section>
  )
}
```

Open **Cart** in the playground to try [a complete example](../examples/playground/src/demos/Cart.tsx). Increase the notebook quantity to two, reverse the list and remove the notebook. The total includes shipping and changes from $23 to $32 to $11. Reversing the rows reuses the original inputs.

## What the compiler recognizes

| Source                           | Behavior                                                                           |
| -------------------------------- | ---------------------------------------------------------------------------------- |
| `let count = 0`                  | Local signal, as in the default mode.                                              |
| `let items = []`                 | `deepSignal` tracks replacement and wraps plain objects and arrays assigned later. |
| `const cart = { items: [] }`     | `reactive` tracks property reads and in-place edits through its proxy.             |
| `const total = price * quantity` | Cached, read-only calculation if the compiler recognizes its inputs.               |
| `const initial = count`          | A snapshot. For an object, this captures the current reference.                    |
| `const label = format(total)`    | A setup call. Use `derived(() => format(total))` for a live calculation.           |

These rules apply to simple declarations directly inside a capitalized or default-exported component. Module variables and declarations inside ordinary event callbacks keep their normal behavior. The compiler also tracks [simple component prop destructuring](communication.md#live-props-and-defaults). The directive also applies to nested components and JSX row callbacks. A factory call such as `let rows = loadRows()` starts shallow. Use [explicit deep state](deep.md) for data received from elsewhere. Keep writes on the proxy, since a raw reference bypasses tracking.

Inference requires a known earlier state binding. It can also follow explicit `.value` reads from a local `const` created with a named import of `signal` or `computed` from `bingox` or `deepSignal` from `@bingox/store`. Renamed imports work. A shadowed factory, a method call such as `peek()`, or a bare handle does not qualify. It supports simple arithmetic, comparisons, conditional and logical expressions, template strings, member reads and chains of inferred or explicit derived values. Calls to arbitrary functions, mutations, unknown bindings and forward references stay in setup. Use the named `derived` import from `bingox` when in doubt. **Compiled** shows what was inferred.

When a build rejects a source, use the Vite plugin `onDiagnostic` option to collect the stable code, filename and source coordinates for an editor or CI report. The callback receives only failed transforms and does not change the generated output.

## Copying automatic state

In a 1.9 development starter, use [snapshot](deep.md#snapshotting-an-edit) from `@bingox/store` to capture an order before saving. Automatic mode wraps object and array literals in proxies. Calling `structuredClone(initial)` on such a proxy can throw `DataCloneError`. The Vite development plugin reports `BINGO_REACTIVE_CLONE` for direct calls on a known automatic literal. This warning leaves native calls unchanged. The compiler cannot determine the contents of arbitrary aliases, nested values or third-party objects.

## Live array calculations

Local array literals and named array calculations support `filter`, `map`, `slice`, `some`, `every`, `find`, `findIndex`, `findLast`, `findLastIndex`, `reduce`, `reduceRight`, `at`, `includes`, `indexOf`, `lastIndexOf` and `join`. A reducer needs an initial value. Each intermediate step that produces another array must be `filter`, `map` or `slice`. The target browser must implement the methods you use.

```tsx
function Search() {
  'use bingox'
  const names = ['Amir', 'Bea', 'Cam']
  let offset = 0
  const visible = names.slice(offset, offset + 2)
  const summary = visible.join(' / ')
  return <button onClick={() => (offset = (offset + 1) % names.length)}>{summary}</button>
}
```

Writing to a recognized method or an unknown computed key disables inference for the affected array operations. Prefer `derived` if a transformation depends on custom methods.

```tsx
function Stock() {
  'use bingox'
  const rows = [{ units: 2 }, { units: 7 }]
  let minimum = 3
  const total = rows
    .filter((row) => row.units >= minimum)
    .map((row) => row.units)
    .reduce((sum, units) => sum + units, 0)

  return <button onClick={() => minimum--}>{total}</button>
}
```

The first click lowers the threshold to two and changes the total from seven to nine. Editing a row's units also invalidates the calculation. Treat the resulting values as read-only and change the source array instead.

Use ordinary arrays and pure, expression-bodied arrows. Simple object and array destructuring in callback parameters is supported, including nested aliases. Callback blocks, defaults, rest elements, computed patterns, extra arguments and calls such as `rows.map(format)` stay in setup. The compiler cannot prove the behavior of custom getters or overridden array methods. Use explicit `derived` for more complex live calculations.

## Reusing rows

Use a dense array with ordinary array semantics and an expression-bodied arrow returning an HTML element directly inside an HTML parent. Supply a unique, stable string or number such as `key={item.id}`. A primitive item can be its own key. The compiler reuses the same list machinery as `For` and keeps event handlers, index reads and input bindings current after reordering or replacing a row with the same key.

In the 1.9 development compiler, a direct named **component** row also works in ordinary JSX. Use an imported or locally declared component and a bound array source, for example `items.map(item => <Card key={item.id} item={item} />)`. The row keeps its local state and reads the latest item and index. A key is still a component prop. Destructure it before forwarding a rest bag to a DOM element.

Index keys, computed key calls, destructured parameters, callback blocks, unstable component names and SVG trees skip this conversion. Duplicate keys in an optimized list throw. Avoid sparse arrays and custom map implementations. Use [explicit For](guide.md#2-components-props-and-lists) for more involved row renderers. An unconverted `key` is an ordinary prop or attribute. In development, inspect [keyed map warnings](diagnostics.md#keyed-map-warnings) or [list rebuilds](devtools.md#list-rebuilds) when a draft unexpectedly disappears.
