import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Health, LintReport, SettingsResponse, SourceInfo } from '@/gen'
import { BASE_PROMPT, PACKS, promptFor, promptSections, SETUP_DEFAULTS, STACKS } from '@/lib/guide'
import { INSTALL_COMMAND } from '@/lib/skill'
import { makeQueryClient, Providers } from '@/providers'
import { makeRouter } from '@/router'
import { owner, seedAuth } from '@/test/auth'

const H = 3_600_000
const NOW = Date.now()

const source = (name: string, over: Partial<SourceInfo> = {}): SourceInfo => ({
  name,
  kind: 'docker',
  containers: [],
  group: null,
  group_kind: null,
  lines: 10,
  last_ts: NOW,
  display_name: null,
  hidden: false,
  paused: false,
  ...over,
})

const health: Health = {
  ok: true,
  version: '0.1.0',
  started: 0,
  docker: { state: 'connected', containers: 3, endpoint: '/var/run/docker.sock', engine: null },
  store: 'sqlite',
  retention_ms: 24 * H,
  disk_bytes: 0,
  stored_lines: 0,
  oldest: null,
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

const report = (src: string): LintReport => ({
  source: src,
  sampled: 420,
  passed: 2,
  applicable: 3,
  checks: [
    {
      id: 'json',
      title: 'JSON lines',
      status: 'pass',
      share: 1,
      detail: '420 of 420 records parse',
      fix: '',
      failing: [],
    },
    {
      id: 'canonical',
      title: 'One completion event per request',
      status: 'fail',
      share: 0.2,
      detail: '12 of 60 requests · 31 with more than one',
      fix: 'Let middleware build one event per request and emit it once when the response completes.',
      failing: [],
    },
    { id: 'level', title: 'level', status: 'pass', share: 1, detail: '420 of 420 records', fix: '', failing: [] },
    {
      id: 'job_id',
      title: 'job_id on job records',
      status: 'na',
      share: null,
      detail: 'no job records in the sample',
      fix: '',
      failing: [],
    },
    {
      id: 'error_object',
      title: 'Typed error fields',
      status: 'fail',
      share: 0.12,
      detail: '1568 errors are strings or stringified JSON · 214 of 1782 typed',
      fix: 'Make `error` an object.',
      failing: [
        {
          line_id: 7,
          ts: 1_792_000_000_000,
          note: 'error is a string',
          excerpt: '{"level":"error","error":"paystack timed out","authorization":"[REDACTED]"}',
        },
      ],
    },
    {
      id: 'flow',
      title: 'flow on request lines',
      status: 'review',
      share: 0.96,
      detail: '212 lines on GET /tickets/:id have no flow',
      fix: 'Name each route.',
      failing: [],
    },
    {
      id: 'sample_reason',
      title: 'sample_reason on every line',
      status: 'fail',
      share: 0,
      detail: '0 of 420 records',
      fix: 'Write sample_reason.',
      failing: [],
    },
    {
      id: 'secrets',
      title: 'Sensitive-value scan',
      status: 'review',
      share: null,
      detail: 'no patterns found; this is not a privacy guarantee',
      fix: '',
      failing: [],
    },
  ],
  phases_seen: [
    'layout',
    'request_id',
    'request_event',
    'flow',
    'breadcrumbs',
    'errors',
    'levels',
    'headers',
    'redaction',
  ],
})

let sources: SourceInfo[]
let lintCalls: string[]

class FakeSocket {
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  constructor(public url: string) {
    queueMicrotask(() => {
      this.onopen?.()
      this.onmessage?.({ data: JSON.stringify({ type: 'backlog', lines: [] }) })
    })
  }
  close() {}
}

beforeEach(() => {
  sources = [source('legivent-api'), source('order-worker')]
  lintCalls = []
  localStorage.clear()
  sessionStorage.clear()
  vi.stubGlobal('WebSocket', FakeSocket)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
      if (url.startsWith('/api/health')) return json(health)
      if (url === '/api/sources') return json({ sources })
      if (url === '/api/settings') return json(settings)
      const m = url.match(/^\/api\/sources\/([^/]+)\/lint/)
      if (m) {
        const name = decodeURIComponent(m[1])
        lintCalls.push(name)
        return json(report(name))
      }
      return json({ error: 'nope' }, 404)
    }),
  )
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function renderAt(path: string) {
  const client = makeQueryClient()
  seedAuth(client, owner)
  const router = makeRouter(createMemoryHistory({ initialEntries: [path] }), client)
  render(
    <Providers client={client}>
      <RouterProvider router={router} />
    </Providers>,
  )
  return { router }
}

// The prompt still backs Sources → a source → Logging setup.
describe('agent prompt', () => {
  it('the copies in src/guide match docs/', () => {
    for (const f of ['agent-logging-prompt.md', 'logging-product-templates.md']) {
      const docs = readFileSync(resolve(__dirname, `../../../docs/${f}`), 'utf8')
      const copy = readFileSync(resolve(__dirname, `../guide/${f}`), 'utf8')
      expect(copy).toBe(docs)
    }
    expect(BASE_PROMPT.startsWith('You are adding canonical logging')).toBe(true)
  })

  it('puts the stack notes right before Done when, for every stack', () => {
    for (const s of STACKS) {
      const text = promptFor(s.id, SETUP_DEFAULTS)
      const titles = promptSections(text).map((x) => x.title)
      expect(titles[0]).toBe('Reviewed inputs')
      expect(titles.slice(-2)).toEqual([`Stack notes (${s.label})`, 'Done when'])
      expect(text).toContain(BASE_PROMPT.slice(0, 200))
      for (const n of s.notes) expect(text).toContain(n)
    }
    expect(promptFor('node', SETUP_DEFAULTS)).not.toContain('TypeScript · Elysia')
  })

  it('reviewed inputs carry the setup; goals make sampling goal-aware', () => {
    const plain = promptFor('bun', SETUP_DEFAULTS)
    expect(plain).toContain('Goals: none configured. Do not invent targets')
    expect(plain).toContain('Ordinary-completion sample rate: 100% (keep every event)')
    expect(plain).toContain("Adapt Boris Tane's") // the paragraph after the inputs survives
    expect(plain).toContain('Always keep recorded errors')

    const pack = PACKS.find((p) => p.name === 'Event ticketing')
    expect(PACKS).toHaveLength(20)
    expect(pack?.goals.map((g) => g.key)).toEqual(['tickets-checkout', 'tickets-ready', 'tickets-checkin'])
    const text = promptFor('bun', {
      ...SETUP_DEFAULTS,
      app: 'legivent-api / production',
      sample: 10,
      alsoHide: 'payment.card_number, customer.pin',
      goals: [
        {
          id: 'a',
          key: 'orders-fast',
          name: 'Orders finish quickly',
          appliesTo: 'Order requests',
          scope: 'legivent-api · POST /api/v1/orders',
          kind: 'request',
          matters: 'speed_success',
          op: 'under',
          limit: 500,
          unit: 'ms',
          target: 99.9,
          period: 30,
          timing: '',
          rules: '',
          exclusions: '',
        },
      ],
    })
    expect(text).toContain('Language/framework: TypeScript / Elysia; detect installed version')
    expect(text).toContain('Service/environment: legivent-api / production')
    expect(text).toContain('Goal 1 — orders-fast — Orders finish quickly')
    expect(text).toContain('Good: completed response, status <400, no recorded error, duration <500 ms')
    expect(text).toContain('Target: 99.9% over rolling 30 days')
    expect(text).toContain(
      'Redact: passwords, tokens, API keys, authorization, cookies and any configured fields; payment.card_number, customer.pin',
    )
    expect(text).toContain('Keep the rest at 10%.')
    expect(text).not.toContain('Always keep recorded errors')
  })
})

describe('Guide (v0.1.2-11.x)', () => {
  it('the sidebar opens the overview: four steps, the skill and quick links', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/settings')
    await user.click(await screen.findByRole('link', { name: 'Guide' }))
    expect(await screen.findByRole('heading', { name: 'How to use quiet' })).toBeInTheDocument()
    expect(router.state.location.pathname).toBe('/guide')
    for (const t of ['Connect a source', 'Watch the stream', 'Open a line as a flow', 'Read the field card'])
      expect(screen.getByRole('region', { name: t })).toBeInTheDocument()
    const skill = screen.getByRole('region', { name: 'Set up logging with the skill' })
    expect(skill).toHaveTextContent('16 phases')
    expect(skill).toHaveTextContent(INSTALL_COMMAND)
    expect(skill).toHaveTextContent('Elysia · Hono · Django + DRF ready · Gin next')
    expect(screen.getByRole('link', { name: /Verify my logs.*script in your repo/ })).toBeInTheDocument()
    await user.click(within(skill).getByRole('button', { name: /See the phases/ }))
    await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: 'setup' }))
  })

  it('Copy install command copies the command and says so', async () => {
    const user = userEvent.setup()
    renderAt('/guide')
    const header = await screen.findByRole('heading', { name: 'How to use quiet' })
    await user.click(
      within(header.closest('header') as HTMLElement).getByRole('button', { name: /Copy install command/ }),
    )
    expect(await navigator.clipboard.readText()).toBe(INSTALL_COMMAND)
    expect(await screen.findByText('Install command copied')).toBeInTheDocument()
  })

  it('⌘⇧C copies the install command from anywhere; plain ⌘C is left alone', async () => {
    const user = userEvent.setup()
    renderAt('/sources')
    await screen.findByRole('link', { name: 'Guide' })
    await navigator.clipboard.writeText('untouched')
    await user.keyboard('{Meta>}c{/Meta}')
    expect(await navigator.clipboard.readText()).toBe('untouched')
    await user.keyboard('{Meta>}{Shift>}C{/Shift}{/Meta}')
    await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(INSTALL_COMMAND))
  })

  it('G H opens the guide and G L opens Verify', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/sources')
    await screen.findByRole('link', { name: 'Guide' })
    await user.keyboard('gh')
    await waitFor(() => expect(router.state.location.pathname).toBe('/guide'))
    await user.keyboard('gl')
    await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: 'verify' }))
    expect(await screen.findByRole('heading', { name: 'Verify your logs' })).toBeInTheDocument()
  })

  it('old tab links land on the new tabs', async () => {
    const { router } = renderAt('/guide?tab=agent&step=review')
    expect(await screen.findByRole('heading', { name: 'Set up logging' })).toBeInTheDocument()
    expect(router.state.location.search).toMatchObject({ tab: 'setup' })
  })

  it('Set up logging: the steps, and the phases the source shows', async () => {
    renderAt('/guide?tab=setup')
    expect(await screen.findByRole('heading', { name: 'Set up logging' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Install the skill' })).toHaveTextContent(INSTALL_COMMAND)
    expect(screen.getByRole('region', { name: 'Ask your agent to run it' })).toHaveTextContent('run quiet-logging')
    const progress = screen.getByRole('region', { name: 'Your progress' })
    await waitFor(() => expect(progress).toHaveTextContent('9 of 16phases seen'))
    expect(progress).toHaveTextContent('Next is Tail sampling')
    expect(progress).toHaveTextContent('legivent-api')
    const phases = screen.getByRole('region', { name: 'The phases' })
    expect(phases).toHaveTextContent("seen in legivent-api's lines")
    const rows = within(phases).getAllByRole('listitem')
    expect(rows).toHaveLength(16)
    expect(rows[8]).toHaveTextContent('Redactionpasswords, tokens, cookies → [REDACTED]seen')
    expect(rows[9]).toHaveAttribute('aria-current', 'step')
    expect(rows[9]).toHaveTextContent('Tail samplingsample_reason · failures always keptnext')
    expect(rows[10]).toHaveTextContent('not seen')
    expect(rows[14]).toHaveTextContent('in your repo')
    expect(rows[15]).toHaveTextContent('not yet')
    expect(screen.getByRole('region', { name: 'Frameworks' })).toHaveTextContent('Gin Gonext')
  })

  it('The line: the request line, levels and sample_reason', async () => {
    renderAt('/guide?tab=line')
    expect(await screen.findByRole('heading', { name: 'The line' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'A request line' })).toHaveTextContent('"sample_reason": "error"')
    expect(screen.getByRole('region', { name: 'sample_reason' })).toHaveTextContent('vital_operation_sampled')
    expect(screen.getByRole('region', { name: 'level' })).toHaveTextContent('Any 4xx or 5xx')
  })

  it('Verify: the script before rollout, quiet checks after, each naming a phase', async () => {
    const user = userEvent.setup()
    renderAt('/guide?tab=check')
    expect(await screen.findByRole('heading', { name: 'Verify your logs' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Before rollout' })).toHaveTextContent(
      'bun verify-logging.ts logging-probes.json',
    )
    const checks = await screen.findByRole('list', { name: 'Checks' })
    expect(lintCalls).toContain('legivent-api')
    const row = (name: string) => within(checks).getByRole('listitem', { name })
    expect(row('One line per request')).toHaveTextContent('Request event')
    expect(row('One line per request')).toHaveTextContent('→ run Request event again')
    expect(row('flow on matched routes')).toHaveTextContent('review')
    expect(row('flow on matched routes')).toHaveTextContent('212 lines on GET /tickets/:id have no flow')
    // The next phase isn't a failure yet.
    expect(row('sample_reason on every line')).toHaveTextContent("nextnot set up yet: it's the next phase")
    // No job lines: one n/a row stands in for them.
    expect(row('job_id on job lines')).toHaveTextContent('n/ano job records from this source yet')
    expect(within(checks).getAllByRole('listitem')).toHaveLength(8)
    expect(screen.getByText('· last 420 lines')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Source to check'), 'order-worker')
    await waitFor(() => expect(lintCalls).toContain('order-worker'))
  })

  it('ids & flows keep the v0.1.1 contract', async () => {
    renderAt('/guide?tab=ids')
    expect(await screen.findByRole('region', { name: 'Preserve native ids and their scope' })).toBeInTheDocument()
    expect(screen.queryByText(/globally unique/)).toBeNull()
    expect(screen.getAllByText('payout-88-1300').length).toBeGreaterThan(0)
  })

  it('the command palette opens the guide', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/sources')
    await user.click(await screen.findByRole('button', { name: /Jump to/ }))
    await user.click(await screen.findByRole('option', { name: /Open guide · The line/ }))
    await waitFor(() => expect(router.state.location.search).toMatchObject({ tab: 'line' }))
  })
})
