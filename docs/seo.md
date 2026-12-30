# Search metadata and static pages

Use the optional `@bingox/head` workspace package for a public site. The development CLI includes a local copy in the SEO starter. The core runtime, default starter and large starter have no dependency on it.

## Build a small site

From a checkout with the workspace dependencies installed, run the following commands.

```sh
npm run create:app -- ../field-guide --template seo
cd ../field-guide
npm install
npm run dev
```

Edit `src/pages.ts` to add a record with a path, title and description. The starter generates a readable HTML document per record and mounts only the interactive save button. For production, set the public origin and build from the new directory.

```sh
SITE_URL=https://example.org/ npm run build
npm run preview
```

Check `/trails/`, `/sitemap.xml` and `/robots.txt` before publishing. Replace the example domain with your production origin. Serve the contents of `dist/` from the domain root. Resolve each directory to its own `index.html` and return HTTP 404 for missing documents. Preserve the query string when redirecting slashless aliases to their directory URLs.

## Describe each route once

Use normal links and the router's History mode for public documents. Set a canonical URL for each language. Alternate URLs should include the current language as well as its translations. Keep tracking parameters, temporary filters and example selection out of the canonical URL.

```ts
import { matchRoute } from '@bingox/router'
import { routeHead, type PageHead } from '@bingox/head'

const routes = { '/articles/:slug': () => 'Article' }
export function metadata(pathname: string): PageHead {
  return routeHead(matchRoute(routes, pathname), {
    '/articles/:slug': ({ params }) => {
      const url = 'https://example.org/articles/' + encodeURIComponent(params.slug) + '/'
      return {
        title: params.slug + ' · Field guide',
        description: 'Read field notes on ' + params.slug + '.',
        lang: 'en',
        canonical: url,
        openGraph: { type: 'article', siteName: 'Field guide', image: '/cover.png' },
        twitter: { card: 'summary_large_image' },
        jsonLd: { '@context': 'https://schema.org', '@type': 'Article', url },
      }
    },
  })
}
```

The callback receives the complete route match, including loaded data when present. Validate that the record exists before returning a successful response. An unmatched pattern defaults to an unindexable page. To follow client navigation, call `useHead(() => metadata(path.value))` during component setup with a reactive path. The latest active declaration owns the managed tags until disposal. The previous declaration or original document metadata is restored on cleanup.

## Render the first response

Use a fresh collector per server request. Provide it inside the render root, before components call `useHead`. For a stream that sends the head first, resolve the route and metadata before starting the stream.

```ts
import { renderToString } from 'bingox/server'
import { createHead, pageResponse, useHead, type PageHead } from '@bingox/head'

const shell = '<!doctype html><html><head><meta charset="utf-8"><!--bx-head--></head>' +
  '<body><main><!--bx-content--></main></body></html>'

export function respond(page?: PageHead) {
  const head = createHead()
  const body = renderToString(() => {
    head.provide()
    useHead(page ?? { title: 'Page not found' })
    return page?.title ?? 'Page not found'
  })
  return pageResponse(shell, head.value!, body, page ? 200 : 404)
}
```

`pageResponse` sets the HTML content type and adds `noindex` on a 404. For a permanent move, return `redirect('https://example.org/new/', 308)` or choose 301. An application can also insert `head.render()` into its own template.

## Generate routes from data

```ts
import { escapeHtml, prerender } from '@bingox/head'

const articles = [{ slug: 'lakes', title: 'Lakes' }]
const files = prerender(shell, 'https://example.org/', articles.map(article => ({
  path: '/articles/' + article.slug + '/',
  head: { title: article.title, lang: 'en' },
  body: '<h1>' + escapeHtml(article.title) + '</h1>',
})))
```

The returned map contains relative filenames and UTF-8 text. Write them under the output directory or emit assets as in the [Vite starter](../packages/create-bingox/template/seo/vite.config.ts). The template must contain one `<!--bx-head-->` followed by one `<!--bx-content-->`. Body markup is trusted HTML. Render untrusted text through the framework or escape it before insertion. Use directory paths starting and ending with a slash. The generator rejects duplicate output paths, excludes aliases and unindexable pages from the sitemap, and emits a robots file with an absolute sitemap URL. When hosting under a subdirectory, publish the robots rules at the origin root and adapt your asset paths.
