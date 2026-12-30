# BingoX list rendering and memory (historical Bingo data)

This report captures the December 14, 2026 run on an Apple M2 Pro with macOS arm64 and headless Chrome 158.0.8127.108. Each implementation used a separate production build. The comparison page shows the latest [summary.json](../benchmarks/results/summary.json).

## Findings

- For 10,000 rows with sequential numeric keys, median DOM creation time fell from 9.320 ms to 4.575 ms, a 50.9% reduction. Updating every tenth row took 44.5% less time, and swapping the first and last rows took 65.7% less.
- The JS heap increase after mount fell from 7.58 MiB to 1.72 MiB, down 77.4%. Each measurement used its own warmed-up empty page as the baseline. The figures exclude framework loading, browser process memory and peak allocations.
- Bingo took 1.59 times as long as the native implementation to create the DOM, above the 1.3 target. Including forced layout, the times were 24.980 ms and 24.765 ms respectively. The gap was within the variation across runs on this machine.
- The full gzipped core grew from 3,199 B to 4,335 B, still within the 5,120 B budget. Only the benchmarks use React, Vue and Solid.

## 10,000 rows with sequential numeric keys

Times are in milliseconds. Lower is better. DOM commit time runs from the start of an operation until the actual nodes reflect the change, including framework scheduling and data updates. Layout-inclusive timing starts at the same point and ends after reading the container height. It excludes paint.

| Implementation | Create DOM | Update 10% | Swap ends | Unmount | Create with layout | Rows moved |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Native JS | 2.885 | 0.400 | 0.025 | 2.135 | 24.765 | 2 |
| Bingo baseline | 9.320 | 0.955 | 1.050 | 2.760 | 30.090 | 2 |
| **Bingo after optimization** | **4.575** | **0.530** | **0.360** | **2.270** | **24.980** | **2** |
| React 19.3.1 | 4.750 | 1.810 | 125.590 | 3.535 | 24.730 | 9,999 |
| Vue 3.5.47 | 4.495 | 1.175 | 1.155 | 3.115 | 25.570 | 2 |
| Solid 1.9.21 | 5.290 | 1.160 | 1.245 | 2.650 | 25.075 | 2 |

Vue had a slightly lower median DOM creation time than Bingo in this run. Small gaps can change with the browser, hardware and background load. In a separate run, a `MutationObserver` recorded React reinserting 9,999 rows while reusing the nodes during the swap. Each other implementation reinserted 2. This explains the unusually large gap for this specific reorder. It does not predict performance for other interactions.

| Implementation | JS heap after mount (MiB) | After update and swap (MiB) | Embedder heap after mount (MiB) | JS heap after 5 unmounts (KiB) | Extra nodes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native JS | 0.34 | 0.34 | 13.00 | 0.00 | 0 |
| Bingo baseline | 7.58 | 7.64 | 13.00 | 0.93 | 0 |
| **Bingo after optimization** | **1.72** | **1.73** | **13.00** | **0.81** | **0** |
| React | 3.59 | 5.57 | 13.00 | 1.02 | 0 |
| Vue | 4.83 | 4.88 | 13.00 | 1.68 | 0 |
| Solid | 5.33 | 5.35 | 13.00 | 0.71 | 0 |

Each group had 5 memory samples. Median counts of extra nodes and listeners returned to 0 in every group. JIT compilation, caches and measurement tools can affect small heap differences. These results cannot rule out long-term leaks. The embedder heap includes objects such as DOM nodes and is reported separately from the JS heap. All heap figures are increases over baseline.

## Other key types and list sizes

| Implementation | Create 1,000 numeric keys (ms) | Create 10,000 string keys (ms) | Update 10% with string keys (ms) | Swap with string keys (ms) | JS heap with string keys (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Native JS | 0.365 | 2.820 | 0.390 | 0.025 | 0.34 |
| Bingo baseline | 0.960 | 8.795 | 1.085 | 1.220 | 7.58 |
| Bingo after optimization | 0.560 | 5.170 | 0.540 | 0.565 | 1.89 |
| React | 0.715 | 4.680 | 1.550 | 125.250 | 3.43 |
| Vue | 0.675 | 4.575 | 1.075 | 1.090 | 4.83 |
| Solid | 0.600 | 5.605 | 1.240 | 1.585 | 5.33 |

Bingo used a `Map` for string keys and took longer to create the list than React and Vue in this run. That build used a compact array for sequential integer keys. The current runtime [indexes every key type by map and display order](architecture.md#lists). Use stable, unique IDs from the data. Using array indices as keys can break row identity when rows move.

## Method and reproduction

Run `npm run bench` from the project root. The script builds each browser bundle and writes the [summary](../benchmarks/results/summary.json) and [per-round samples](../benchmarks/results/samples.json). `npm run bench:quick` tests only 10,000 numeric keys and writes to `test-results/bench`, leaving the full comparison intact. Install the locked Playwright Chromium build with `pnpm exec playwright install chromium`.

1. The [runner](../scripts/bench.mjs) uses production esbuild bundles and isolated browser contexts. It serves isolated pages locally to avoid differences in network access and timer resolution. Each implementation mounts a full `ul` with 20px rows in a 1280 × 800 viewport. None uses virtual scrolling.
2. Each size and implementation gets 4 warmup rounds followed by 11 timed rounds with rotating start order. The report uses medians from 198 timed rounds in total. Package downloads, compilation, navigation and ID preparation fall outside the timed intervals.
3. The [shared harness](../benchmarks/compare/harness.js) creates the list, updates 10% of the text at fixed intervals, swaps the ends and unmounts. It checks all text, row counts, order, element identity and reuse outside the timed intervals in each round. A separate run counts moved rows.
4. [Native JS](../benchmarks/compare/native.js) holds text-node references and swaps rows explicitly. [Bingo](../benchmarks/compare/bingo.jsx) uses `For` and row signals. The [baseline](../benchmarks/compare/before.js) freezes the same app with the earlier runtime. [React](../benchmarks/compare/react.jsx) uses keys, `memo` and `flushSync`. [Vue](../benchmarks/compare/vue.html) uses precompiled templates, `v-for`, `v-memo`, `shallowRef` and `nextTick`. [Solid](../benchmarks/compare/solid.jsx) uses the official Babel preset, `For`, `createSignal` and `batch`. React and Vue update arrays immutably. Bingo and Solid use per-row signals. The comparison measures the cost of the same DOM work in these particular implementations.
5. Separate memory runs use `HeapProfiler.collectGarbage`, `Runtime.getHeapUsage` and `Memory.getDOMCounters` through the Chrome DevTools Protocol. The baseline is an empty page after warmup. Samples follow mount, update and swap, and 5 complete mount and unmount cycles. The report gives median differences from baseline across rounds. Forced collections occur outside timing.

## Changes in this run

- A single instance handles reactive subscription and cleanup. Observers store their first two dependencies directly and allocate an array only for more. The queue deduplicates tasks by position and allocates a cycle counter table only when scheduled tasks enqueue more work.
- The compiler recognizes simple native element rows and extracts shared readers. Dynamic props, nested callbacks, multiple nodes and dependencies that escape the row retain ordinary row scopes.
- A `For` inside a native parent element can insert rows directly, skipping an intermediate fragment. Ordinary rows create index signals on demand. Initially consecutive safe integer keys use an array. If the key set changes, the index migrates to a `Map` while preserving node identity.
- Simple lists showed the clearest gains. Interfaces with input events, complex components or frequent asynchronous transitions need separate stress tests. This run did not measure network-dependent initial loads, browser paint or other devices.
