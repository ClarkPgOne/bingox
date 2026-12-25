import { abortReason } from './cache.js'
import type { RouteMatch, RoutePreload } from './match.js'

// true means loaded, false means cancelled, null carries the original rejection.
type Finish = (result: boolean | null, error?: unknown) => void
type Job = {
  controller: AbortController
  readers: Set<Finish>
  shared?: Promise<boolean>
  finish?: Finish
}

// A producer that ignores abort must not keep its router or readers alive.
function launch(job: Job, loads: RoutePreload[]) {
  const signal = job.controller.signal
  const work = loads.map((load) =>
    Promise.resolve().then(() => {
      signal.throwIfAborted()
      return load(signal)
    }),
  )
  void Promise.all(work).then(
    () => job.finish?.(true),
    (error) => job.finish?.(null, error),
  )
}

export function createPreloads(resolve: (url: string) => RouteMatch) {
  const pending = new Map<string, Job>()
  const complete = new Set<string>()

  function start(url: string, loads: RoutePreload[]) {
    const job: Job = { controller: new AbortController(), readers: new Set() }
    job.finish = (result, error) => {
      // A sibling's abort handler may immediately request the same URL.
      job.finish = undefined
      pending.delete(url)
      for (const done of job.readers) done(result, error)
      job.readers.clear()
      if (result) complete.add(url)
      else job.controller.abort(error)
    }
    pending.set(url, job)
    launch(job, loads)
    return job
  }

  return {
    read(url: string, signal?: AbortSignal) {
      if (complete.has(url)) return Promise.resolve(true)
      let job = pending.get(url)
      if (!job) {
        const match = resolve(url)
        if (!match.page) return Promise.resolve(false)
        const loads = [...match.layouts, match].flatMap((r) => (r.preload ? [r.preload] : []))
        if (!loads.length) return Promise.resolve(true)
        job = start(url, loads)
      }
      if (!signal && job.shared) return job.shared
      const result = new Promise<boolean>((resolve, reject) => {
        const done: Finish = (ok, error) => {
          signal?.removeEventListener('abort', cancel)
          if (ok === null) reject(error)
          else resolve(ok)
        }
        const cancel = () => {
          job.readers.delete(done)
          resolve(false)
          if (!job.readers.size) job.finish?.(false, signal?.reason)
        }
        job.readers.add(done)
        signal?.addEventListener('abort', cancel, { once: true })
      })
      if (!signal) job.shared = result
      return result
    },
    clear() {
      complete.clear()
      for (const job of pending.values()) job.finish?.(false, abortReason('Router disposed'))
    },
  }
}
