// Compile only. The framework key must not weaken an application's declared key type.
import 'bingox'

function Empty() {
  return <div />
}

function ProductCard({ item }: { item: string }) {
  return <span>{item}</span>
}

function Explicit({ key }: { key: 'a' | 'b' }) {
  return <span>{key}</span>
}

;<Empty key={1} />
;<ProductCard key="a" item="hi" />
;<Explicit key="b" />
// @ts-expect-error A declared key is still required.
;<Explicit />
// @ts-expect-error A declared key keeps its restricted type.
;<Explicit key="c" />
// @ts-expect-error Framework keys must be property keys.
;<ProductCard key={{}} item="hi" />
