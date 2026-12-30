import { expect, it } from 'vitest'
import { createRoot, signal, nextTick } from 'bingox'
import { renderToString } from 'bingox/server'
import { matchRoute } from '@bingox/router'
import {
  createHead,
  useHead,
  routeHead,
  renderHead,
  pageResponse,
  redirect,
  prerender,
  sitemap,
  renderDocument,
} from '@bingox/head'

const shell = '<html lang="en"><head><!--bx-head--></head><body><!--bx-content--></body></html>'
const base = 'https://example.com/'

it('serializes one escaped metadata set and keeps JSON-LD inert', () => {
  const text = 'A < B & "</script><img src=x>'
  const html = renderHead({
    title: text,
    description: text,
    canonical: base + '?q=1&r=2',
    alternates: { en: base, 'fr-CA': base + 'fr/' },
    openGraph: { image: '/cover.png' },
    twitter: { card: 'summary_large_image' },
    jsonLd: { name: text },
  })
  const doc = new DOMParser().parseFromString(html, 'text/html')
  expect(doc.title).toBe(text)
  expect(doc.querySelector('img')).toBeNull()
  expect(doc.querySelectorAll('script')).toHaveLength(1)
  expect(JSON.parse(doc.querySelector('script')!.textContent!)).toEqual({ name: text })
  expect(doc.querySelector('meta[name=description]')?.getAttribute('content')).toBe(text)
  expect(doc.querySelectorAll('[hreflang]')).toHaveLength(2)
  expect(doc.querySelector('meta[name="twitter:image"]')?.getAttribute('content')).toBe(
    base + 'cover.png',
  )
  expect(() => renderHead({ title: 'x', canonical: 'javascript:1' })).toThrow()
  expect(() => renderHead({ title: 'x', canonical: base + '#/x' })).toThrow()
})

it('collects server metadata per render without touching the browser document', () => {
  const title = document.title
  const render = (name: string) => {
    const head = createHead()
    const body = renderToString(() => {
      head.provide()
      useHead(() => ({ title: name }))
      return name
    })
    return { head, body }
  }
  const first = render('A')
  const second = render('B')
  expect(first.head.render()).toBe('<title>A</title>')
  expect(second.head.value).toEqual({ title: second.body })
  expect(document.title).toBe(title)
})

it('reacts to navigation, removes stale tags and restores the enclosing document on disposal', async () => {
  const original = document.title
  const path = signal('first')
  const stop = createRoot((dispose) => {
    useHead(() => ({
      title: path.value,
      canonical: base + path.value,
      jsonLd: path.value === 'first' ? { name: 'First' } : undefined,
    }))
    return dispose
  })
  expect(document.querySelector('script[data-bx-head]')).toBeTruthy()
  const pop = createRoot((dispose) => {
    useHead({ title: 'Detail' })
    return dispose
  }, true)
  path.value = 'second'
  await nextTick()
  expect(document.title).toBe('Detail')
  pop()
  expect(document.title).toBe('second')
  expect(document.querySelector('script[data-bx-head]')).toBeNull()
  expect(document.querySelectorAll('link[rel=canonical]')).toHaveLength(1)
  expect(document.querySelector('link[rel=canonical]')?.getAttribute('href')).toBe(base + 'second')
  stop()
  expect(document.title).toBe(original)
  expect(document.querySelector('link[rel=canonical]')).toBeNull()
})

it('uses matched patterns and route parameters to select the page head', () => {
  const routes = { '/items/:slug': () => 'Item' }
  const match = matchRoute(routes, '/items/ink')
  const result = routeHead(match, { '/items/:slug': ({ params }) => ({ title: params.slug }) })
  expect(result.title).toBe('ink')
  expect(routeHead(matchRoute(routes, '/missing'), {}).robots).toBe('noindex')
})

it('emits directory pages, excludes aliases and noindex routes, and validates output paths', () => {
  const page = { path: '/', head: { title: 'Home' }, body: '<h1>Home</h1>' }
  const site = prerender(shell, base, [
    page,
    { ...page, path: '/ink/', head: { title: 'Ink', lang: 'fr' } },
    { ...page, path: '/alias/', head: { title: 'Alias', canonical: base } },
    { ...page, path: '/draft/', head: { title: 'Draft', robots: 'noindex, follow' } },
  ])
  expect(site.get('ink/index.html')).toContain('<html lang="fr">')
  expect(site.get('ink/index.html')).toContain('href="https://example.com/ink/"')
  expect(site.get('robots.txt')).toContain('Sitemap: ' + base + 'sitemap.xml')
  expect(site.get('sitemap.xml')).toBe(sitemap([base, base + 'ink/']))
  expect(sitemap([base + '?q=1&r=2'])).toContain('q=1&amp;r=2')
  expect(() => prerender(shell, base, [page, page])).toThrow()
  for (const path of ['/../', '//', '/%2e%2e/', '/x?y/'])
    expect(() => prerender(shell, base, [{ ...page, path }])).toThrow()
})

it('sends real HTTP statuses and noindex on missing pages', async () => {
  const missing = pageResponse(shell, { title: 'Missing' }, 'Missing', 404)
  expect(missing.status).toBe(404)
  expect(await missing.text()).toContain('name="robots" content="noindex"')
  expect(redirect(base).status).toBe(308)
  expect(redirect(base, 301).headers.get('Location')).toBe(base)
})

it('retains Vite assets and inserts literal body content in exactly one slot', () => {
  const markup = '<p>$& <!--bx-head--></p>'
  const template = shell.replace('<head>', '<head><link rel="stylesheet" href="/site.css">')
  const html = renderDocument(template, { title: 'A & B', lang: 'fr-CA' }, markup)
  expect(html).toContain('<html lang="fr-CA">')
  expect(html).toContain('<link rel="stylesheet" href="/site.css"><title>A &amp; B</title>')
  expect(html).toContain('<body>' + markup + '</body>')
  expect(() => renderDocument(shell + shell, { title: 'A' }, '')).toThrow()
  expect(() => renderDocument('<html></html>', { title: 'A' }, '')).toThrow()
})

it('restores the static document metadata and preserves unrelated tags on unmount', () => {
  const lang = document.documentElement.getAttribute('lang')
  const initial = document.createElement('meta')
  initial.name = 'description'
  initial.content = 'Static'
  const icon = document.createElement('link')
  icon.rel = 'icon'
  document.head.append(initial, icon)
  const stop = createRoot((dispose) => {
    useHead({ title: 'Guide', description: 'Updated', lang: 'fr' })
    return dispose
  })
  expect(document.head.querySelectorAll('meta[name=description]')).toHaveLength(1)
  expect(document.documentElement.lang).toBe('fr')
  expect(icon.isConnected).toBe(true)
  stop()
  expect(document.documentElement.getAttribute('lang')).toBe(lang)
  expect(document.head.querySelector('meta[name=description]')).toBe(initial)
  initial.remove()
  icon.remove()
})
