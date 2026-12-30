import { effect, lazy, mount } from 'bingox'
import { createRouter } from '@bingox/router'
import { createStore } from '@bingox/store'
import { Examples } from './Examples'
import { Benchmarks } from './Benchmarks'
import { Guide } from './Guide'
import { Copy, Icon } from './ui'
import './style.css'

declare const __BINGO_VERSION__: string

const links = [
  ['/', 'Examples'],
  ['/bench', 'Benchmarks'],
  ['/guide', 'Guide'],
  ['/admin', 'Admin'],
]
const Admin = lazy<{ params: Record<string, string>; query: URLSearchParams }>(
  () => import('./admin/Admin'),
  {
    fallback: () => (
      <main class="container intro" role="status">
        Loading store…
      </main>
    ),
    error: () => (
      <main class="container intro" role="alert">
        Store unavailable. <button onClick={() => location.reload()}>Reload</button>
      </main>
    ),
  },
)
function App() {
  const router = createRouter({
    '/': Examples,
    '/bench': Benchmarks,
    '/guide': Guide,
    '/admin': Admin,
    '/admin/:section': Admin,
    '*': () => (
      <main class="container intro">
        <h1>Page not found</h1>
        <a href="#/">Back to examples</a>
      </main>
    ),
  })
  const active = () => (router.path.startsWith('/admin/') ? '/admin' : router.path)
  const { state, patch } = createStore({ dark: localStorage.getItem('bingo-theme') === 'dark' })
  effect(() => {
    document.documentElement.dataset.theme = state.dark ? 'dark' : 'light'
    localStorage.setItem('bingo-theme', state.dark ? 'dark' : 'light')
  })
  effect(() => {
    document.title = 'BingoX · ' + (links.find(([path]) => path === active())?.[1] ?? '404')
  })
  return (
    <>
      <header class="header">
        <div class="container navbar">
          <a href="#/" class="brand">
            <img
              width="33"
              height="33"
              src={state.dark ? './bingox-inverse.svg' : './bingox.svg'}
              alt=""
            />
            BingoX<span>v{__BINGO_VERSION__}</span>
          </a>
          <nav>
            {links.map(([path, label]) => (
              <a href={'#' + path} aria-current={active() === path ? 'page' : null}>
                {label}
              </a>
            ))}
          </nav>
          <div class="actions">
            <button
              class="icon-button"
              aria-label={state.dark ? 'Switch to light mode' : 'Switch to dark mode'}
              title="Toggle theme"
              onClick={() => patch({ dark: !state.dark })}
            >
              <Icon name={state.dark ? 'sun' : 'moon'} size={19} />
            </button>
            <Copy text="npm run dev" title="Copy start command" label="npm run dev" />
          </div>
        </div>
      </header>
      <router.View />
    </>
  )
}
mount(App, '#app')
