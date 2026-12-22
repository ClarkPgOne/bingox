import { afterEach, expect, it, vi } from 'vitest'
import { flushSync, mount, onCleanup, signal } from 'bingox'
import { queryParam } from 'bingox/forms'
import {
  createRouter,
  matchRoute,
  type RouteTree,
  type Router,
  type RouteProps,
} from '@bingox/router'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose()
  history.replaceState(null, '', '/')
})

it('matches nested requests without mounting, keeps params local and chooses a scoped fallback', () => {
  const header = vi.fn(() => null)
  const child = vi.fn(() => null)
  const tree: RouteTree = {
    '/': {
      layout: header,
      children: {
        '': () => 'index',
        'teams/:team': {
          layout: header,
          children: {
            ':item': child,
            new: () => 'new',
            '': () => 'team',
            '*': () => 'missing team page',
          },
        },
        '*': () => 'missing',
      },
    },
  }
  vi.stubGlobal('window', undefined)
  vi.stubGlobal('location', undefined)
  try {
    const match = matchRoute(tree, '/teams/red%20fox/id%2F1?x=2')
    expect(match.layouts).toEqual([
      { pattern: '/', path: '/', layout: header },
      { pattern: '/teams/:team', path: '/teams/red%20fox', layout: header },
    ])
    expect(match.page).toBe(child)
    expect(match.params).toEqual({ team: 'red fox', item: 'id/1' })
    expect(match.query.get('x')).toBe('2')
    match.params.item = 'mutated'
    expect(matchRoute(tree, match.url).params.item).toBe('id/1')
    expect(matchRoute(tree, '/teams/a/new').pattern).toBe('/teams/:team/new')
    expect(matchRoute(tree, '/teams/a').pattern).toBe('/teams/:team')
    expect(matchRoute(tree, '/teams/a/missing/page').pattern).toBe('/teams/:team/*')
    expect(matchRoute(tree, '/teams/a/%ZZ').pattern).toBe('/teams/:team/*')
    expect(matchRoute(tree, '/teams/%ZZ/id').pattern).toBe('*')
    expect(matchRoute(tree, '/').pattern).toBe('/')
    expect(child).not.toHaveBeenCalled()
    expect(header).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps parent state across sibling navigation and disposes only the replaced scopes', async () => {
  history.replaceState(null, '', '/shop/teams/a?tab=home')
  const host = document.createElement('div')
  let router!: Router
  const disposed: string[] = []
  const tree: RouteTree = {
    '/teams': {
      layout(props) {
        onCleanup(() => disposed.push('teams'))
        const clicks = signal(0)
        return (
          <main>
            <button onClick={() => clicks.value++}>{clicks.value}</button>
            <strong>
              {props.params.team} · {props.query.get('tab')}
            </strong>
            {props.children}
          </main>
        )
      },
      children: {
        ':team': {
          layout({ children, params }) {
            onCleanup(() => disposed.push('team ' + params.team))
            return (
              <section>
                <input />
                {children}
              </section>
            )
          },
          children: {
            '': () => {
              onCleanup(() => disposed.push('index'))
              return <h2>Home</h2>
            },
            'item/:id': ({ params }) => {
              onCleanup(() => disposed.push('item ' + params.id))
              return <p>{params.id}</p>
            },
          },
        },
      },
    },
    '/logout': () => 'Signed out',
  }
  const dispose = mount(() => {
    router = createRouter(tree, {
      mode: 'history',
      base: '/shop',
      beforeEach(to) {
        if (to.path === '/teams/locked') return Promise.resolve(false)
      },
    })
    return <router.View />
  }, host)
  cleanups.push(dispose)
  const button = host.querySelector('button')!
  const input = host.querySelector('input')!
  expect(host.querySelector('h2')!.textContent).toBe('Home')
  button.click()
  input.value = 'draft'
  router.navigate('/teams/a/item/1?tab=stock')
  flushSync()
  expect(host.querySelector('button')).toBe(button)
  expect(button.textContent).toBe('1')
  expect(host.querySelector('input')).toBe(input)
  expect(input.value).toBe('draft')
  expect(host.querySelector('strong')!.textContent).toBe('a · stock')
  expect(host.querySelector('p')!.textContent).toBe('1')
  expect(disposed).toEqual(['index'])
  await expect(router.navigate('/teams/locked')).resolves.toBe(false)
  expect(host.querySelector('input')).toBe(input)
  expect(disposed).toEqual(['index'])
  router.navigate('/teams/b/item/7?tab=details')
  flushSync()
  expect(host.querySelector('input')).not.toBe(input)
  expect(host.querySelector('button')).toBe(button)
  expect(host.querySelector('strong')!.textContent).toBe('b · details')
  expect(host.querySelector('p')!.textContent).toBe('7')
  expect(disposed).toEqual(['index', 'item 1', 'team a'])
  router.navigate('/logout')
  flushSync()
  expect(host.textContent).toBe('Signed out')
  expect(disposed).toEqual(['index', 'item 1', 'team a', 'item 7', 'team b', 'teams'])
  dispose()
  expect(host.childNodes).toHaveLength(0)
})

it('supports nested hash outlets and updates retained query readers in a single flush', () => {
  history.replaceState(null, '', '#/panel')
  const host = document.createElement('div')
  let router!: Router
  const changes = vi.fn()
  const dispose = mount(() => {
    router = createRouter({
      '/panel': {
        layout: (props) => (
          <section>
            <strong>{props.query.get('page')}</strong>
            {props.children}
          </section>
        ),
        children: {
          '': () => 'start',
          ':name': (props) => {
            onCleanup(changes)
            return (
              <span>
                {props.params.name} {props.query.get('page')}
              </span>
            )
          },
        },
      },
    })
    return <router.View />
  }, host)
  cleanups.push(dispose)
  const shell = host.querySelector('section')
  expect(host.textContent).toBe('start')
  router.navigate('/panel/one?page=5', true)
  flushSync()
  expect(host.querySelector('span')!.textContent).toBe('one 5')
  router.navigate('/panel/one?page=6', true)
  flushSync()
  expect(host.querySelector('section')).toBe(shell)
  expect(host.querySelector('span')!.textContent).toBe('one 6')
  expect(host.querySelector('strong')!.textContent).toBe('6')
  expect(changes).toHaveBeenCalledTimes(1)
  dispose()
  expect(changes).toHaveBeenCalledTimes(2)
})

it('rejects circular trees, ambiguous patterns and duplicate nested parameter names', () => {
  const layout = () => null
  const tree: RouteTree = {}
  tree['/panel'] = { layout, children: tree }
  expect(() => matchRoute(tree, '/')).toThrow(/circular/)
  const panel = { layout, children: { detail: layout } }
  expect(() => matchRoute({ '/panel': panel, '/panel/detail': layout }, '/')).toThrow(
    /duplicate route/,
  )
  expect(() => matchRoute({ '/panel/:id': { layout, children: { ':id': layout } } }, '/')).toThrow(
    /duplicate route parameter/,
  )
  expect(() => matchRoute({ '/panel': { layout, children: { '//other': layout } } }, '/')).toThrow(
    /invalid route pattern/,
  )
})

it('skips a queued page when a second navigation removes its parent before the flush', () => {
  history.replaceState(null, '', '/settings')
  const host = document.createElement('div')
  const setup = vi.fn(() => 'draft')
  let router!: Router
  cleanups.push(
    mount(() => {
      router = createRouter(
        {
          '/settings': {
            layout: ({ children }) => <div>{children}</div>,
            children: { '': () => 'Home', edit: setup },
          },
          '/done': () => 'Done',
        },
        { mode: 'history' },
      )
      return <router.View />
    }, host),
  )
  router.navigate('/settings/edit')
  router.navigate('/done')
  flushSync()
  expect(host.textContent).toBe('Done')
  expect(setup).not.toHaveBeenCalled()
})

it('rejects duplicate parameters inside the first layout prefix before matching its index', () => {
  const layout = () => null
  const tree: RouteTree = { '/teams/:id/projects/:id': { layout, children: { '': layout } } }
  expect(() => matchRoute(tree, '/teams/a/projects/b')).toThrow(/duplicate route parameter/)
})
it.each(['history', 'hash'] as const)(
  'keeps query models and retained route views in sync in %s mode',
  (mode) => {
    const prefix = mode === 'hash' ? '/#' : '/shop'
    history.replaceState(null, '', prefix + '/list?q=start')
    const host = document.createElement('div')
    document.body.append(host)
    let router!: Router
    function Search(props: RouteProps) {
      let term = queryParam('q', '', { mode })
      return (
        <section>
          <input bind:value={term} />
          <output>{props.query.get('q')}</output>
        </section>
      )
    }
    const stop = mount(() => {
      const model = queryParam.cell<string>('q', '', { mode })
      router = createRouter(
        {
          '/': {
            layout: (props) => (
              <main>
                <b>{props.query.get('q')}</b>
                {props.children}
              </main>
            ),
            children: { list: Search, other: Search },
          },
        },
        { mode, base: mode === 'history' ? '/shop' : '/' },
      )
      return (
        <div>
          <i>{model.value}</i>
          <router.View />
        </div>
      )
    }, host)
    cleanups.push(() => {
      stop()
      host.remove()
    })
    router.navigate('/other?q=next', true)
    flushSync()
    expect(host.querySelector('i')!.textContent).toBe('next')
    const input = host.querySelector('input')!
    input.focus()
    input.value = 'a & b'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    flushSync()
    expect(router.url).toBe('/other?q=a+%26+b')
    expect(host.querySelector('b')!.textContent).toBe('a & b')
    expect(host.querySelector('output')!.textContent).toBe('a & b')
    expect(document.activeElement).toBe(input)
    stop()
    history.replaceState(null, '', prefix + '/list?q=later')
    window.dispatchEvent(new Event('bingox:query'))
    expect(router.url).toBe('/other?q=a+%26+b')
  },
)

it('restores all query models after a guard cancels a field change', async () => {
  history.replaceState({ token: 42 }, '', '/list?q=kept')
  const host = document.createElement('div')
  let router!: Router
  const field = () => queryParam.cell<string>('q', '')
  let first!: ReturnType<typeof field>, second!: ReturnType<typeof field>
  const stop = mount(() => {
    first = field()
    router = createRouter(
      { '/list': () => 'List' },
      {
        mode: 'history',
        beforeEach(to) {
          if (to.query.get('q') === 'blocked') return Promise.resolve(false)
          return true
        },
      },
    )
    second = field()
    return <router.View />
  }, host)
  cleanups.push(stop)
  first.value = 'blocked'
  expect(await router.ready).toBe(false)
  expect(first.value).toBe('kept')
  expect(second.value).toBe('kept')
  expect(location.search).toBe('?q=kept')
  expect(history.state).toEqual({ token: 42 })
})

it('rejects repeated names and unnamed parameters in flat route definitions', () => {
  for (const path of ['/teams/:id/users/:id', '/items/:']) {
    expect(() => matchRoute({ [path]: () => null }, '/')).toThrow(/parameter/)
  }
})
it('restores the input value after a synchronous guard rejects a query edit', () => {
  history.replaceState(null, '', '/list?q=kept')
  function Editor() {
    let term = queryParam('q', '')
    return <input bind:value={term} />
  }
  const host = document.createElement('div')
  const stop = mount(() => {
    const router = createRouter(
      { '/list': Editor },
      {
        mode: 'history',
        beforeEach: (to) => to.query.get('q') !== 'blocked',
      },
    )
    return <router.View />
  }, host)
  cleanups.push(stop)
  const input = host.querySelector('input')!
  input.value = 'blocked'
  input.dispatchEvent(new Event('input'))
  flushSync()
  expect(location.search).toBe('?q=kept')
  expect(host.querySelector('input')).toBe(input)
  expect(input.value).toBe('kept')
})

it('restores an opt-in focused control after browser traversal', async () => {
  history.replaceState(null, '', '/shop/first')
  const host = document.createElement('div')
  document.body.append(host)
  let router!: Router
  const stop = mount(() => {
    router = createRouter(
      {
        '/first': () => <input id="first-field" value="hello" />,
        '/second': () => <p>Second</p>,
      },
      { mode: 'history', base: '/shop', restoreState: { focus: true } },
    )
    return <router.View />
  }, host)
  cleanups.push(() => {
    stop()
    host.remove()
  })
  const first = host.querySelector<HTMLInputElement>('#first-field')!
  first.focus()
  first.setSelectionRange(1, 4)
  expect(router.navigate('/second')).toBe(true)
  flushSync()
  const popped = new Promise<void>((resolve) =>
    window.addEventListener('popstate', () => resolve(), { once: true }),
  )
  history.go(-1)
  await popped
  await expect(router.ready).resolves.toBe(true)
  flushSync()
  await Promise.resolve()
  await vi.waitFor(() => expect(document.activeElement?.id).toBe('first-field'))
  expect((document.activeElement as HTMLInputElement).selectionStart).toBe(1)
  expect((document.activeElement as HTMLInputElement).selectionEnd).toBe(4)
})
