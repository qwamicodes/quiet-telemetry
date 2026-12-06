import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Bucket,
  DeployImpact,
  ErrorGroupDetail,
  ErrorGroupRow,
  Health,
  SettingsResponse,
  SourceActivity,
  SourceErrors,
  SourceFieldStats,
  SourceFields,
  SourceInfo,
  SourceJobs,
  SourceMetrics,
  SourceRoutes,
  StreamStats,
} from '@/gen'
import { DEFAULT_SOURCE_SETTINGS } from '@/lib/settings-api'
import { resetCollapsedGroups } from '@/lib/source-groups'
import { toast } from '@/lib/toast'
import { makeQueryClient, Providers } from '@/providers'
import { makeRouter } from '@/router'
import { seedAuth } from '@/test/auth'

const H = 3_600_000
const NOW = Date.now()
const src = (name: string, over: Partial<SourceInfo> = {}): SourceInfo => ({
  name,
  kind: 'docker',
  containers: [],
  group: null,
  group_kind: null,
  lines: 1000,
  last_ts: NOW,
  display_name: null,
  hidden: false,
  paused: false,
  ...over,
})
const apps = { group: 'legivent-os-local-apps', group_kind: 'compose' } as const
const sources = [
  src('legivent-api', apps),
  src('order-worker', { ...apps, last_ts: NOW - 10 * 60_000 }),
  src('redis', { group: 'Standalone', group_kind: 'standalone' }),
  src('traefik', { kind: 'vector', group: 'Ingest', group_kind: 'ingest' }),
]
const health: Health = {
  ok: true,
  version: '0.1.0',
  started: 0,
  docker: { state: 'connected', containers: 2, endpoint: '/var/run/docker.sock', engine: null },
  store: 'sqlite',
  retention_ms: 24 * H,
  disk_bytes: 0,
  stored_lines: 3000,
  oldest: NOW - 23 * H,
  ingest: { auth: 'token', loopback: true, max_body: 16_000_000, rate: 20_000, tokens: 0 },
}
const settings: SettingsResponse = {
  general: {
    instance_name: 'quiet',
    stream_direction: 'bottom',
    timezone: 'local',
    public_url: null,
    timestamps: 'millis',
    max_line_bytes: 65536,
    keep_non_json: true,
    check_updates: false,
    search_include_muted: null,
  },
  storage: {
    retention_ms: 24 * H,
    retention_origin: 'default',
    max_disk: 5e9,
    max_disk_origin: 'default',
    flag_retention_ms: 24 * H,
    flag_max_disk: 5e9,
    at_cap: 'drop_oldest_hour',
  },
  muted_search: { include: false, origin: 'default', flag: false },
  grouping: { mode: 'auto', label: 'quiet.group', origin: 'default', locked: false },
  flow_ids: { order: ['request_id', 'job_id', 'trace_id', 'correlation_id'], match_by: 'value' },
  sources: {},
  muted_global: [],
}
const bucket = (start: number, count: number, error = 0): Bucket => ({
  start,
  count,
  debug: 0,
  info: count - error,
  warn: 0,
  error,
})
// order-worker: 10% errors and stopped sending (nothing in the last 3 minutes);
// the others 0.4%. Erroring (v0.1.1-06.1) is the ingest failure, not the share.
const stats = (name: string): StreamStats => ({
  total: 1000,
  levels: {
    debug: 0,
    info: name === 'order-worker' ? 900 : 996,
    warn: 0,
    error: name === 'order-worker' ? 100 : 4,
    none: 0,
  },
  histogram: Array.from({ length: 60 }, (_, i) =>
    bucket(NOW - (60 - i) * 60_000, name === 'order-worker' && i >= 57 ? 0 : 5),
  ),
  since: NOW - 24 * H,
  until: NOW,
  hist_since: NOW - H,
  hist_width: 60_000,
})
const fields = (name: string): SourceFields => ({
  sampled: 1000,
  json: 1000,
  level_scheme: 'pino',
  fields: [
    { key: 'request_id', kind: 'str', coverage: 1, sample: 'req_8f2a8c' },
    { key: 'status', kind: 'num', coverage: 0.98, sample: '201' },
  ],
  ids:
    name === 'traefik'
      ? []
      : name === 'order-worker'
        ? [
            // Only the jobs a request enqueued carry request_id: rows mostly show job_id.
            { key: 'request_id', coverage: 0.3, shown: 0.3 },
            { key: 'job_id', coverage: 0.97, shown: 0.7 },
          ]
        : [
            { key: 'request_id', coverage: 1, shown: 1 },
            { key: 'job_id', coverage: 0.03, shown: 0 },
          ],
  malformed_total: 6,
  malformed: [
    { id: 41, ts: NOW - 60_000, reason: 'not JSON', raw: 'Error: paystack transfer timed out after 2000ms' },
    { id: 42, ts: NOW - 120_000, reason: 'truncated', raw: '{"level":30,"msg":"provider payload"' },
  ],
})
const activity: SourceActivity = {
  source: 'legivent-api',
  rejections: [],
  rejected_15m: 3,
  paused_dropped: 0,
  dropped: [
    { minute: NOW - 60_000, source: 'legivent-api', reason: 'size_limit', stored: true, count: 2, bytes: 140_000 },
    { minute: NOW - 120_000, source: 'legivent-api', reason: 'text_policy', stored: false, count: 9, bytes: 900 },
  ],
  dropped_24h: 11,
}
let calls: { url: string; method: string; body: unknown }[] = []
const ingestTokens = [
  {
    id: 7,
    name: 'legivent-api otlp',
    preview: 'qi_••••77e0',
    source: 'legivent-api',
    created: NOW - 86_400_000,
    last_used: NOW - 1000,
    revoked: null,
  },
  { id: 8, name: 'shared', preview: 'qi_••••1a2b', source: null, created: NOW, last_used: null, revoked: null },
]

// ---- metrics (Overview, 01.x) ------------------------------------------------------
type Summary = SourceMetrics['summary']
const MIN = 60_000
function metricsFixture(
  over: Partial<Omit<SourceMetrics, 'summary'>> & { summary?: Partial<Summary> } = {},
): SourceMetrics {
  const to = Math.ceil(NOW / MIN) * MIN
  const from = to - 60 * MIN
  return {
    from,
    to,
    step_ms: MIN,
    steps: Array.from({ length: 60 }, (_, i) => ({
      t: from + i * MIN,
      rpm: 2310,
      err5: 0.004,
      err4: 0.019,
      p50: 41,
      p95: 212,
      p99: 1500,
      request_lines: 231,
      unweighted: 0,
    })),
    deploys: [],
    counted_from: null,
    backfill: null,
    ...over,
    summary: {
      rpm: 2310,
      prev_rpm: 2221,
      err5: 0.0041,
      err4: 0.019,
      p50: 41,
      p95: 212,
      p99: 1500,
      requests: 138_600,
      request_lines: 13_860,
      lines: 14_000,
      timed: 13_860,
      unweighted: 0,
      ...over.summary,
    },
  }
}
const routesFixture: SourceRoutes = {
  from: NOW - 60 * MIN,
  to: NOW,
  routes: [
    {
      method: 'GET',
      route: '/api/v1/orders',
      no_route: false,
      rpm: 812,
      err5: 0,
      err4: 0.001,
      p50: 36,
      p95: 58,
      trend: Array(24).fill(12),
    },
    {
      method: 'GET',
      route: '/api/v1/reports/:id',
      no_route: false,
      rpm: 12,
      err5: 0.083,
      err4: 0,
      p50: 1200,
      p95: 3400,
      trend: Array(24).fill(1),
    },
  ],
}
let metricsFor: (source: string) => SourceMetrics = () => metricsFixture()
let impactFor: (source: string) => DeployImpact | null = () => null
function jobsFixture(over: Partial<SourceJobs> = {}): SourceJobs {
  const to = Math.ceil(NOW / MIN) * MIN
  const from = to - 60 * MIN
  return {
    from,
    to,
    step_ms: MIN,
    steps: Array.from({ length: 60 }, (_, i) => ({
      t: from + i * MIN,
      completed: 180,
      retried: i >= 46 ? 30 : 20,
      failed: i >= 46 && i <= 55 ? 21 : 0,
    })),
    summary: {
      per_min: 182,
      completed: 10_926,
      failed: 342,
      fail_rate: 0.031,
      retried: 1331,
      retries_per_hour: 1331,
      top_retry_job: 'notify_job',
      top_retry_share: 0.83,
      wait_p50: 300,
      wait_p95: 4200,
      attempts: 12_600,
    },
    jobs: [
      {
        name: 'notify_job',
        queue: 'notifications',
        done_per_hour: 6420,
        failed: 312,
        fail_rate: 0.046,
        retries: 1104,
        wait_p95: 9800,
        run_p95: 1500,
      },
      {
        name: 'send_push',
        queue: 'notifications',
        done_per_hour: 830,
        failed: 0,
        fail_rate: 0,
        retries: 0,
        wait_p95: 600,
        run_p95: 70,
      },
    ],
    spike: {
      from: from + 46 * MIN,
      to: from + 56 * MIN,
      failures: 214,
      first_step: 46,
      last_step: 55,
      job: 'notify_job',
      error: 'provider_502',
    },
    ...over,
  }
}
const NO_JOBS: Partial<SourceJobs> = { jobs: [], spike: null }
let jobsFor: (source: string) => SourceJobs = () => jobsFixture(NO_JOBS)

function groupRow(over: Partial<ErrorGroupRow> = {}): ErrorGroupRow {
  return {
    fp: 'fp_3e91c0',
    kind: 'stack',
    title: 'TypeError: Cannot read properties of undefined',
    sub: 'src/reports/build.ts:118',
    events: 41,
    histogram: Array.from({ length: 24 }, (_, i) => (i > 18 ? 5 : 0)),
    first_seen: NOW - 5 * 60_000,
    last_seen: NOW - 60_000,
    routes: 1,
    status: 500,
    mute: null,
    ...over,
  }
}
const nostack = groupRow({
  fp: 'fp_9a17d4',
  kind: 'no_stack',
  title: 'paystack: upstream 503 Service Unavailable',
  sub: 'no stack · create_payment',
  events: 5,
  status: 502,
})
function errorsFixture(over: Partial<SourceErrors> = {}): SourceErrors {
  return {
    from: NOW - 3_600_000,
    to: NOW,
    open: [groupRow(), nostack],
    muted: [],
    open_events: 46,
    muted_events: 0,
    request_lines: 13_860,
    last_error: null,
    groups_24h: 2,
    ...over,
  }
}
function detailFor(fp: string, rows: ErrorGroupRow[]): ErrorGroupDetail {
  const group = rows.find((r) => r.fp === fp) ?? groupRow()
  const stack = group.kind === 'stack'
  return {
    group,
    histogram: Array.from({ length: 48 }, () => 1),
    frames: stack ? "TypeError: … (reading 'lineItems')\n  at ReportBuilder.build (build.ts:118:31)" : null,
    fields: stack
      ? []
      : [
          ['error.code', 'PROVIDER_UNAVAILABLE'],
          ['flow', 'create_payment'],
        ],
    affected: [
      {
        route: stack ? 'GET /api/v1/reports/:id' : 'POST /api/v1/payments/charge',
        events: group.events,
        status: group.status,
      },
    ],
    common: stack ? { key: 'dealer.id', value: '88', count: 31, of: 41 } : null,
    latest: {
      at: NOW - 60_000,
      flow_id: 'req_8f2a7d',
      line_id: 7,
      duration_ms: 3400,
      version: '3f9a2c1',
      message: 'paystack: upstream 503',
    },
    reopen_per_bar: group.mute ? 4 : null,
  }
}
function fieldStatsFixture(): SourceFieldStats {
  const f = (over: Partial<SourceFieldStats['fields'][number]>): SourceFieldStats['fields'][number] => ({
    key: 'k',
    kind: 'string',
    mixed: false,
    contract: true,
    error: false,
    coverage: 1,
    distinct: 1,
    example: '',
    used_for: { kind: 'search', label: 'search only' },
    ...over,
  })
  return {
    from: NOW - 3_600_000,
    to: NOW,
    lines: 41_580,
    read: 5_000,
    fields: [
      f({
        key: 'request_id',
        distinct: 41_580,
        example: 'req_8f2a91c4',
        used_for: { kind: 'join', label: 'join key' },
      }),
      f({
        key: 'duration_ms',
        kind: 'int',
        distinct: null,
        example: 'min 4 · p50 41 · max 3,412',
        used_for: { kind: 'metric', label: 'metric · latency' },
      }),
      f({
        key: 'error.type',
        coverage: 0.016,
        error: true,
        distinct: 5,
        example: 'TypeError · UpstreamTimeout',
        used_for: { kind: 'metric', label: 'error groups' },
      }),
      f({ key: 'user.plan', contract: false, coverage: 0.62, distinct: 3, example: 'free · pro · team' }),
      f({
        key: 'order.total',
        kind: 'num / str',
        mixed: true,
        contract: false,
        coverage: 0.18,
        distinct: null,
        example: '129.5 · "129.50" on 9% from POST /orders',
        used_for: { kind: 'conflict', label: 'mixed types' },
      }),
      ...Array.from({ length: 8 }, (_, i) => f({ key: `extra.f${i}`, contract: false, coverage: 0.01 })),
    ],
  }
}

let errorsFor: (source: string) => SourceErrors = () => errorsFixture({ open: [], open_events: 0, groups_24h: 0 })

beforeEach(() => {
  calls = []
  metricsFor = () => metricsFixture()
  impactFor = () => null
  jobsFor = () => jobsFixture(NO_JOBS)
  errorsFor = () => errorsFixture({ open: [], open_events: 0, groups_24h: 0 })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : null
      if (method !== 'GET') calls.push({ url, method, body })
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
      const u = new URL(url, 'http://x')
      if (url.startsWith('/api/health')) return json(health)
      if (url === '/api/sources') return json({ sources })
      if (url === '/api/settings') return json(settings)
      if (url.startsWith('/api/stream/stats')) return json(stats(u.searchParams.get('source') ?? ''))
      if (url.includes('/fields')) return json(fields(decodeURIComponent(u.pathname.split('/')[3])))
      if (u.pathname.endsWith('/metrics')) return json(metricsFor(decodeURIComponent(u.pathname.split('/')[3])))
      if (u.pathname.endsWith('/deploy-impact')) return json(impactFor(decodeURIComponent(u.pathname.split('/')[3])))
      if (u.pathname.endsWith('/jobs') && u.pathname.startsWith('/api/sources/'))
        return json(jobsFor(decodeURIComponent(u.pathname.split('/')[3])))
      if (u.pathname.endsWith('/routes') && u.pathname.startsWith('/api/sources/')) return json(routesFixture)
      if (u.pathname.startsWith('/api/sources/') && u.pathname.endsWith('/field-stats'))
        return json(fieldStatsFixture())
      if (u.pathname.startsWith('/api/sources/') && u.pathname.endsWith('/mute'))
        return new Response(null, { status: 204 })
      if (u.pathname.startsWith('/api/sources/') && u.pathname.endsWith('/errors'))
        return json(errorsFor(decodeURIComponent(u.pathname.split('/')[3])))
      if (u.pathname.startsWith('/api/sources/') && u.pathname.includes('/errors/')) {
        const e = errorsFor(decodeURIComponent(u.pathname.split('/')[3]))
        return json(detailFor(decodeURIComponent(u.pathname.split('/')[5]), [...e.open, ...e.muted]))
      }
      if (url.endsWith('/activity')) return json(activity)
      if (url.startsWith('/api/search')) {
        const n = Number(u.searchParams.get('buckets') ?? 0)
        const since = Number(u.searchParams.get('since'))
        const until = Number(u.searchParams.get('until'))
        return json({
          lines: [],
          next_cursor: null,
          total: 1000,
          bytes: 0,
          histogram: Array.from({ length: n }, (_, i) => bucket(since + (i * (until - since)) / n, 10, i % 7 ? 0 : 1)),
          searched: 1000,
          took_ms: 1,
          since,
          until,
        })
      }
      if (url.startsWith('/api/settings/sources/')) return json(body)
      if (url === '/api/storage/purge') return json({ lines: 1000, source: body.source })
      if (url === '/api/ingest-tokens') return json({ tokens: ingestTokens })
      if (url.startsWith('/api/ingest-tokens/') && url.endsWith('/restore'))
        return json({ ...ingestTokens[0], revoked: null })
      if (url === '/api/sources/legivent-api/remove')
        return json({
          lines: 1000,
          revoked: body.revoke_tokens ? [{ ...ingestTokens[0], revoked: NOW }] : [],
          previous: DEFAULT_SOURCE_SETTINGS,
        })
      return json({ error: 'nope' }, 404)
    }),
  )
})
afterEach(() => {
  localStorage.clear()
  resetCollapsedGroups()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function renderAt(path: string) {
  const client = makeQueryClient()
  seedAuth(client)
  const router = makeRouter(createMemoryHistory({ initialEntries: [path] }), client)
  render(
    <Providers client={client}>
      <RouterProvider router={router} />
    </Providers>,
  )
  return router
}

describe('sources list (06.1)', () => {
  it('groups by stack and shows a sparkline, the flow id and the error share per source', async () => {
    const user = userEvent.setup()
    renderAt('/sources')
    const table = await screen.findByRole('table', {}, { timeout: 5000 })
    const apps = within(table).getByRole('button', { name: 'legivent-os-local-apps · 1/2 sending · 2 shown' })
    expect(apps).toHaveAttribute('aria-expanded', 'true')
    expect(within(table).getByRole('button', { name: 'Standalone · 1/1 sending · 1 shown' })).toBeInTheDocument()
    expect(within(table).getByRole('button', { name: 'Ingest · 1/1 sending · 1 shown' })).toBeInTheDocument()
    // Projects first, then Standalone, then Ingest.
    const headers = within(table)
      .getAllByRole('button', { expanded: true })
      .map((b) => b.textContent)
    expect(headers.map((h) => h?.split(/compose|docker|push/)[0])).toEqual([
      'legivent-os-local-apps',
      'Standalone',
      'Ingest',
    ])
    await waitFor(() => expect(within(table).getAllByTestId('sparkline')).toHaveLength(4))
    expect(within(table).getAllByText('request_id').length).toBeGreaterThan(0)
    expect(within(table).getByText('job_id')).toBeInTheDocument()
    expect(within(table).getByText('none found')).toBeInTheDocument()
    expect(within(table).getByText('10%')).toBeInTheDocument()

    // Collapse the project: its rows hide, the choice is kept in localStorage.
    await user.click(apps)
    expect(apps).toHaveAttribute('aria-expanded', 'false')
    expect(within(table).getByText('legivent-api')).not.toBeVisible()
    expect(JSON.parse(localStorage.getItem('quiet.source-groups.collapsed') ?? '[]')).toEqual([
      'compose:legivent-os-local-apps',
    ])
    await user.click(apps)
    expect(within(table).getByText('legivent-api')).toBeVisible()

    // Group kind filter: Standalone only, then Compose / Stack only.
    await user.click(screen.getByRole('tab', { name: 'Standalone' }))
    expect(within(table).queryByText('legivent-api')).not.toBeInTheDocument()
    expect(within(table).getByText('redis')).toBeInTheDocument()
    expect(within(table).queryByText('traefik')).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Compose / Stack' }))
    expect(within(table).getByText('legivent-api')).toBeInTheDocument()
    expect(within(table).queryByText('redis')).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'All' }))

    // Erroring tab: only order-worker.
    await user.click(await screen.findByRole('tab', { name: 'Erroring 1' }))
    expect(within(table).queryByText('legivent-api')).not.toBeInTheDocument()
    expect(within(table).getByText('order-worker')).toBeInTheDocument()
  })

  it('while the sources load: skeletons, not "Nothing connected yet"', async () => {
    let release = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const inner = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/sources') await gate
        return inner(url, init)
      }),
    )
    renderAt('/sources')
    expect(await screen.findByTestId('sources-loading', {}, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.queryByText('Nothing connected yet')).not.toBeInTheDocument()
    release()
    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(screen.queryByTestId('sources-loading')).not.toBeInTheDocument()
  })

  it('the Erroring tab says "checking" while error rates load, not "No sources match"', async () => {
    const user = userEvent.setup()
    let release = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const inner = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.startsWith('/api/stream/stats')) await gate
        return inner(url, init)
      }),
    )
    renderAt('/sources')
    const table = await screen.findByRole('table', {}, { timeout: 5000 })
    await user.click(screen.getByRole('tab', { name: 'Erroring 0' }))
    expect(within(table).queryByText('No sources match.')).not.toBeInTheDocument()
    expect(within(table).getByRole('status')).toHaveTextContent('Checking error rates')
    release()
    expect(await within(table).findByText('order-worker')).toBeInTheDocument()
    expect(within(table).queryByText('legivent-api')).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Erroring 1' })).toBeInTheDocument()
  })

  it('a collapsed group still counts toward the Erroring tab', async () => {
    const user = userEvent.setup()
    localStorage.setItem('quiet.source-groups.collapsed', JSON.stringify(['compose:legivent-os-local-apps']))
    renderAt('/sources')
    expect(await screen.findByRole('tab', { name: 'Erroring 1' }, { timeout: 5000 })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Erroring 1' }))
    expect(screen.queryByText('No sources match.')).not.toBeInTheDocument()
  })

  it('the sidebar nests sources under collapsible group headers', async () => {
    const user = userEvent.setup()
    renderAt('/sources')
    const group = await screen.findByRole('region', { name: 'legivent-os-local-apps' }, { timeout: 5000 })
    expect(within(group).getByRole('link', { name: /legivent-api/ })).toBeInTheDocument()
    expect(within(group).getByRole('link', { name: /order-worker/ })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Ingest' })).toHaveTextContent('traefik')
    await user.click(within(group).getByRole('button', { expanded: true }))
    expect(within(group).queryByRole('link', { name: /legivent-api/ })).not.toBeInTheDocument()
    // Collapse all from the SOURCES heading, then expand all again.
    await user.click(screen.getAllByRole('button', { name: 'Collapse all groups' })[0])
    expect(screen.getByRole('region', { name: 'Ingest' })).not.toHaveTextContent('traefik')
    await user.click(screen.getAllByRole('button', { name: 'Expand all groups' })[0])
    expect(screen.getByRole('region', { name: 'Ingest' })).toHaveTextContent('traefik')
  })

  it('a collapsed group header shows member dots; group actions search the group and ignore it', async () => {
    const user = userEvent.setup()
    const router = renderAt('/sources')
    const table = await screen.findByRole('table', {}, { timeout: 5000 })
    const apps = within(table).getByRole('button', { name: /^legivent-os-local-apps ·/ })
    await user.click(apps)
    expect(within(apps).getAllByTestId('group-dots')).toHaveLength(1)
    expect(within(table).getByText('compose')).toBeInTheDocument()
    expect(within(table).getByText('push')).toBeInTheDocument()

    await user.click(within(table).getByRole('button', { name: 'legivent-os-local-apps actions' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Ignore all 2 sources' }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: 'Ignore 2 sources' }))
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith('/api/settings/sources/'))).toHaveLength(2))
    expect(calls.find((c) => c.url === '/api/settings/sources/order-worker')?.body).toMatchObject({
      paused: true,
      hidden: true,
    })

    await user.click(within(table).getByRole('button', { name: 'Search legivent-os-local-apps · 24h' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/search'))
    expect(router.state.location.search).toMatchObject({ source: 'legivent-api,order-worker', range: '24h' })
  })

  it('?group= shows one group with a note and Show all', async () => {
    const user = userEvent.setup()
    renderAt('/sources?group=compose%3Alegivent-os-local-apps')
    const table = await screen.findByRole('table', {}, { timeout: 5000 })
    expect(within(table).getByText('legivent-api')).toBeInTheDocument()
    expect(within(table).queryByText('redis')).not.toBeInTheDocument()
    expect(screen.getByText(/2 of 4 sources · hiding/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Show all/ }))
    expect(await within(table).findByText('redis')).toBeInTheDocument()
  })
})

describe('stream source picker (03.8)', () => {
  it('lists sources by group, folds with the arrow keys and streams one source on enter', async () => {
    vi.stubGlobal(
      'WebSocket',
      class {
        onopen = null
        onmessage = null
        onclose = null
        close() {}
      },
    )
    const user = userEvent.setup()
    const router = renderAt('/?source=legivent-api')
    await user.click(await screen.findByRole('button', { name: 'Pick a source' }, { timeout: 5000 }))
    const list = await screen.findByRole('listbox', { name: 'Sources' })
    expect(within(list).getByRole('button', { name: /^legivent-os-local-apps ·/ })).toBeInTheDocument()
    expect(within(list).getByRole('option', { name: /legivent-api/ })).toHaveAttribute('aria-selected', 'true')
    const filter = screen.getByRole('textbox', { name: 'Filter sources' })
    await user.type(filter, 'order')
    expect(within(list).queryByRole('option', { name: /redis/ })).not.toBeInTheDocument()
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(router.state.location.search).toMatchObject({ source: 'order-worker' }))
  })
})

describe('source detail (06.2 / 06.4 / 06.5)', () => {
  it('overview: three metric cards from the totals, worded from the data, and the routes table (01.1)', async () => {
    const user = userEvent.setup()
    const router = renderAt('/sources/legivent-api')
    const requests = await screen.findByRole('region', { name: 'Requests' }, { timeout: 5000 })
    await waitFor(() => expect(requests).toHaveTextContent('2,310'))
    expect(requests).toHaveTextContent('rpm · +4% vs prev 1h')
    expect(screen.getByRole('region', { name: 'Server errors' })).toHaveTextContent('0.41%')
    expect(screen.getByRole('region', { name: 'Latency' })).toHaveTextContent('212ms')
    // Weighted lines (requests > request lines): the source line says so.
    expect(
      screen.getByText(/13,860 request lines in the last 1h · sampled lines weighted by sample_rate/),
    ).toBeInTheDocument()
    const table = await screen.findByRole('table')
    expect(within(table).getByText('8.3%')).toHaveClass('text-err')
    expect(within(table).getByText('3.4s')).toHaveClass('text-err')
    await user.click(within(table).getByRole('row', { name: 'GET /api/v1/orders' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(router.state.location.search).toMatchObject({ source: 'legivent-api', q: 'request.route:"/api/v1/orders"' })
  })

  it('every line kept: the source line says there is no sampling', async () => {
    metricsFor = () => metricsFixture({ summary: { requests: 13_860 } })
    renderAt('/sources/legivent-api')
    expect(await screen.findByText(/every line kept \(no sampling\)/, {}, { timeout: 5000 })).toBeInTheDocument()
  })

  it('lines but no requests: not enough structure, with what metrics need (01.3)', async () => {
    metricsFor = () =>
      metricsFixture({
        summary: { request_lines: 0, requests: 0, timed: 0, err5: null, err4: null, p50: null, p95: null, p99: null },
      })
    renderAt('/sources/order-worker')
    expect(await screen.findByText('Not enough structure for metrics yet', {}, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getAllByText('needs status_code')).toHaveLength(2)
    expect(screen.getByRole('region', { name: 'What metrics need' })).toHaveTextContent('status_code')
    expect(screen.getByRole('region', { name: 'One line per request' })).toHaveTextContent('"sample_rate": 0.1')
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('sampled without sample_rate: a banner that can be hidden for the source (01.6)', async () => {
    const user = userEvent.setup()
    metricsFor = () => metricsFixture({ summary: { requests: 13_860, unweighted: 11_000 } })
    renderAt('/sources/legivent-api')
    const banner = await screen.findByRole('status', { name: 'Sampled without sample_rate' }, { timeout: 5000 })
    expect(banner).toHaveTextContent('79% of request lines')
    expect(screen.getByRole('region', { name: 'Requests' })).toHaveTextContent('~2,310')
    await user.click(within(banner).getByRole('button', { name: 'Hide for this source' }))
    expect(screen.queryByRole('status', { name: 'Sampled without sample_rate' })).toBeNull()
    expect(localStorage.getItem('quiet.metrics.unweighted-hidden.legivent-api')).toBe('1')
  })

  it('a source that started sending sample_rate: the banner says since when, not that it never does', async () => {
    const base = metricsFixture({ summary: { requests: 13_860, unweighted: 9_000 } })
    // The first 40 minutes carry lines without a rate; the last 20 all have one.
    metricsFor = () => ({ ...base, steps: base.steps.map((st, i) => ({ ...st, unweighted: i < 40 ? 200 : 0 })) })
    renderAt('/sources/legivent-api')
    const banner = await screen.findByRole('status', { name: 'Sampled without sample_rate' }, { timeout: 5000 })
    expect(banner).toHaveTextContent(/Lines since \d\d:\d\d carry sample_rate/)
    expect(banner).toHaveTextContent('Earlier lines in this window were sampled without it')
    expect(within(banner).queryByRole('link', { name: 'Open Logging setup' })).toBeNull()
  })

  it('a deploy followed by errors: the banner, before/after routes and a way to its lines (01.2)', async () => {
    const user = userEvent.setup()
    const at = Math.floor((NOW - 25 * MIN) / MIN) * MIN
    impactFor = () => ({
      deploy: { at, version: '3f9a2c1d9e0b', previous: '8b1e07d44a21', field: 'commit_sha' },
      err5_before: 0.003,
      err5_after: 0.019,
      p95_before: 212,
      p95_after: 356,
      errors: true,
      first_line_at: at + 11_000,
      first_error_at: at + 51_000,
      routes: [
        {
          method: 'GET',
          route: '/api/v1/reports/:id',
          no_route: false,
          err5_before: 0,
          err5_after: 0.61,
          p95_before: 1100,
          p95_after: 3400,
          change: 'new_errors',
        },
        {
          method: 'GET',
          route: '/api/v1/orders',
          no_route: false,
          err5_before: 0,
          err5_after: 0,
          p95_before: 58,
          p95_after: 61,
          change: 'no_change',
        },
      ],
    })
    const router = renderAt('/sources/legivent-api')
    const banner = await screen.findByRole('status', { name: 'After a deploy' }, { timeout: 5000 })
    expect(banner).toHaveTextContent(/Errors started 40 s after the \d\d:\d\d deploy \(8b1e07d → 3f9a2c1\)/)
    expect(banner).toHaveTextContent('5xx went from 0.30% to 1.9% and p95 from 212 ms to 356 ms.')
    expect(screen.getByRole('region', { name: 'Server errors' })).toHaveTextContent(/5xx · was 0.30% before \d\d:\d\d/)
    expect(screen.getByRole('region', { name: 'Latency' })).toHaveTextContent(/p95 · was 212ms before/)
    const table = await screen.findByRole('table')
    expect(within(table).getByText('new errors')).toBeInTheDocument()
    expect(within(table).getByText('no change')).toBeInTheDocument()
    await user.click(within(banner).getByText(/Open stream at/))
    await waitFor(() => expect(router.state.location.pathname).toBe('/search'))
    expect(router.state.location.search).toMatchObject({
      source: 'legivent-api',
      at: at + 11_000,
      order: 'oldest',
      view: 'lines',
    })
  })

  it('jobs tab: four figures, jobs per minute with the spike named, and the jobs table (02.1)', async () => {
    const user = userEvent.setup()
    jobsFor = () => jobsFixture()
    const router = renderAt('/sources/order-worker?tab=jobs')
    const failed = await screen.findByRole('region', { name: 'Failed' }, { timeout: 5000 })
    await waitFor(() => expect(failed).toHaveTextContent('3.1%'))
    expect(failed).toHaveTextContent('342 final failures')
    expect(screen.getByRole('region', { name: 'Retries' })).toHaveTextContent('notify_job is 83% of them')
    expect(screen.getByRole('region', { name: 'Queue wait p95' })).toHaveTextContent('p50 300ms · from queue_wait_ms')
    expect(screen.getByText(/notify_job · provider_502 spike · 214 failures/)).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Jobs 2' })).toHaveAttribute('aria-selected', 'true')
    const table = screen.getByRole('table')
    expect(within(table).getByText('4.6%')).toHaveClass('text-err')
    await user.click(within(table).getByRole('row', { name: 'notify_job' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/search'))
    expect(router.state.location.search).toMatchObject({
      source: 'order-worker',
      q: 'flow:"notify_job"',
      view: 'lines',
    })
  })

  it('errors tab: groups, the first one open with its frames, affected routes and latest line (03.1)', async () => {
    const user = userEvent.setup()
    errorsFor = () => errorsFixture()
    const router = renderAt('/sources/legivent-api?tab=errors&window=24h')
    const panel = await screen.findByRole('complementary', { name: /Error group: TypeError/ }, { timeout: 5000 })
    expect(screen.getByRole('tab', { name: 'Errors 2' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText(/46 events in 24h/)).toBeInTheDocument()
    await waitFor(() => expect(panel).toHaveTextContent('fp_3e91c0 · 41 events · since'))
    expect(panel).toHaveTextContent('at ReportBuilder.build (build.ts:118:31)')
    expect(panel).toHaveTextContent('common field: dealer.id = 88')
    expect(panel).toHaveTextContent('31 of 41')
    expect(panel).toHaveTextContent('3.4s · deploy 3f9a2c1')
    const table = screen.getByRole('table')
    expect(within(table).getByText('src/reports/build.ts:118 · 1 route · 500')).toBeInTheDocument()

    // 03.3: a group without a stack shows what its line says.
    await user.click(within(table).getByRole('row', { name: nostack.title }))
    await waitFor(() => expect(router.state.location.search).toMatchObject({ group: 'fp_9a17d4' }))
    const other = await screen.findByRole('complementary', { name: /Error group: paystack/ })
    await waitFor(() => expect(other).toHaveTextContent('What the line says · no error.stack on these lines'))
    expect(within(other).getByText('PROVIDER_UNAVAILABLE').tagName).toBe('DD')
    expect(other).toHaveTextContent('first seen')

    await user.click(within(other).getByRole('button', { name: 'Filter stream' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(router.state.location.search).toMatchObject({
      source: 'legivent-api',
      q: 'error.message:"paystack: upstream 503"',
    })
  })

  it('muting a group sends it to Muted, where it says who muted it and offers unmute (03.2)', async () => {
    const user = userEvent.setup()
    errorsFor = () => errorsFixture()
    renderAt('/sources/legivent-api?tab=errors')
    const panel = await screen.findByRole('complementary', { name: /Error group: TypeError/ }, { timeout: 5000 })
    // What the server answers once the group is muted.
    errorsFor = () =>
      errorsFixture({
        open: [nostack],
        muted: [
          groupRow({ mute: { at: NOW - 3 * 86_400_000, by: 'kwaame', note: 'flaky clients', reopen_per_bar: 4 } }),
        ],
        muted_events: 41,
      })
    await user.click(within(panel).getByRole('button', { name: 'Mute group' }))
    await waitFor(() =>
      expect(calls).toContainEqual({
        url: '/api/sources/legivent-api/errors/fp_3e91c0/mute',
        method: 'POST',
        body: { note: null },
      }),
    )
    await user.click(await screen.findByRole('button', { name: /^Muted/ }))
    const muted = await screen.findByRole('complementary', { name: /Error group: TypeError/ }, { timeout: 5000 })
    await waitFor(() => expect(muted).toHaveTextContent('Muted by kwaame on'))
    expect(muted).toHaveTextContent('“flaky clients”. Comes back if it doubles.')
    expect(muted).toHaveTextContent('unmutes at 2× rate')
    expect(screen.getByText(/Muting only hides the group from Open/)).toBeInTheDocument()
    await user.click(within(muted).getByRole('button', { name: 'Unmute' }))
    await waitFor(() =>
      expect(calls).toContainEqual({
        url: '/api/sources/legivent-api/errors/fp_3e91c0/mute',
        method: 'DELETE',
        body: null,
      }),
    )
  })

  it('no errors in the window: what came in, the last error, and the way to the last 24h (03.5)', async () => {
    const user = userEvent.setup()
    errorsFor = () =>
      errorsFixture({
        open: [],
        open_events: 0,
        muted: [groupRow({ mute: { at: NOW - 86_400_000, by: 'kwaame', note: null, reopen_per_bar: 1 } })],
        muted_events: 38,
        last_error: { title: 'TypeError: Cannot read properties of undefined', at: NOW - 2 * 3_600_000 },
        groups_24h: 5,
      })
    const router = renderAt('/sources/legivent-api?tab=errors')
    const none = await screen.findByRole('region', { name: 'No errors' }, { timeout: 5000 })
    expect(none).toHaveTextContent('No errors in the last hour')
    expect(none).toHaveTextContent('13,860 request lines came in and none had an error or a 5xx.')
    expect(none).toHaveTextContent('The last error was TypeError: Cannot read properties of undefined, at')
    expect(none).toHaveTextContent('Muted groups are not counted here; 38 muted events came in this hour.')
    expect(screen.getByRole('tab', { name: 'Errors 0' })).toBeInTheDocument()
    await user.click(within(none).getByRole('button', { name: 'Show last 24h · 5 groups' }))
    await waitFor(() => expect(router.state.location.search).toMatchObject({ window: '24h' }))
  })

  it('fields tab: type, coverage, distinct values, an example and what quiet uses each for (04.1)', async () => {
    const user = userEvent.setup()
    const router = renderAt('/sources/legivent-api?tab=fields')
    const card = await screen.findByRole('region', { name: 'Fields' }, { timeout: 5000 })
    await waitFor(() =>
      expect(card).toHaveTextContent('13 fields · 41,580 lines in the last 1h · read from the newest 5K'),
    )
    expect(screen.getByRole('tab', { name: 'Fields 13' })).toHaveAttribute('aria-selected', 'true')
    const id = within(card).getByRole('row', { name: 'request_id' })
    expect(id).toHaveTextContent('41,580')
    expect(id).toHaveTextContent('join key')
    expect(within(card).getByRole('row', { name: 'duration_ms' })).toHaveTextContent('—')
    expect(within(card).getByRole('row', { name: 'order.total' })).toHaveClass('bg-warn-bg')
    // Ten rows, then the rest behind "Show 3 more fields".
    expect(within(card).queryByRole('row', { name: 'extra.f7' })).toBeNull()
    await user.click(within(card).getByRole('button', { name: 'Show 3 more fields' }))
    expect(within(card).getByRole('row', { name: 'extra.f7' })).toBeInTheDocument()
    // Contract / Custom, and a filter.
    await user.click(within(card).getByRole('button', { name: 'Custom 10' }))
    expect(within(card).queryByRole('row', { name: 'request_id' })).toBeNull()
    await user.type(within(card).getByRole('textbox', { name: 'Filter fields' }), 'plan')
    expect(
      within(card)
        .getAllByRole('row')
        .filter((r) => r.getAttribute('aria-label')),
    ).toHaveLength(1)
    // A field opens the stream filtered to the lines that carry it.
    await user.click(within(card).getByRole('row', { name: 'user.plan' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/'))
    expect(router.state.location.search).toMatchObject({ source: 'legivent-api', q: 'user.plan:*' })
  })

  it('a pure worker opens on Jobs instead of not enough structure (02.2)', async () => {
    jobsFor = () => jobsFixture()
    metricsFor = () =>
      metricsFixture({
        summary: { request_lines: 0, requests: 0, timed: 0, err5: null, err4: null, p50: null, p95: null, p99: null },
      })
    renderAt('/sources/order-worker')
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Jobs 2' })).toHaveAttribute('aria-selected', 'true'), {
      timeout: 5000,
    })
    expect(screen.queryByText('Not enough structure for metrics yet')).toBeNull()
  })

  it('a source with requests and jobs: the jobs card under the routes, and a way to the tab (02.2)', async () => {
    const user = userEvent.setup()
    jobsFor = () => jobsFixture()
    const router = renderAt('/sources/legivent-api')
    const card = await screen.findByRole('region', { name: 'Jobs' }, { timeout: 5000 })
    expect(card).toHaveTextContent('2 jobs · notifications · 1 failing')
    await user.click(within(card).getByRole('button', { name: 'Open Jobs tab' }))
    await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: 'jobs' }))
  })

  it('nothing in the window: zero, dashes, and a wider window to try (01.7)', async () => {
    const user = userEvent.setup()
    metricsFor = () =>
      metricsFixture({
        summary: {
          rpm: 0,
          prev_rpm: null,
          requests: 0,
          request_lines: 0,
          lines: 0,
          timed: 0,
          err5: null,
          err4: null,
          p50: null,
          p95: null,
          p99: null,
        },
      })
    const router = renderAt('/sources/legivent-api')
    expect(await screen.findByText('No requests in the last hour', {}, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Server errors' })).toHaveTextContent('no requests to rate')
    await user.click(screen.getByRole('button', { name: 'Show last 24h' }))
    await waitFor(() => expect(router.state.location.search).toMatchObject({ window: '24h' }))
  })

  it('filling in after an upgrade: progress, and the uncounted part hatched (01.4)', async () => {
    const counted = NOW - 30 * MIN
    metricsFor = () =>
      metricsFixture({
        counted_from: counted,
        backfill: { hours_done: 10, hours_total: 24, lines: 412_000, eta_ms: 180_000 },
      })
    renderAt('/sources/legivent-api')
    const banner = await screen.findByRole('status', { name: 'Counting stored lines' }, { timeout: 5000 })
    expect(banner).toHaveTextContent('10 of 24 hours · 412K lines · about 3 min left')
    expect(within(banner).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '10')
    expect(screen.getAllByText('filling in').length).toBeGreaterThan(0)
  })

  it('a zoom from the URL: the range pill, and Reset (or Esc) goes back to the window (01.5)', async () => {
    const user = userEvent.setup()
    const from = NOW - 20 * MIN
    const router = renderAt(`/sources/legivent-api?from=${from}&to=${from + 12 * MIN}`)
    expect(
      await screen.findByText(/zoomed to .* by dragging across a chart/, {}, { timeout: 5000 }),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    await waitFor(() => expect(router.state.location.search).not.toHaveProperty('from'))
  })

  it('remove needs the name typed, then removes the source and revokes its token in one step; Undo restores (06.4)', async () => {
    const success = vi.spyOn(toast, 'success')
    const user = userEvent.setup()
    const router = renderAt('/sources/legivent-api')
    await user.click(await screen.findByRole('button', { name: /Remove$/ }, { timeout: 5000 }))
    const dialog = await screen.findByRole('dialog')
    const go = within(dialog).getByRole('button', { name: /Remove source/ })
    expect(go).toBeDisabled()
    // Only the token bound to this source is offered (on by default), not the any-source one.
    const sw = await within(dialog).findByRole('switch', { name: 'Also revoke its token' })
    expect(sw).toBeChecked()
    expect(dialog).toHaveTextContent('qi_••••77e0')
    expect(dialog).not.toHaveTextContent('qi_••••1a2b')
    await user.type(within(dialog).getByRole('textbox', { name: 'Confirm remove' }), 'legivent-api')
    await user.click(go)
    await waitFor(() =>
      expect(calls).toContainEqual({
        url: '/api/sources/legivent-api/remove',
        method: 'POST',
        body: { confirm: 'legivent-api', revoke_tokens: true },
      }),
    )
    expect(calls.some((c) => c.url === '/api/storage/purge')).toBe(false)
    await waitFor(() => expect(router.state.location.pathname).toBe('/sources'))
    const removed = success.mock.calls.find((c) => c[0] === 'Removed legivent-api')?.[1]
    expect(removed?.description).toBe('1K stored lines deleted · token qi_••••77e0 revoked; new lines are dropped.')

    // Undo: the token is restored and the settings put back.
    removed?.button?.onClick()
    await waitFor(() =>
      expect(calls).toContainEqual(expect.objectContaining({ url: '/api/ingest-tokens/7/restore', method: 'POST' })),
    )
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          url: '/api/settings/sources/legivent-api',
          method: 'PUT',
          body: expect.objectContaining({ paused: false, hidden: false }),
        }),
      ),
    )
  })

  it('turning the switch off keeps the token', async () => {
    const user = userEvent.setup()
    renderAt('/sources/legivent-api')
    await user.click(await screen.findByRole('button', { name: /Remove$/ }, { timeout: 5000 }))
    const dialog = await screen.findByRole('dialog')
    await user.click(await within(dialog).findByRole('switch', { name: 'Also revoke its token' }))
    await user.type(within(dialog).getByRole('textbox', { name: 'Confirm remove' }), 'legivent-api')
    await user.click(within(dialog).getByRole('button', { name: /Remove source/ }))
    await waitFor(() =>
      expect(calls).toContainEqual(
        expect.objectContaining({
          url: '/api/sources/legivent-api/remove',
          body: { confirm: 'legivent-api', revoke_tokens: false },
        }),
      ),
    )
  })

  it('the rejected tab shows dropped records by reason (06.6); malformed lines have their own tab', async () => {
    const user = userEvent.setup()
    renderAt('/sources/legivent-api?tab=rejected')
    expect(await screen.findByText('Rejected 15 min', {}, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByText('Dropped 24h')).toBeInTheDocument()
    expect(screen.getByText('11')).toBeInTheDocument()
    expect(screen.getByText('payloads not stored')).toBeInTheDocument()
    expect(screen.getByText('size limit')).toBeInTheDocument()
    expect(screen.getByText('cut')).toBeInTheDocument()
    expect(screen.getByText('text policy')).toBeInTheDocument()
    expect(screen.getByText('not stored')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /6 malformed lines .* Malformed tab/ }))
    expect(await screen.findByRole('tab', { name: 'Malformed 6', selected: true })).toBeInTheDocument()
    expect(await screen.findByText('Error: paystack transfer timed out after 2000ms')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /paystack transfer/ })).toHaveAttribute('href', '/line/41')
  })
})

describe('⌘K with groups (03.9)', () => {
  it('shows sources under their group and a Groups section that opens Sources filtered', async () => {
    const user = userEvent.setup()
    const router = renderAt('/sources')
    await screen.findByRole('table', {}, { timeout: 5000 })
    await user.click(screen.getByRole('button', { name: /Jump to/ }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByRole('combobox'), 'worker')
    expect(await within(dialog).findByText('Groups')).toBeInTheDocument()
    await user.click(within(dialog).getByText('show on Sources'))
    await waitFor(() => expect(router.state.location.search).toMatchObject({ group: 'compose:legivent-os-local-apps' }))
  })
})
