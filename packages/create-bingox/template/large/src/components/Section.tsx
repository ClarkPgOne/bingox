import type { Child } from 'bingox'

export function Section(props: { title: string; children?: Child }) {
  return (
    <section class="panel">
      <h2>{props.title}</h2>
      <div>{props.children}</div>
    </section>
  )
}
