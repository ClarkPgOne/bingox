// The trailing sibling arrives only once the HTML parser has closed the host.
// Keep the marker inert and independent of user content or executable scripts.
export const boundaryAttribute = 'data-bingox-boundary'
export const boundaryEnd = 'bx:ready'

export function checkBoundaryId(id: string) {
  if (typeof id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.:-]{0,127}$/.test(id))
    throw new TypeError('BingoX: invalid stream boundary ID')
}
