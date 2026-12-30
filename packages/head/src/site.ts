import { absoluteUrl, escapeHtml, renderHead, type PageHead } from './metadata.js'

export interface Page {
  /** Site-relative directory URL, e.g. /catalog/green/. */
  path: string
  head: PageHead
  /** Trusted rendered HTML, e.g. from renderToString. */
  body: string
}

export function renderDocument(template: string, head: PageHead, body: string) {
  const slots = /<!--bx-(head|content)-->/g
  const markers = template.match(slots)
  if (markers?.join() !== '<!--bx-head-->,<!--bx-content-->')
    throw new Error('BingoX head: expected one head slot before one content slot')
  if (head.lang) {
    const lang = escapeHtml(head.lang)
    template = template.replace(
      /<html\b[^>]*>/i,
      (tag) =>
        tag.replace(/\s+lang\s*=\s*("[^"]*"|'[^']*')/i, '').slice(0, -1) + ' lang="' + lang + '">',
    )
  }
  return template.replace(slots, (_, slot) => (slot === 'head' ? renderHead(head) : body))
}

export function sitemap(urls: Iterable<string>) {
  const entries = new Set(Array.from(urls, (url) => absoluteUrl(url)))
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...Array.from(entries, (url) => '  <url><loc>' + escapeHtml(url) + '</loc></url>'),
    '</urlset>',
    '',
  ].join('\n')
}

export function robotsTxt(sitemapUrl: string) {
  return 'User-agent: *\nAllow: /\n\nSitemap: ' + absoluteUrl(sitemapUrl) + '\n'
}

/** Expand application data into files without depending on Node, a bundler or a hosting provider. */
export function prerender(template: string, base: string, pages: Iterable<Page>) {
  const site = new URL(absoluteUrl(base))
  if (site.href.includes('?') || !site.pathname.endsWith('/'))
    throw new Error('BingoX head: invalid site base')
  const files = new Map<string, string>()
  const urls: string[] = []
  for (const { path, head, body } of pages) {
    if (!/^\/(?:[\p{L}\p{N}_~-][\p{L}\p{N}._~-]*\/)*$/u.test(path))
      throw new Error('BingoX head: invalid directory URL ' + path)
    const file = path.slice(1) + 'index.html'
    if (files.has(file)) throw new Error('BingoX head: duplicate page ' + path)
    const url = new URL(path.slice(1), site).href
    const canonical = head.canonical ? absoluteUrl(head.canonical) : url
    files.set(file, renderDocument(template, { ...head, canonical }, body))
    if (url === canonical && !/\b(noindex|none)\b/i.test(head.robots ?? '')) urls.push(url)
  }
  files.set('sitemap.xml', sitemap(urls))
  files.set('robots.txt', robotsTxt(new URL('sitemap.xml', site).href))
  return files
}

/** Send a real status with server-rendered content, including an unindexable error document. */
export function pageResponse(
  template: string,
  head: PageHead,
  body: string,
  status: 200 | 404 = 200,
) {
  const metadata = status === 404 ? { ...head, robots: 'noindex' } : head
  return new Response(renderDocument(template, metadata, body), {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })
}

export function redirect(url: string, status: 301 | 308 = 308) {
  return Response.redirect(absoluteUrl(url), status)
}
