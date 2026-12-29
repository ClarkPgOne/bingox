// The SSR subset intentionally excludes inline SVG. Use the same HTML in both graphs.
export function Icon(p) {
  return (
    <span
      class="bx-icon"
      data-icon={p.name}
      role={p.label ? 'img' : undefined}
      aria-label={p.label}
      aria-hidden={!p.label}
    >
      {p.name === 'down' ? '▾' : p.name === 'check' ? '✓' : p.name === 'close' ? '×' : '•'}
    </span>
  )
}
