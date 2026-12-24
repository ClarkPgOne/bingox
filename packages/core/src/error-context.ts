/** Structured context passed to server and hydration error observers. */
export type RenderErrorPhase = 'server' | 'hydrate'
export type RenderErrorKind = 'render' | 'cleanup' | 'mismatch'

export interface RenderErrorContext {
  readonly phase: RenderErrorPhase
  readonly kind: RenderErrorKind
  readonly error?: unknown
  /** Public identifier of the affected stream boundary, when present. */
  readonly boundary?: string
  /** The hydration host when the phase is `hydrate`. */
  readonly target?: Element
  /** A mismatch payload when kind is `mismatch`. */
  readonly difference?: unknown
}

export type RenderErrorHandler = (context: RenderErrorContext) => void

/** Notify an observer without replacing the rendering error with observer failures. */
export function reportRenderError(
  handler: RenderErrorHandler | undefined,
  context: RenderErrorContext,
) {
  if (!handler) return
  try {
    const pending: unknown = handler(context)
    if (pending) void Promise.resolve(pending).catch(() => {})
  } catch {
    // Diagnostics must not change the original render or hydration failure.
  }
}
