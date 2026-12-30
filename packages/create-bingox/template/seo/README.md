# Field guide

A small BingoX site with static article pages and an interactive save button. The articles and navigation are available with JavaScript disabled.

## Develop

Use Node.js 22.18 or later. Keep the local packages in `vendor/` with the project.

```sh
npm install
npm run dev
```

Open the local URL that Vite prints. Edit `src/pages.ts` to add articles. Each record supplies a unique directory path, title and summary. Edit `src/main.tsx` to change the save button.

## Build and preview

Set `SITE_URL` to the public origin of your site, including the trailing slash. Replace the example domain before deployment.

```sh
SITE_URL=https://example.org/ npm run build
npm run preview
```

Visit `/trails/` directly and check the title, canonical URL and article text in the page source. Confirm that `/sitemap.xml` lists each public page and `/robots.txt` points to the sitemap.

Serve the contents of `dist/` at the domain root. Serve each directory's own index file and return HTTP 404 for missing pages.
