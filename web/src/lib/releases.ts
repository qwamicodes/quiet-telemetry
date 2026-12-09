import { useSyncExternalStore } from 'react'
import { compareVersions, type Release as GithubRelease, releaseBullets } from '@/lib/about-api'
import type { GuideTab } from '@/lib/search-params'

/**
 * The in-app changelog (soft · 04 organisms → Changelog view): every release
 * quiet knows about, newest first. CHANGELOG.md has bold-led bullets and no
 * sections, so the titles and the New / Improved / Fixed sorting live here.
 * A release newer than this build is only known from GitHub (Settings →
 * About → Check for updates) and shows its notes as plain bullets.
 */
export type Picture = 'phases' | 'story' | 'lines' | 'metrics' | 'diagram'

export interface ReleaseItem {
  title: string
  /** One plain sentence; `code` in backticks renders mono. */
  text?: string
  /** Mono line of the fields that changed (changes to your logs). */
  fields?: string
  /** "Open in guide →": closes the sheet and lands on the tab. */
  guide?: GuideTab
}

export interface ReleaseNotes {
  version: string
  /** `1 Dec 2026` */
  date: string
  /** The newest release's lead; also the update card's line. */
  title: string
  picture?: Picture
  /** What needs action in code you already wrote. */
  logs?: ReleaseItem[]
  new?: ReleaseItem[]
  improved?: ReleaseItem[]
  fixed?: ReleaseItem[]
  /** Notes from GitHub for a release this build does not ship. */
  bullets?: string[]
  /** Rail sub-line after the date (`first release`). */
  note?: string
  url?: string
}

const TAG_URL = (v: string) => `https://github.com/qwamicodes/quiet-telemetry/releases/tag/v${v}`

const NOTES: Omit<ReleaseNotes, 'url'>[] = [
  {
    version: '0.2.1',
    date: '9 Dec 2026',
    title: 'The line diagram draws again',
    picture: 'diagram',
    fixed: [
      {
        title: 'A flow step’s Diagram tab shows the diagram once it loads',
        text: 'Since 0.2.0 it stayed blank after the loading placeholder.',
      },
    ],
  },
  {
    version: '0.2.0',
    date: '6 Dec 2026',
    title: 'Metrics from your logs',
    picture: 'metrics',
    new: [
      {
        title: 'Requests, errors and latency on every source',
        text: 'The Overview counts per-minute totals from the lines you already send: requests, 5xx and 4xx rates, and p50 / p95 / p99 from `duration_ms`, per source and per route.',
      },
      {
        title: 'What a deploy changed',
        text: 'When a new `version` takes over and 5xx or p95 jumps, the Overview says so and compares each route before and after.',
      },
      {
        title: 'Jobs tab',
        text: 'Throughput, final failures, retries and queue wait from one line per job attempt, with failure spikes named.',
      },
      {
        title: 'Errors tab',
        text: 'Error lines grouped by `error.name`, message and first app frame (or flow); mute a group and it comes back if it doubles.',
      },
      {
        title: 'Fields tab',
        text: 'Every field your lines carry: type, coverage, distinct values, an example and what quiet uses it for.',
      },
    ],
    improved: [
      { title: 'Sampled lines count as the traffic they stand for', text: 'Each line counts as 1 ÷ `sample_rate`.' },
      { title: 'Metrics fill in from stored lines and retained history after the upgrade' },
    ],
  },
  {
    version: '0.1.7',
    date: '5 Dec 2026',
    title: 'The skill’s lines, read as written',
    picture: 'lines',
    new: [
      {
        title: 'Retries show in the stream',
        text: 'An attempt the queue will retry reads `2 retries left`, from the skill’s `retry.retries_left`.',
      },
      {
        title: 'Sampled lines say their rate',
        text: 'The skill writes `sample_rate` on lines kept by the sample draw; the lint warns when it is missing.',
      },
    ],
    improved: [
      { title: 'Request rows name their route once', text: '`GET /orders → 200`, not `GET /orders 200 → 200`.' },
      { title: 'Errors read by their message when the type name says nothing' },
      { title: 'Flows are titled by route template', text: '`POST /orders/:user`, not one user’s path.' },
      { title: 'Logging setup reads the language and body capture off your lines' },
      { title: 'A boot splash that opens onto the app' },
    ],
    fixed: [
      { title: 'A worker’s Overview names job_id, like its stream' },
      { title: 'Route mutes read `request.route`' },
      { title: 'The lint no longer flags boot lines or scheduled runs' },
      { title: 'A source’s page marks Sources and its row in the sidebar' },
    ],
  },
  {
    version: '0.1.6',
    date: '5 Dec 2026',
    title: 'Settings, storage and the guide in the soft look',
    new: [
      {
        title: 'Resize any stream column',
        text: 'Drag the edge of time, level, request, id or duration; the width is remembered in this browser.',
      },
      { title: 'A password checklist', text: 'Changing your password ticks each rule as you type.' },
    ],
    improved: [
      {
        title: 'Settings in the soft look',
        text: 'Muted lines get the compact layout, and "Include muted lines in search" moves there from General.',
      },
      { title: 'Storage, connectors and history search in the soft look' },
      { title: 'The guide in the soft look', text: 'Commands and snippets copy with one click.' },
      { title: 'Palette, shortcuts, toasts and error pages in the soft look' },
      { title: 'What’s new opens the changelog on your release' },
    ],
    fixed: [{ title: 'Phased sources no longer show the v0.1.0 tag for their background message lines' }],
  },
  {
    version: '0.1.5',
    date: '5 Dec 2026',
    title: 'Flows, search and sources in the soft look',
    new: [
      {
        title: 'The changelog lives in the app',
        text: 'Every release with its picture, the changes to your logs, then New, Improved and Fixed. Settings → About → Changelog.',
      },
      {
        title: 'An update card in the sidebar',
        text: 'When Check for updates finds a newer release: its picture, What’s new and the command for the host.',
      },
      { title: 'Drag diagram cards', text: 'Move cards to a new place; Reset layout puts them back.' },
    ],
    improved: [
      { title: 'Flows, the field card and the diagram in the soft look' },
      { title: 'Search, the time range and export in the soft look' },
      {
        title: 'Sources in the soft look',
        text: 'Volume shows as tick rulers, and a click anywhere on a row opens its overview.',
      },
      { title: 'Counts read 5K and 1.3M' },
    ],
    fixed: [
      { title: 'Diagram → Top → down works again' },
      { title: 'The flow export dialog no longer overflows in dark mode' },
    ],
  },
  {
    version: '0.1.4',
    date: '4 Dec 2026',
    title: 'Open a row to read its story',
    picture: 'story',
    new: [
      {
        title: 'Open a row to read its story',
        text: 'Status, flow and duration, what it recorded, the step it failed at, what came in and went out, and the other lines in its flow.',
      },
      {
        title: 'The time ruler reaches back across days',
        text: 'Drag the lens like a scrubber, scroll it a tick at a time, and pinch or ⌘ + wheel to zoom out to the whole window.',
      },
      { title: 'Repeated lines fold', text: 'Lines that differ only in their time show as one row with a `+n` count.' },
    ],
    improved: [
      {
        title: 'A softer look, first screens',
        text: 'Sign-in, first run, connect a source and the stream move to the soft design: white sheets on a grey canvas, pill buttons and rounded banners.',
      },
      {
        title: 'Toasts and the command palette',
        text: 'Toasts with an action show an undo pill and a countdown; the palette counts the sources that match in each group.',
      },
    ],
    fixed: [
      { title: 'The time ruler no longer widens the page' },
      { title: 'With all fields open, scrolling the table no longer jumps back to the opened row' },
    ],
  },
  {
    version: '0.1.3',
    date: '1 Dec 2026',
    title: 'Set up logging with the quiet-logging skill',
    picture: 'phases',
    logs: [
      {
        title: 'Every line says why it was kept',
        fields: 'sample_reason: error · slow_request · vital_operation_sampled · sampled',
        text: 'Failures, slow and vital lines are always kept; only clean successes are sampled. Verify flags lines without it.',
        guide: 'line',
      },
      {
        title: 'Job attempts carry their retry state',
        fields: 'retry { retries_left } · final · queue_wait_ms',
        text: 'Same base fields as a request line; the request_id of the request that enqueued the job joins them into one flow.',
        guide: 'line',
      },
    ],
    new: [
      { title: "See which of the quiet-logging phases a source's lines show", guide: 'setup' },
      {
        title: 'Lint: phases and two new checks',
        text: 'The lint endpoint adds `phases_seen` and two checks: `flow` on request lines and `sample_reason` on every line.',
      },
      {
        title: 'Brand and app icons',
        text: 'A ring logo, a favicon and web manifest, and a boot splash that fades in after 400ms while the app loads.',
      },
    ],
    improved: [
      { title: 'Set up logging with the quiet-logging skill, one phase at a time', guide: 'setup' },
      { title: 'The line: one request line, levels and sample_reason', guide: 'line' },
      { title: 'Verify names the phase to run again for each miss', guide: 'verify' },
    ],
    fixed: [{ title: "Settings and the API report quiet's real version", text: '0.1.2 still reported 0.1.1.' }],
  },
  {
    version: '0.1.2',
    date: '1 Dec 2026',
    title: 'Docker containers are opt-in',
    new: [
      {
        title: 'The quiet-logging skill',
        text: 'Sets canonical logging up one reviewed phase at a time and records progress in the project’s `docs/logging.md`.',
      },
      {
        title: 'Auth off on a non-loopback address',
        text: '`QUIET_AUTH_OFF_ANY_ADDR` lets `QUIET_AUTH=off` start on a non-loopback address, with a startup warning.',
      },
      { title: 'Image tags', text: 'Releases publish `:vX.Y.Z`, `:vX.Y` and `:latest`; main publishes `:edge`.' },
    ],
    improved: [
      {
        title: 'Docker containers are opt-in',
        text: 'quiet follows only containers labelled `quiet.enable=true`. Add the label to the services you want.',
      },
      { title: 'Faster image builds', text: 'arm64 builds on a native runner in parallel with amd64.' },
      { title: 'Lighter CI', text: 'Checks run on pull requests only; docs-only changes skip CI.' },
    ],
  },
  {
    version: '0.1.1',
    date: '24 Nov 2026',
    title: 'Canonical completion events and safe request context',
    logs: [
      {
        title: 'One completion event per request, job attempt or run',
        fields: 'timestamp · level · flow · status_code · duration_ms',
        text: 'The logging contract asks for one canonical line at the end of each unit of work.',
        guide: 'line',
      },
    ],
    new: [
      {
        title: 'Redaction before storage',
        text: 'Every line is sanitized after parsing and before it is stored, indexed, streamed or exported.',
      },
      { title: 'Old-format sources', text: 'A source still writing the v0.1.0 shape gets an upgrade screen.' },
      { title: "What's new", text: 'A dot on the version chip and markers on the screens that changed.' },
    ],
    improved: [
      { title: 'Stream rows read time · level · request · flow · result · id · duration' },
      { title: 'The field card groups fields into Identity, Request, Response, Job, Error and Context' },
      { title: 'A flow opens as an activity list' },
      { title: 'Search results use fixed lanes so match chips line up' },
    ],
  },
  {
    version: '0.1.0',
    date: '23 Nov 2026',
    title: 'One host, one binary, a calm live view of canonical logs',
    note: 'first release',
    new: [
      { title: 'Ingest', text: 'Docker containers from the local socket, plus HTTP, Vector, Fluent Bit and OTLP.' },
      { title: 'Stream', text: 'One source at a time, level toggles and a text filter, keyboard navigation.' },
      { title: 'Flows', text: 'Every line sharing an id, stitched across sources: request → job → retries.' },
      { title: 'Search and export', text: 'Words, phrases and `key:value` filters; NDJSON, JSON and CSV export.' },
      { title: 'Accounts', text: 'A first-run owner and members invited with a copy link.' },
    ],
  },
]

export const RELEASES: ReleaseNotes[] = NOTES.map((r) => ({ ...r, url: TAG_URL(r.version) }))

export const bare = (v: string) => v.replace(/^v/, '')

/** Releases for the rail: a newer one known only from GitHub comes first. */
export function railReleases(latest: GithubRelease | undefined): ReleaseNotes[] {
  if (!latest || RELEASES.some((r) => r.version === bare(latest.tag_name))) return RELEASES
  if (compareVersions(latest.tag_name, RELEASES[0].version) <= 0) return RELEASES
  const bullets = releaseBullets(latest.body, 12)
  return [
    {
      version: bare(latest.tag_name),
      date: latest.published_at ? fmtDate(latest.published_at) : '',
      title: latest.name && !/^v?\d/.test(latest.name) ? latest.name : (bullets[0] ?? `quiet ${latest.tag_name}`),
      bullets,
      url: latest.html_url,
    },
    ...RELEASES,
  ]
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function fmtDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

// ---- open state, seen releases, dismissed card --------------------------------------------

type State = { open: boolean; selected: string | null }
let state: State = { open: false, selected: null }
const listeners = new Set<() => void>()
const emit = () => {
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** Open the changelog on a release (`null`: the one you run). */
export function openChangelog(version: string | null = null) {
  state = { open: true, selected: version ? bare(version) : null }
  emit()
}
export function closeChangelog() {
  state = { ...state, open: false }
  emit()
}
export function selectRelease(version: string) {
  state = { ...state, selected: bare(version) }
  emit()
}
export const useChangelog = () => useSyncExternalStore(subscribe, () => state)

const SEEN = 'quiet.changelog-seen'
const DISMISSED = 'quiet.update-card-dismissed'
function read(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}
function write(key: string, v: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(v))
  } catch {
    // storage blocked
  }
  emit()
}
let seenCache = read(SEEN)
let dismissedCache = read(DISMISSED)
/** Releases opened in this browser; the rail dots the rest. */
export const useSeenReleases = () => useSyncExternalStore(subscribe, () => seenCache)
export function markReleaseSeen(version: string) {
  if (seenCache.includes(version)) return
  seenCache = [...seenCache, version]
  write(SEEN, seenCache)
}
/** The update card stays until you update or dismiss it (per release). */
export const useDismissedUpdates = () => useSyncExternalStore(subscribe, () => dismissedCache)
export function dismissUpdate(version: string) {
  if (dismissedCache.includes(version)) return
  dismissedCache = [...dismissedCache, bare(version)]
  write(DISMISSED, dismissedCache)
}
