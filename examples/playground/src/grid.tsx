import { For, mount, signal } from 'bingox'
import 'bingox/form.css'
import './grid.css'

const aisles = Array.from('ABCDEFGHIJ')
const perAisle = 100
const names = { available: 'In stock', low: 'Low', empty: 'Empty', invalid: 'Invalid' }
const categories = ['available', 'low', 'empty', 'invalid'] as const
type Category = keyof typeof names

function inspect(text: string) {
  const valid = /^[0-9]{1,4}$/.test(text)
  const units = valid ? Number(text) : 0
  const kind: Category = !valid
    ? 'invalid'
    : units === 0
      ? 'empty'
      : units < 10
        ? 'low'
        : 'available'
  return { text, units, kind }
}

function inventory() {
  const units = signal(0)
  const edits = signal(0)
  const counts = { available: signal(0), low: signal(0), empty: signal(0), invalid: signal(0) }
  const bins = Array.from({ length: aisles.length * perAisle }, (_, index) => {
    const aisle = aisles[Math.floor(index / perAisle)]
    const code = aisle + '-' + String((index % perAisle) + 1).padStart(3, '0')
    const original = String(index % 19 === 4 ? 0 : (index * 37 + 54) % 121)
    const state = signal(inspect(original))
    units.value += state.value.units
    counts[state.value.kind].value++
    return {
      code,
      original,
      get kind() {
        return state.value.kind
      },
      get quantity() {
        return state.value.text
      },
      // Apply the delta to the summary instead of reading the other 999 bins.
      set quantity(text: string) {
        const prev = state.value
        if (text === prev.text) return
        const next = inspect(text)
        units.value += next.units - prev.units
        edits.value += Number(text !== original) - Number(prev.text !== original)
        if (next.kind !== prev.kind) {
          counts[prev.kind].value--
          counts[next.kind].value++
        }
        state.value = next
      },
    }
  })

  let lastIssue = -1
  function nextIssue() {
    for (let step = 1; step <= bins.length; step++) {
      const index = (lastIssue + step) % bins.length
      if (bins[index].kind === 'invalid') {
        lastIssue = index
        focusBin(bins[index].code)
        return
      }
    }
  }
  function reset() {
    for (const bin of bins) bin.quantity = bin.original
    lastIssue = -1
  }
  return { bins, units, edits, counts, nextIssue, reset }
}

function focusBin(code: string) {
  const input = document.getElementById(code) as HTMLInputElement
  input.focus({ preventScroll: true })
  input.scrollIntoView({ block: 'center' })
  input.select()
}

const paths = {
  back: 'M20 12H4m6-6-6 6 6 6',
  box: 'm12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5',
  next: 'M12 4v16m-6-6 6 6 6-6',
  reset: 'M3 10a9 9 0 1 1 2 8M3 4v6h6',
}
function Icon(props: { name: keyof typeof paths }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={paths[props.name]} />
    </svg>
  )
}

function StockCount() {
  const { bins, units, edits, counts, nextIssue, reset } = inventory()
  return (
    <>
      <header id="top">
        <div class="container">
          <div class="brand">
            <picture>
              <source media="(prefers-color-scheme: dark)" srcset="./bingox-inverse.svg" />
              <img alt="" width="33" height="33" src="./bingox.svg" />
            </picture>
            BingoX
          </div>
          <span>Large form</span>
          <a href="./">
            <Icon name="back" />
            Back to playground
          </a>
        </div>
      </header>
      <main class="container">
        <div class="intro">
          <div>
            <div class="eyebrow">
              <Icon name="box" />
              Warehouse 01
            </div>
            <h1>Stock count</h1>
            <p id="rules">Enter 0 to 9,999 whole units per bin. Changes last until you reload.</p>
          </div>
          <div class="totals" aria-label="Inventory summary">
            <div>
              <strong>1,000</strong>Bins
            </div>
            <div>
              <strong data-units="">{units.value.toLocaleString('en-US')}</strong>Valid units
            </div>
            <div>
              <strong data-edits="">{edits.value}</strong>Edited bins
            </div>
          </div>
        </div>
        <section aria-label="Stock by bin">
          <div class="overview">
            <div class="distribution" aria-hidden="true">
              {categories.map((kind) => (
                <i
                  data-kind={kind}
                  style={{ width: (100 * counts[kind].value) / bins.length + '%' }}
                />
              ))}
            </div>
            <div class="legend">
              {categories.map((kind) => (
                <span data-kind={kind} title={kind === 'low' ? '1 to 9 units' : ''}>
                  {names[kind]} <strong data-count={kind}>{counts[kind].value}</strong>
                </span>
              ))}
            </div>
          </div>
          <div class="toolbar">
            <nav aria-label="Jump to aisle">
              <strong>Aisle</strong>
              {aisles.map((letter) => (
                <button
                  type="button"
                  aria-label={'Jump to aisle ' + letter}
                  title={'Go to ' + letter + '-001'}
                  onClick={() => focusBin(letter + '-001')}
                >
                  {letter}
                </button>
              ))}
            </nav>
            <div class="actions">
              <button type="button" onClick={nextIssue} disabled={!counts.invalid.value}>
                <Icon name="next" />
                Next issue
              </button>
              <button type="button" onClick={reset} disabled={!edits.value}>
                <Icon name="reset" />
                Reset edits
              </button>
            </div>
          </div>
          <form
            class="bingo-form-grid bingo-form-windowed"
            aria-label="Bin quantities"
            autocomplete="off"
            onSubmit={(e) => e.preventDefault()}
          >
            <For each={bins} by={(bin) => bin.code}>
              {(bin) => (
                <label data-edited={bin().quantity !== bin().original} data-kind={bin().kind}>
                  <strong>{bin().code}</strong>
                  <input
                    id={bin().code}
                    name={bin().code}
                    aria-label={'Bin ' + bin().code + ' quantity'}
                    aria-describedby={'status-' + bin().code + ' rules'}
                    aria-invalid={bin().kind === 'invalid'}
                    type="text"
                    inputmode="numeric"
                    pattern="[0-9]{1,4}"
                    required
                    bind:value={bin().quantity}
                  />
                  <span id={'status-' + bin().code}>
                    {bin().quantity === '' ? 'Required' : names[bin().kind]}
                  </span>
                </label>
              )}
            </For>
          </form>
        </section>
        <footer>
          <p>Low stock means 1 to 9 units. Invalid entries are excluded from the unit total.</p>
          <a href="#top">Back to top ↑</a>
        </footer>
      </main>
    </>
  )
}

mount(StockCount, '#app')
