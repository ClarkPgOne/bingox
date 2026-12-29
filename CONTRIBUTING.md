# Contributing to BingoX

BingoX is a public project under the MIT License. To report a suspected vulnerability, follow [SECURITY.md](SECURITY.md) before posting details publicly.

## Propose a change

1. Fork [ClarkPgOne/bingox](https://github.com/ClarkPgOne/bingox), clone your fork and create a branch from `main`.
2. Keep the change focused. Use English for code comments, examples and documentation. For a bug fix, include a test that reproduces the problem when practical.
3. Push the branch to your fork and open a pull request against `ClarkPgOne/bingox` on `main`. Describe the change and how you verified it.

External contributors submit changes through forks and do not receive write access to the upstream repository. The owner, [@ClarkPgOne](https://github.com/ClarkPgOne), reviews pull requests and merges accepted changes.

## README language

Write every BingoX README entirely in English. This requirement applies to all existing projects and to new projects from their first commit. It covers packages, example projects, starter templates and the READMEs they generate.

Before submitting a change, check that all new and edited READMEs use English for headings, prose, tables, image descriptions and code comments. Put translations in separate documentation or on the multilingual website.

## Verify your work

Use Node.js 22.18 or newer. From the repository root, install the workspace dependencies and test browsers.

```sh
npx pnpm@11.25.0 install --frozen-lockfile
npx pnpm@11.25.0 exec playwright install chromium firefox webkit
```

For quick feedback, run `npm run typecheck`, `npm test` or `npm run size` separately. CI also runs on pull requests targeting `main` and pushes to `main` or `codex/dev`. Use `npm run test:regressions` to verify the component update paths on all three engines.

- `npm run check` covers types, automated tests, memory retention, core size, archived benchmark data and playground interactions.
- `npm run test:delivery` builds the distribution and checks the installer, generated application, documentation site, editor snippets, static pages, forms, routing, hot updates and server rendering.

CI also runs [UI and order compatibility](docs/large-projects.md#compatibility-with-ui-and-admin) with the pinned public UI checkout. Maintainers run `npm run test:ecosystem` with both trusted sibling projects before release. The standalone suite works without them.

When a base revision is available, CI also compares production builds in Chromium, Firefox and WebKit. For a performance change, follow the [paired benchmark guide](docs/performance-checks.md) and include the workload, environment and before-and-after measurements in your pull request.

List the commands you ran and their results. Mention any relevant checks you skipped and why. The [README](README.md#development-and-verification) lists additional checks for individual features.
