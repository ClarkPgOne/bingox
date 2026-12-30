import { computed, For, mount, signal } from 'bingox'
import { createFeed, type Entry } from './feed'
import './panel.css'

const labels = { all: 'All', state: 'State', computed: 'Computed', dom: 'DOM' }
const filters = ['all', 'state', 'computed', 'dom'] as const
const paths = {
  pause: 'M8 5v14m8-14v14',
  resume: 'M6 4l13 8-13 8z',
  clear: 'M4 7h16m-11 0V4h6v3m-9 0 1 13h10l1-13m-8 4v5m4-5v5',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
}

function Icon(props: { name: keyof typeof paths }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d={paths[props.name]} />
    </svg>
  )
}

type Feed = ReturnType<typeof createFeed>

function label(scope: string, id?: number) {
  return (scope || 'Unnamed') + (id ? ' #' + id : '')
}

function connections(feed: Feed) {
  const rows = computed(() => {
    const recent = new Map<number, { count: number; latest: string }>()
    for (const event of feed.entries.value) {
      if (!event.rootId) continue
      const group = recent.get(event.rootId)
      if (group) group.count++
      else recent.set(event.rootId, { count: 1, latest: event.name })
    }
    return feed.roots.value.map(({ id, scope }) => ({
      id,
      name: label(scope, id),
      count: recent.get(id)?.count ?? 0,
      latest: recent.get(id)?.latest ?? 'No recent updates',
    }))
  })
  const count = computed(
    () =>
      (rows.value.length < feed.totalRoots.value ? rows.value.length + ' of ' : '') +
      feed.totalRoots.value,
  )
  return (
    <aside class="connections" aria-label="Connections" hidden={!feed.roots.value.length}>
      <div class="wide">
        <div class="bar">
          <h2>Connections</h2>
          <span>{count.value}</span>
        </div>
        <button
          class="connection"
          data-root-id="0"
          aria-pressed={!feed.root.value}
          onClick={() => feed.choose(0)}
        >
          <Icon name="grid" />
          <strong>All connections</strong>
          <span class="count">{feed.entries.value.length}</span>
        </button>
        <For each={rows.value} by={(row) => row.id}>
          {(row) => (
            <button
              class="connection"
              data-root-id={row().id}
              aria-label={row().name}
              title={row().name}
              aria-pressed={feed.root.value === row().id}
              onClick={() => feed.choose(row().id)}
            >
              <span class="indicator" data-idle={!row().count} aria-hidden="true" />
              <span class="summary">
                <strong>{row().name}</strong>
                <small>{row().latest}</small>
              </span>
              <span class="count">{row().count}</span>
            </button>
          )}
        </For>
      </div>
      <label class="compact">
        <span>Connection</span>
        <select
          aria-label="Connection"
          onChange={(e) => feed.choose(Number(e.currentTarget.value))}
        >
          <option value="0" selected={!feed.root.value}>
            All connections ({count.value})
          </option>
          <For each={rows.value} by={(row) => row.id}>
            {(row) => (
              <option value={String(row().id)} selected={feed.root.value === row().id}>
                {row().name} · {row().count} {row().count === 1 ? 'event' : 'events'}
              </option>
            )}
          </For>
        </select>
      </label>
    </aside>
  )
}

function details(entry: Entry, feed: Feed) {
  return (
    <section class="details" aria-label="Event details">
      <div class="bar">
        <h2>Event details</h2>
        <span class="number">#{entry.id}</span>
      </div>
      <div class="inspector">
        <div class="source">
          <span class="badge" data-kind={entry.kind}>
            {labels[entry.kind]}
          </span>
          {entry.rootId ? (
            <button
              class="owner"
              title="Filter by connection"
              aria-pressed={feed.root.value === entry.rootId}
              onClick={() => feed.choose(feed.root.value === entry.rootId ? 0 : entry.rootId!)}
            >
              {label(entry.scope, entry.rootId)}
            </button>
          ) : (
            <span>{entry.scope}</span>
          )}
        </div>
        <h3>{entry.name}</h3>
        <div class="changes">
          <div>
            <h4>Before</h4>
            <pre data-before="">{entry.before}</pre>
          </div>
          <div>
            <h4>After</h4>
            <pre data-after="">{entry.after}</pre>
          </div>
        </div>
        <h4>
          Dependencies <span>{entry.inputs.length}</span>
        </h4>
        <ul data-inputs="">
          {entry.inputs.map((input) => (
            <li>
              <code>{input}</code>
            </li>
          ))}
        </ul>
        {!entry.inputs.length && <p>No recorded dependencies.</p>}
      </div>
    </section>
  )
}

const empty = {
  Disconnected: [
    'Connect to BingoX',
    'Open a development build that calls connectDevtools() inside a BingoX root.',
  ],
  'Invalid snapshot': [
    'Invalid snapshot',
    'The inspected page returned unsupported data. Check the BingoX bridge version.',
  ],
  Live: ['No events yet', 'Change a value on the page to see its updates here.'],
  Paused: ['Updates paused', 'Resume to read the latest changes from the page.'],
  Filtered: ['No matching events', 'Try another search or reset the filters.'],
  Idle: ['Waiting for updates', 'Change a value in this connection or choose another connection.'],
}

function Panel() {
  const feed = createFeed()
  const query = signal('')
  const kind = signal<keyof typeof labels>('all')
  const status = computed(() => (feed.paused.value ? 'Paused' : feed.status.value))
  const scoped = computed(() => {
    const id = feed.root.value
    return id ? feed.entries.value.filter((e) => e.rootId === id) : feed.entries.value
  })
  const shown = computed(() => {
    const search = query.value.trim().toLowerCase()
    return scoped.value.filter((event) => {
      if (kind.value !== 'all' && event.kind !== kind.value) return false
      return (
        !search ||
        [
          '#' + event.id,
          event.name,
          label(event.scope, event.rootId),
          event.kind,
          event.before,
          event.after,
          ...event.inputs,
        ].some((field) => field.toLowerCase().includes(search))
      )
    })
  })
  const current = computed(
    () => shown.value.find((e) => e.id === feed.selected.value) ?? shown.value[0],
  )
  const message = computed(() => {
    if (scoped.value.length) return empty.Filtered
    if (feed.root.value && feed.entries.value.length && !feed.paused.value) return empty.Idle
    return empty[status.value]
  })
  const reset = () => {
    feed.choose(0)
    query.value = ''
    kind.value = 'all'
  }

  return (
    <div class="panel">
      <header>
        <h1 class="brand">
          <picture>
            <source media="(prefers-color-scheme: dark)" srcset="./bingox-inverse.svg" />
            <img src="./bingox.svg" alt="" width="33" height="33" />
          </picture>
          BingoX
        </h1>
        <span role="status" data-status={status.value}>
          {status.value}
        </span>
        <div class="actions">
          <button onClick={feed.toggle}>
            <Icon name={feed.paused.value ? 'resume' : 'pause'} />
            {feed.paused.value ? 'Resume' : 'Pause'}
          </button>
          <button
            onClick={feed.clear}
            disabled={!feed.entries.value.length}
            title="Hide current events in this panel"
          >
            <Icon name="clear" />
            Clear
          </button>
        </div>
      </header>
      <div class="toolbar">
        <div class="filters" role="group" aria-label="Event type">
          {filters.map((key) => (
            <button
              aria-pressed={kind.value === key}
              onClick={() => {
                kind.value = key
              }}
            >
              {labels[key]}
            </button>
          ))}
        </div>
        <label>
          <Icon name="search" />
          <input
            type="search"
            aria-label="Search events"
            placeholder="Search events"
            autocomplete="off"
            spellcheck="false"
            bind:value={query.value}
          />
        </label>
      </div>
      <div class="content" data-connected={!!feed.roots.value.length}>
        {connections(feed)}
        <main class="workspace" hidden={!current.value}>
          <section class="events" aria-label="Event timeline">
            <div class="bar">
              <h2>Timeline</h2>
              <span>
                {shown.value.length} of {scoped.value.length}
              </span>
            </div>
            <For each={shown.value} by={(e) => e.id}>
              {(entry) => (
                <button
                  class="event"
                  data-event-id={entry().id}
                  aria-pressed={current.value?.id === entry().id}
                  onClick={() => {
                    feed.selected.value = entry().id
                  }}
                >
                  <span class="badge" data-kind={entry().kind}>
                    {labels[entry().kind]}
                  </span>
                  <span class="summary">
                    <strong>{entry().name}</strong>
                    <small>{label(entry().scope, entry().rootId)}</small>
                  </span>
                  <span class="number">#{entry().id}</span>
                </button>
              )}
            </For>
          </section>
          {current.value && details(current.value, feed)}
        </main>
        {!current.value && (
          <section class="empty">
            <Icon name="pulse" />
            <h2>{message.value[0]}</h2>
            <p>{message.value[1]}</p>
            {!!feed.entries.value.length && <button onClick={reset}>Reset filters</button>}
          </section>
        )}
      </div>
    </div>
  )
}

mount(Panel, '#panel')
