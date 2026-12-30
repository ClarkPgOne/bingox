import { escapeHtml, type Page } from '@bingox/head'

const articles = [
  ['/', 'Field guide', 'Browse short guides to trails, plants and wildlife.'],
  [
    '/trails/',
    'Forest trails',
    'Follow the blue trail from the lake to the ridge. Allow two hours for the loop.',
  ],
] as const

const links = articles
  .map(([path, title]) => '<a href="' + path + '">' + escapeHtml(title) + '</a>')
  .join(' · ')

export const pages: Page[] = articles.map(([path, title, description]) => ({
  path,
  head: { title, lang: 'en', description, openGraph: {}, twitter: {} },
  body:
    '<main><nav>' +
    links +
    '</nav><h1>' +
    escapeHtml(title) +
    '</h1><p>' +
    escapeHtml(description) +
    '</p><div id="actions"></div></main>',
}))
