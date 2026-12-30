# Background work across animation frames

Use `scheduleFrames` when a long loop can publish partial results, such as indexing
search terms or preparing a large preview. Import it from `bingox/frame` in
the workspace or a generated starter. The default core entry stays unchanged.

```ts
import { signal } from 'bingox'
import { scheduleFrames } from 'bingox/frame'

export function indexTitles(titles: readonly string[]) {
  const index: string[] = []
  const progress = signal(0)
  const task = scheduleFrames(
    titles.length,
    (i) => {
      index[i] = titles[i].trim().toLowerCase()
      progress.value = i + 1
    },
    { budgetMs: 4 },
  )
  return { index, progress, task }
}
```

Call `indexTitles` during component setup to cancel the job automatically on
unmount. A job scheduled inside an effect is cancelled when the effect reruns or
stops. Scheduling from an event handler or outside a BingoX scope also works.
In those cases, call `task.cancel()` or pass an `AbortSignal` to control its lifetime.
Create effects and cleanup hooks during setup. The asynchronous frame callbacks
run outside the original component scope.

```ts
const controller = new AbortController()
const task = scheduleFrames(1000, prepareRow, { signal: controller.signal })
cancelButton.onclick = () => controller.abort()

try {
  const status = await task.done
  if (status === 'completed') showPreview()
} catch (error) {
  showError(error)
}
```

## Timing and cancellation

- `scheduleFrames(count, work, options?)` calls `work(index)` in order from zero to
  `count - 1`. The first unit runs on the next animation frame. A count of zero
  finishes without requesting a frame. A pre-aborted signal cancels immediately.
- `budgetMs` defaults to 4 milliseconds per task per frame. The deadline starts at
  the frame timestamp, so time spent in earlier callbacks counts against the
  budget. Even a late frame runs one unit to keep the job moving.
- Each unit must be synchronous and small. The browser cannot interrupt it midway.
  An expensive unit, a reactive flush, layout or paint can take the frame over
  budget. Multiple jobs share the main thread. Hidden tabs may pause animation
  frames. This API requires browser animation frame support.
- BingoX calls `flushSync()` after each slice, including after cancellation or a
  thrown error. This also commits other pending BingoX writes. `nextTick()` still
  waits only for the existing reactive queue. Await `task.done` for the whole job.
  The browser may paint after the completion promise resolves.
- `task.cancel()` is idempotent. Cancellation stops future units and keeps previous
  changes. The current unit can finish. `task.done` resolves to `'completed'` or
  `'cancelled'`. If a unit or flush throws, the promise rejects. If both throw,
  `AggregateError.errors` contains both failures in order.
- An invalid count or budget throws immediately. Use a non-negative safe integer
  for the count and a positive, finite number for the budget. An async callback
  rejects the job with a `TypeError`. Keep network requests outside the loop.

## Browser smoke test

Run `npm run build:lib` and then `node scripts/frame-smoke.mjs` from the repository
root with the locked Playwright builds of Chromium, Firefox and WebKit installed.
The test checks an intermediate value in a visible
mounted element, compares the final DOM with a synchronous reference, and checks
abort and unmount cleanup. It uses real animation frames with a deliberately tiny
budget to force yielding. No assertion depends on elapsed time or display refresh rate.

## Windowed grids and selected updates

The optional `bingox/frame` entry supports two independent optimizations. Importing
the main BingoX entry alone adds neither helper to the bundle.

### Limit mounted rows

Use `createGridWindow` on a document-scrolling grid with uniform rows. It shares
one animation frame and one scroll listener per browser window across sections.
It reserves the full height before measuring the positions of adjacent sections.
Scrolling within the same range leaves the range signal unchanged.

```tsx
import { For } from 'bingox'
import { createGridWindow } from 'bingox/frame'

function Catalog(props: { rows: { id: string; name: string }[] }) {
  const grid = createGridWindow(
    () => props.rows.length,
    (el) => {
      const style = getComputedStyle(el)
      return {
        columns: style.gridTemplateColumns.split(' ').length,
        rowHeight: 80,
        gap: parseFloat(style.rowGap),
      }
    },
    2,
  )
  const slice = () => {
    const { start, end } = grid.range.value
    return props.rows.slice(start, end)
  }
  return (
    <section ref={grid.ref} class="catalog">
      <For each={slice()} by={(row) => row.id}>
        {(row, index) => (
          <article
            aria-posinset={grid.range.value.start + index() + 1}
            aria-setsize={props.rows.length}
          >
            {row().name}
          </article>
        )}
      </For>
    </section>
  )
}
```

```css
.catalog {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  grid-auto-rows: 80px;
  gap: 12px;
  box-sizing: border-box;
  align-content: start;
  overflow-anchor: none;
}
```

Bind each instance to one element in a component or root. Reserve the grid's
inline height and top padding for the window. Put borders and extra padding on
a wrapper. The measurement function must return a positive row height even for
an empty grid. Read reactive layout switches inside the count callback or call
`grid.refresh()` after external layout changes. Container width and browser
resize events already trigger measurement. Overscan defaults to two rows on
each side. Use stable data keys and keep selection or edits in application state.
A row leaving the window is unmounted, including its local state. Browser
find-in-page sees only mounted content. Search the complete data model and
provide an unwindowed print view if needed.

For nested scrolling or other positioning schemes, call the pure
`gridRange(count, metrics, relativeScrollTop, viewportHeight, overscan)` and
apply its `height`, `offset`, and exclusive slice boundaries to your own layout.

### Limit reactive invalidation

`selectSignal(read, equal?)` samples immediately, then samples once per scheduled
effect run. It retains the previously published value while the comparison
returns true. Equality defaults to `Object.is`. Comparisons are untracked. Use
immutable inputs, and use `computed` if values must be read synchronously before
the next flush. Owners release the selection with the rest of their effects.

```ts
import { effect, onCleanup } from 'bingox'
import { selectSignal } from 'bingox/frame'

const mode = selectSignal(() => settings.value.mode)
effect(() => {
  const player = openPlayer(mode.value)
  effect(() => player.update(settings.value.duration))
  onCleanup(() => player.dispose())
})
```

Duration changes update the existing player. A mode change disposes the old
player and its nested effect and builds a new one.
