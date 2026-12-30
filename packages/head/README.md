# BingoX Head

`@bingox/head` is the optional page metadata and static generation package for BingoX. Run `npm run create:app -- ../my-site --template seo` in the framework checkout to create a site with a local copy.

Use `useHead` inside a component to manage the page title and metadata. Pass a getter when the active document can change during client navigation.

```ts
import { useHead } from '@bingox/head'

export function articleHead(title: string, canonical: string) {
  useHead({ title, canonical, lang: 'en', openGraph: { type: 'article' }, twitter: {} })
}
```

Use `createHead` once per server request. For a static site, pass a template, the public site URL and an iterable of pages to `prerender`. The returned map contains HTML documents, a sitemap and robots.txt.

See the [SEO guide](../../docs/seo.md) for route data, server responses, language alternatives and the static build.
