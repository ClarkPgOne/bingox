import { defineConfig } from 'vite'
import bingox from '@bingox/vite-plugin'
import { prerender } from '@bingox/head'
import { pages } from './src/pages'

const origin = process.env.SITE_URL ?? 'https://example.com/'
export default defineConfig({
  appType: 'mpa',
  plugins: [
    bingox(),
    {
      name: 'field-guide-pages',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          const path = req.url?.split('?')[0]
          if (pages.some((page) => page.path === path)) req.url = '/index.html'
          next()
        })
      },
      enforce: 'post',
      transformIndexHtml(html, context) {
        if (!context.server) return html
        const files = prerender(html, origin, pages)
        const path = (context.originalUrl ?? '/').split('?')[0]
        return files.get(path.slice(1) + 'index.html') ?? files.get('index.html')!
      },
      generateBundle(_, bundle) {
        const entry = bundle['index.html']
        if (entry?.type !== 'asset') this.error('Missing index.html')
        const files = prerender(String(entry.source), origin, pages)
        for (const [fileName, source] of files) {
          if (fileName === 'index.html') entry.source = source
          else this.emitFile({ type: 'asset', fileName, source })
        }
      },
    },
  ],
})
