import { afterEach, expect, it, vi } from 'vitest'

// Recreate the runtime's in-memory cache without replacing this tab's Web Storage.
async function freshEditor(storage: 'local' | 'session') {
  vi.resetModules()
  const { createRoot, flushSync, signal } = await import('bingox')
  const { remember } = await import('bingox/memory')

  return (edit?: string) =>
    createRoot((dispose) => {
      try {
        const note = remember.cell(signal('initial'), 'order-note', { storage })
        if (edit !== undefined) note.value = edit
        flushSync()
        return note.value
      } finally {
        dispose()
      }
    })
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  sessionStorage.clear()
})

for (const storage of ['local', 'session'] as const) {
  it.each([false, true])(
    `keeps a failed ${storage} edit only in this runtime (prior write: %s)`,
    async (priorWrite) => {
      const area = storage === 'local' ? localStorage : sessionStorage
      if (priorWrite) {
        const seed = await freshEditor(storage)
        seed('stored')
      }
      const open = await freshEditor(storage)
      expect(open()).toBe(priorWrite ? 'stored' : 'initial')

      const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Storage full', 'QuotaExceededError')
      })
      open('unsaved')
      expect(blocked).toHaveBeenCalled()
      expect(open()).toBe('unsaved')
      expect(area.length).toBe(priorWrite ? 1 : 0)

      blocked.mockRestore()
      const reload = await freshEditor(storage)
      expect(reload()).toBe(priorWrite ? 'stored' : 'initial')
    },
  )
}
