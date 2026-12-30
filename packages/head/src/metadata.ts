export interface PageHead {
  title: string
  description?: string
  canonical?: string
  robots?: string
  lang?: string
  alternates?: Readonly<Record<string, string>>
  openGraph?: {
    type?: string
    title?: string
    description?: string
    image?: string
    imageAlt?: string
    siteName?: string
    locale?: string
  }
  twitter?: {
    card?: 'summary' | 'summary_large_image'
    site?: string
    title?: string
    description?: string
    image?: string
  }
  jsonLd?: object
}

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

/** Text and quoted attribute values, including the XML sitemap. */
export function escapeHtml(text: string) {
  return text.replace(/[&<>"']/g, (char) => entities[char])
}

export function absoluteUrl(value: string, base?: string) {
  const url = new URL(value, base)
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.href.includes('#')
  )
    throw new Error('BingoX head: expected an HTTP(S) URL without credentials or fragment')
  return url.href
}

/** Produce the same metadata for a static page, a server response and client navigation. */
export function renderHead(head: PageHead): string {
  if (!head.title.trim()) throw new Error('BingoX head: missing page title')
  const tags = ['<title>' + escapeHtml(head.title) + '</title>']
  function meta(name: string, content?: string) {
    if (!content) return
    const key = name.startsWith('og:') ? 'property' : 'name'
    tags.push('<meta ' + key + '="' + name + '" content="' + escapeHtml(content) + '">')
  }
  meta('description', head.description)
  meta('robots', head.robots)
  const canonical = head.canonical ? absoluteUrl(head.canonical) : undefined
  if (canonical) tags.push('<link rel="canonical" href="' + escapeHtml(canonical) + '">')
  for (const [lang, url] of Object.entries(head.alternates ?? {})) {
    tags.push(
      '<link rel="alternate" hreflang="' +
        escapeHtml(lang) +
        '" href="' +
        escapeHtml(absoluteUrl(url)) +
        '">',
    )
  }
  const og = head.openGraph
  const image = (url?: string) => (url ? absoluteUrl(url, canonical) : undefined)
  if (og) {
    meta('og:title', og.title ?? head.title)
    meta('og:description', og.description ?? head.description)
    meta('og:type', og.type ?? 'website')
    meta('og:url', canonical)
    meta('og:site_name', og.siteName)
    meta('og:locale', og.locale)
    meta('og:image', image(og.image))
    if (og.image) meta('og:image:alt', og.imageAlt)
  }
  const twitter = head.twitter
  if (twitter) {
    meta('twitter:card', twitter.card ?? 'summary')
    meta('twitter:site', twitter.site)
    meta('twitter:title', twitter.title ?? og?.title ?? head.title)
    meta('twitter:description', twitter.description ?? og?.description ?? head.description)
    meta('twitter:image', image(twitter.image ?? og?.image))
  }
  if (head.jsonLd) {
    const json = JSON.stringify(head.jsonLd).replace(/</g, '\\u003c')
    tags.push('<script type="application/ld+json" data-bx-head>' + json + '</script>')
  }
  return tags.join('\n')
}

/** Resolve metadata from a matched @bingox/router pattern, including its loader data. */
export function routeHead<M extends { pattern: string | null }>(
  match: M,
  pages: Readonly<Record<string, PageHead | ((route: M) => PageHead)>>,
  fallback: PageHead = { title: 'Page not found', robots: 'noindex' },
): PageHead {
  const pattern = match.pattern
  if (pattern === null || !Object.hasOwn(pages, pattern)) return fallback
  const entry = pages[pattern]
  return typeof entry === 'function' ? entry(match) : entry
}
