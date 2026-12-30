import {
  createMatcher,
  localURL,
  type RouteLoadContext,
  type RouteLoader,
  type RouteMatch,
  type RouteTree,
} from './match.js'

/** The JSON-safe data produced for one server-rendered route. */
export interface LoaderPayload {
  readonly version: 1
  readonly url: string
  readonly layouts: readonly unknown[]
  readonly data?: unknown
}

const MAX_LOADER_PAYLOAD = 64 * 1024
const SCRIPT_ATTRIBUTE = 'data-bingox-loader'

function assertPayload(value: unknown): asserts value is LoaderPayload {
  const payload = value as Partial<LoaderPayload> | null
  if (
    !payload ||
    typeof payload !== 'object' ||
    payload.version !== 1 ||
    typeof payload.url !== 'string' ||
    !Array.isArray(payload.layouts)
  )
    throw new TypeError('BingoX router: invalid loader payload')
  localURL(payload.url)
}

function checkPayloadSize(source: string) {
  // Each UTF-16 code unit needs one to three UTF-8 bytes. Only encode near the limit.
  if (
    typeof source !== 'string' ||
    source.length > MAX_LOADER_PAYLOAD ||
    (source.length * 3 > MAX_LOADER_PAYLOAD &&
      new TextEncoder().encode(source).byteLength > MAX_LOADER_PAYLOAD)
  )
    throw new RangeError('BingoX router: loader payload exceeds 64 KiB')
}

/** Serialize a server result for an application-owned script element. */
export function serializeLoaderPayload(payload: LoaderPayload): string {
  assertPayload(payload)
  const json = JSON.stringify(payload)
  checkPayloadSize(json)
  // Keep JSON inert when it is embedded in HTML. JSON.parse restores these bytes.
  const safe = json.replace(/[<>&\u2028\u2029]/g, (char) => {
    const code = char.charCodeAt(0).toString(16).padStart(4, '0')
    return '\\u' + code
  })
  if (safe !== json) checkPayloadSize(safe)
  return safe
}

/** Parse and validate data emitted by serializeLoaderPayload. */
export function parseLoaderPayload(source: string): LoaderPayload {
  checkPayloadSize(source)
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch {
    throw new TypeError('BingoX router: invalid loader payload JSON')
  }
  assertPayload(value)
  return value
}

/** Create an inert script tag containing one request-scoped loader payload. */
export function loaderPayloadScript(payload: LoaderPayload, id = 'default'): string {
  if (!/^[A-Za-z0-9_.:-]+$/.test(id))
    throw new TypeError('BingoX router: invalid loader payload id')
  const body = serializeLoaderPayload(payload)
  return `<script type="application/json" ${SCRIPT_ATTRIBUTE}="${id}">${body}</script>`
}

/** Read a payload emitted by loaderPayloadScript without executing page scripts. */
export function readLoaderPayload(
  root: ParentNode = document,
  id = 'default',
): LoaderPayload | undefined {
  for (const node of root.querySelectorAll('script[type="application/json"]')) {
    if (node.getAttribute(SCRIPT_ATTRIBUTE) === id)
      return parseLoaderPayload(node.textContent ?? '')
  }
  return undefined
}

function awaitResult<T>(value: T | PromiseLike<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return Promise.resolve(value)
  // A loader may abort its request before returning a rejected promise.
  // Observe that promise even though cancellation already owns the result.
  if (signal.aborted) {
    void Promise.resolve(value).catch(() => {})
    signal.throwIfAborted()
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const stop = () => {
      settled = true
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', stop, { once: true })
    Promise.resolve(value)
      .then(
        (result) => {
          if (!settled) resolve(result)
        },
        (error) => {
          if (!settled) reject(error)
        },
      )
      .finally(() => signal.removeEventListener('abort', stop))
  })
}

/** Resolve all loaders for a route on the server and return data for hydration. */
export async function loadRouteData(
  routes: RouteTree,
  url: string,
  signal?: AbortSignal,
): Promise<LoaderPayload> {
  const canonical = localURL(url)
  const match = createMatcher(routes)(canonical)
  const layouts: unknown[] = []
  const parents: unknown[] = []
  const requestSignal = signal ?? new AbortController().signal
  let parent: unknown
  for (const entry of match.layouts) {
    requestSignal.throwIfAborted()
    const loader = entry.load
    if (!loader) {
      layouts.push(undefined)
      continue
    }
    const context: RouteLoadContext = {
      params: match.params,
      query: match.query,
      signal: requestSignal,
      parent,
      parents: parents.slice(),
    }
    parent = await awaitResult(loader(context), requestSignal)
    layouts.push(parent)
    parents.push(parent)
  }
  let data: unknown
  if (match.load) {
    requestSignal.throwIfAborted()
    const context: RouteLoadContext = {
      params: match.params,
      query: match.query,
      signal: requestSignal,
      parent,
      parents: parents.slice(),
    }
    data = await awaitResult(match.load(context), requestSignal)
  }
  return { version: 1, url: canonical, layouts, data }
}
