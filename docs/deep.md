# Nested objects and arrays

Use `reactive` from `@bingox/store` to edit individual fields of a record in place. The [npm starter](getting-started.md#create-an-app) includes this package in `vendor/store` and shares one core runtime with the application.

## Inside a component

```tsx
import { reactive } from '@bingox/store'

export function Cart() {
  const cart = reactive({
    user: { address: { city: 'Shanghai' } },
    items: [{ name: 'Coffee', count: 1 }],
  })

  return (
    <section>
      <p>Deliver to {cart.user.address.city}</p>
      <p>
        {cart.items[0].name} × {cart.items[0].count}
      </p>
      <button onClick={() => cart.items[0].count++}>Add one</button>
      <button onClick={() => (cart.user.address = { city: 'Hangzhou' })}>Change address</button>
    </section>
  )
}
```

Keep the proxy in a `const`. Clicking **Add one** notifies only readers of that item's quantity. Replacing the address makes the delivery message read the city from the new address. A component-level `let` uses shallow tracking and works well for replacing an entire value. For flat records with fixed fields managed through `patch` and `reset`, use `createStore`. A patch checks all keys and reads the proposed values before updating any field. An unknown key or a throwing getter leaves the previous state intact.

## In plain TypeScript

```ts
import { computed, createRoot, effect, nextTick } from 'bingox'
import { reactive } from '@bingox/store'

const state = reactive({ lines: [{ price: 5, count: 2 }] })
const dispose = createRoot((stop) => {
  const total = computed(() => state.lines.reduce((sum, line) => sum + line.price * line.count, 0))
  effect(() => console.log(total.value))
  return stop
})

state.lines[0].count++
state.lines.push({ price: 3, count: 1 })
await nextTick()
dispose()
```

The first output is 10. After the two synchronous changes are batched, the output is 18. Reading `total.value` immediately after invalidation recomputes it. `nextTick()` waits for queued updates. Subscriptions created synchronously in a component are disposed on unmount. Outside a component, use `createRoot` to release them together as shown above.

## Synchronous transactions

`transaction` is an optional entry point because it does not belong in the core root bundle. It groups nested synchronous writes and flushes effects once after the outer callback returns. A thrown callback leaves the scheduled work for the normal microtask drain instead of committing a partial synchronous transaction.

```ts
import { transaction } from 'bingox/transaction'
import { signal } from 'bingox'

const first = signal(0)
const second = signal(0)

transaction(() => {
  first.value = 1
  second.value = 2
})
```

## Updating a whole record

If a row displays one computed result or always refreshes as a whole, subscribe to the record. `mutable` keeps the original object. Inside a synchronous `mutate` callback, you can change data at any depth. Each click below notifies only subscribers to this record.

```tsx
import { mutable } from '@bingox/store'

export function Stock() {
  const row = mutable({ product: { inventory: { count: 10 } } })
  return (
    <button
      onClick={() =>
        row.mutate((data) => {
          data.product.inventory.count++
        })
      }
    >
      In stock: {row.value.product.inventory.count}
    </button>
  )
}
```

Reading `row.value` registers a subscription. A direct write such as `row.value.product.inventory.count++` changes the original object without notifying readers. Every `mutate` call notifies subscribers to the whole record when it finishes, even if the callback made no writes or threw an error. There is no rollback. After an asynchronous operation completes, start a new synchronous `mutate` call. For independently editable columns in the same row, prefer field-level tracking with `reactive`. See the [complex workload benchmarks](complex-performance.md) for the trade-offs.

## Proxy creation and first subscription

`reactive(row)` creates only the root proxy. Reading a path such as `row.account.profile` creates nested proxies on demand. The first read inside an effect also establishes dependencies at each level. Measuring only root proxy creation misses that work. The [cross-browser benchmarks](browser-performance.md) measure these stages separately and time the first mount of a complete component independently.

The proxy handler doubles as the first observed field's subscription slot. The first tracked read reserves a primary key. For a configurable data property, that same read caches its wrapped child in slots reserved when the handler was created. Subsequent reads use the original receiver and compare the returned object with the cached child before checking for array methods or other fields. A hit also checks extensibility and registers the current observer. Other accesses can reuse an existing proxy through the shared weak map before entering the code that creates a new proxy. The secondary table doubles as the second value slot and stores a single membership check independently. For example, a row that reads `item.name`, `item.price` and `'discount' in item` needs no lookup map. Reading a third value or checking a second key at the same time creates a map for that operation and preserves the existing subscribers. Changing a query after its previous subscriber has stopped can reuse the same entry.

Run `npm run bench:cache` to compare retained heap after mounting 10,000 subscriptions with the same workload after two more reads of every path. The benchmark alternates the phases on fresh data and forces collection before sampling. Both phases check that updating one path leaves its neighbors unchanged. The local results are in `test-results/subscription-cache.json`. Each entry in `readings` includes the heap with raw rows (`base`), the heap after mounting (`mounted`) and their difference (`delta`) in bytes. The `samples` arrays keep the same deltas for comparison. If a large difference appears in a reused process, check both absolute readings. Changes in the pre-mount heap can affect the difference even when the mounted heap stays stable.

Run `npm run bench:cache -- --fresh` for a second check with a new Node process per sample. This removes carryover from previous trials, including any retained proxy cache capacity. It also includes first-use allocations. Compare builds within the same mode. Results go to `test-results/subscription-cache-fresh.json`.

`readonly` creates a deeply readonly view without changing the source. It accepts either a raw object or a reactive proxy. A view made from a reactive proxy continues to update when the source changes, while writes through the view are ignored. `toRaw` unwraps either kind of proxy and follows nested proxies back to the original object.

```ts
import { reactive, readonly, toRaw } from '@bingox/store'

const source = reactive({ profile: { name: 'Ada' } })
const view = readonly(source)

view.profile.name = 'Grace' // ignored
source.profile.name = 'Grace'
console.log(view.profile.name, toRaw(view.profile) === toRaw(source.profile))
```

## Snapshotting an edit

The 1.9 development starter exports `snapshot` from `@bingox/store`. The root entry stays independent of the optional store. A snapshot captures values now, even if the user edits a line while the request is in flight.

```tsx
import { snapshot } from '@bingox/store'

function Editor() {
  'use bingox'
  const order = { customer: '', lines: [{ sku: 'A', qty: 1 }] }

  async function save() {
    const sent = snapshot(order)
    await saveOrder(sent)
    // Acknowledge the submitted revision. Keep any newer local edits.
  }

  return <button onClick={save}>Save</button>
}
```

`toRaw(order)` unwraps one source without copying it. It can still contain nested proxies. `snapshot(order)` walks data without subscribing the active observer, unwraps BingoX proxies and delegates the final copy to native `structuredClone`. The result is plain data. It preserves cycles and shared references. A raw object and its proxy represent one identity. If a native map uses both as different keys, or a set contains both, the snapshot throws `DataCloneError` to prevent silent data loss.

Use this for enumerable string-keyed records, arrays, dates, regular expressions, maps, sets, array buffers and views. Reactive collection adapters become native maps or sets. Getters can run and their errors propagate. Keep functions, DOM nodes, shared memory, custom class instances and other non-data resources outside the snapshot. Unsupported inputs can throw `DataCloneError`. This operation requires `structuredClone` and does not transfer ownership of buffers. Capture on save or at undo checkpoints to avoid copying a large object on every keystroke.

## Optional Map and Set collections

The default `reactive` proxy keeps native `Map` and `Set` values unchanged. Use the opt-in collection helpers when key, membership and iteration changes should notify effects. They live in `@bingox/store`, outside the core runtime and its size budget.

```ts
import { effect, nextTick } from 'bingox'
import { reactiveMap, reactiveSet } from '@bingox/store'

const prices = reactiveMap(new Map([['coffee', 5]]))
const selected = reactiveSet(new Set<string>())
effect(() => console.log(prices.get('coffee'), [...selected]))
prices.set('coffee', 6)
selected.add('coffee')
await nextTick()
```

`get` and `has` subscribe to a key. `size`, iteration and `forEach` subscribe to the collection shape. `set`, `add`, `delete` and `clear` notify the affected key and iteration readers. Object values are wrapped with the same lazy proxy as `reactive`. Callers can keep the original native collection for APIs that require a genuine `Map` or `Set`; the wrapper is intentionally opt-in.

## Tracking scope and cost

- BingoX wraps plain objects and arrays when a branch is first read. It never traverses the whole tree during proxy creation. Aliases share a proxy and circular references work. A single `WeakMap` entry maps each original object to its proxy. BingoX recognizes the underlying object as needed when you pass a proxy back in or assign it to another field. It adds no fields or symbols to the original data.
- Read the full path in JSX, `computed` or `effect`. Saving `const address = cart.user.address` keeps a reference to the original address even if its parent property changes later. Destructured strings and numbers are snapshots too.
- Writes to an existing data property skip notification if `Object.is` reports equality. Adding or deleting a key notifies `Object.keys(obj)` subscribers and readers of the corresponding `key in obj` expression. Reading a missing field subscribes to future writes to it.
- Array indices and `length` have independent subscriptions. `push`, `splice`, writing past the end and shortening `length` notify the affected readers. `delete list[i]` leaves a hole and preserves the length.
- The handler caches one frequently read data property. A cache hit still reads the property with the correct receiver and tracks the current subscriber. A known primary scalar uses its dependency directly. Tracking still skips reads outside an observer. A cached child bypasses the general descriptor and array checks when possible. Changing from an ordinary value to an accessor or a non-writable field uses the full descriptor path. Writes, deletion, truncation and descriptor changes through the proxy invalidate the entry. When a computed value becomes stale it releases its cached result and subscriptions immediately, including any references to cached children on a replaced branch. User cleanup callbacks still run on the next evaluation or disposal. Observers store their first two dependencies directly and pop any remaining entries on reset. A large spill array is released when the observer unsubscribes. Value and membership maps are allocated independently. A shape-only subscription needs neither map. Empty dynamic keys are periodically removed.
- Summing an entire array or serializing a complete object subscribes to every field read. For long lists, let rows read their own fields and calculate list-wide aggregates in a separate computed value.

## Limits

Assign and delete through the proxy. Writing directly to the original object, changing its prototype or calling `Object.defineProperty` bypasses normal notifications. Dates, native `Map`, native `Set` and ordinary class instances retain their original identities. Use the opt-in collection helpers above when collection mutations should be reactive. Replace a native value through its containing property to update the view. Non-configurable, non-writable data properties must also return their original values, so branches under frozen objects with those descriptors remain unwrapped. Readonly views follow the same Proxy invariant for those frozen branches.
