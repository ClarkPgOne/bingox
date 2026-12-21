import { flushSync } from './index.js'

let depth = 0

/**
 * Group synchronous signal writes and commit their effects once on the outer call.
 * A callback failure leaves the scheduled work for the normal microtask drain.
 */
export function transaction<T>(fn: () => T): T {
  const outer = depth++ === 0
  let failed = false
  try {
    return fn()
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (outer && !failed && --depth === 0) flushSync()
    else depth--
  }
}
