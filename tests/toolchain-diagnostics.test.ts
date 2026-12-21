import { expect, it, vi } from 'vitest'
import bingo from '@bingox/vite-plugin'

it('forwards structured compiler diagnostics through the Vite plugin', () => {
  const reports: unknown[] = []
  const plugin = bingo({ onDiagnostic: (report) => reports.push(report) })
  const transform = plugin.transform as (source: string, id: string) => unknown
  const error = vi.fn(() => {
    throw new Error('vite stopped')
  })

  expect(() =>
    transform.call({ error }, 'const Page = () => <input bind:bad={value}/>', '/src/Page.tsx'),
  ).toThrow('vite stopped')
  expect(reports).toEqual([
    expect.objectContaining({
      code: 'BINGO_BINDING',
      filename: '/src/Page.tsx',
      line: 1,
      column: expect.any(Number),
    }),
  ])
  expect(error).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringMatching(/^\[BINGO_BINDING\]/) }),
    expect.objectContaining({ line: 1 }),
  )
})
