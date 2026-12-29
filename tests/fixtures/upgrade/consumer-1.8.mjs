import assert from 'node:assert/strict'
import { hydrateStream } from 'bingox/hydrate'
import { defer, renderToStream, streamBoundary } from 'bingox/server'

// The original 1.8 server and a new client must agree on boundary markers.
assert.equal(typeof hydrateStream, 'function')
const failure = new Error('Invoice unavailable')
const errors = []
const response = renderToStream(
  [
    () => 'Start',
    streamBoundary(
      'invoice',
      () => {
        throw failure
      },
      () => 'Retry & edit',
    ),
    streamBoundary('totals', () =>
      defer(
        async () => 17,
        (value) => 'Total ' + value,
      ),
    ),
  ],
  undefined,
  { onError: (event) => errors.push([event.boundary, event.error]) },
)
const chunks = []
for await (const chunk of response) chunks.push(chunk)
assert.deepEqual(errors, [['invoice', failure]])
assert.deepEqual(chunks, [
  'Start',
  '<div data-bingox-boundary="invoice">Retry &amp; edit</div><!--bx:ready-->',
  '<div data-bingox-boundary="totals">Total 17</div><!--bx:ready-->',
])
