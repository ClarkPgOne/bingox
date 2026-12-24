import assert from 'node:assert/strict'
import { createRoot, lazy } from 'bingox'
import { cancellableLazy, lazy as optionalLazy } from 'bingox/lazy'
import { connectDevtools } from 'bingox/devtools'
import { pipeToWritable, renderToStream } from 'bingox/server'

for (const factory of [lazy, optionalLazy]) {
  const View = factory(async () => ({ default: (props) => props.title }), {
    fallback: () => 'loading',
  })
  const read = View({ title: 'ready' })
  assert.equal(read(), 'loading')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(read(), 'ready')
}

let request
const View = cancellableLazy((signal) => {
  request = signal
  return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
})
function subscribe() {
  return createRoot((dispose) => {
    View({})
    return dispose
  })
}
const first = subscribe()
const second = subscribe()
await Promise.resolve()
first()
assert.equal(request.aborted, false)
second()
assert.equal(request.aborted, true)

// Server-side tracing must never attach a browser transport.
let published = false
const record = connectDevtools('orders', { transport: { publish: () => (published = true) } })
record({ kind: 'dom', name: 'status', before: '', after: 'ready', inputs: [] })
assert.equal(published, false)

const chunks = []
const events = []
const sink = new WritableStream({ write: (chunk) => chunks.push(chunk) })
await pipeToWritable(renderToStream([() => 'A&B', () => 'ready']), sink, {
  onEvent: (event) => events.push(event),
})
assert.deepEqual(chunks, ['A&amp;B', 'ready'])
assert.deepEqual(events, [
  { type: 'write', index: 0, length: 7 },
  { type: 'write', index: 1, length: 5 },
  { type: 'close' },
])
assert.equal(sink.locked, false)
