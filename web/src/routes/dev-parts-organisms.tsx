import { ArrowRightIcon, SearchIcon } from 'lucide-react'
import { useState } from 'react'
import { CELL_TONE, CellPair, CellRoute, type Column, DataTable } from '@/components/metrics/data-table'
import { type ErrorGroup, ErrorGroupPanel } from '@/components/metrics/error-group-panel'
import { FigureCard } from '@/components/metrics/figure-card'
import { Legend, LegendItem } from '@/components/metrics/legend'
import { PillToggle } from '@/components/metrics/pill-toggle'
import { ChartCard, SpikeCaption, StackedBars, type StackStep } from '@/components/metrics/stacked-bars'
import { TrendBars } from '@/components/metrics/trend-bars'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const noise = (i: number, seed: number) =>
  Math.round((Math.abs(Math.sin(i * 12.9898 + seed) * 43758.5453) % 1) * 100) / 100

const steps: StackStep[] = Array.from({ length: 60 }, (_, i) => {
  const spike = i >= 47 && i <= 56
  return {
    completed: 40 + Math.round(noise(i, 1) * 10),
    retried: 3 + Math.round(noise(i, 2) * 5) + (spike ? 5 : 0),
    failed: spike ? 10 + Math.round(noise(i, 3) * 6) : noise(i, 4) > 0.9 ? 2 : 0,
  }
})

type Route = {
  method: string
  path: string
  rpm: number
  e5: string
  e4: string
  p50: string
  p95: string
  slow?: boolean
  bad?: boolean
}
const routes: Route[] = [
  { method: 'GET', path: '/api/v1/orders', rpm: 812, e5: '0.0%', e4: '0.1%', p50: '36ms', p95: '58ms' },
  { method: 'GET', path: '/api/v1/orders/:id', rpm: 304, e5: '0.1%', e4: '1.2%', p50: '27ms', p95: '44ms' },
  {
    method: 'POST',
    path: '/api/v1/payments/charge',
    rpm: 96,
    e5: '1.1%',
    e4: '6.4%',
    p50: '118ms',
    p95: '410ms',
    slow: true,
  },
  { method: 'GET', path: '/api/v1/reports/:id', rpm: 12, e5: '8.3%', e4: '0.0%', p50: '1.2s', p95: '3.4s', bad: true },
]
const trend = (seed: number) => Array.from({ length: 24 }, (_, i) => 10 + Math.round(noise(i, seed) * 6))

const routeCols: Column<Route>[] = [
  {
    id: 'route',
    header: 'Route',
    cell: (r) => <CellRoute method={r.method} path={r.path} />,
  },
  { id: 'rpm', header: 'rpm', width: 64, align: 'right', cell: (r) => r.rpm },
  {
    id: 'e5',
    header: '5xx',
    width: 64,
    align: 'right',
    cell: (r) => <span className={r.bad ? CELL_TONE.err : r.slow ? CELL_TONE.warn : CELL_TONE.muted}>{r.e5}</span>,
  },
  { id: 'e4', header: '4xx', width: 64, align: 'right', cell: (r) => <span className={CELL_TONE.muted}>{r.e4}</span> },
  { id: 'p50', header: 'p50', width: 72, align: 'right', cell: (r) => <span className={CELL_TONE.soft}>{r.p50}</span> },
  {
    id: 'p95',
    header: 'p95',
    width: 72,
    align: 'right',
    cell: (r) => <span className={r.bad ? CELL_TONE.err : r.slow ? CELL_TONE.warn : undefined}>{r.p95}</span>,
  },
  {
    id: 'trend',
    header: 'Trend · 1h',
    width: 132,
    cell: (r) => (
      <span className="block pl-3">
        <TrendBars label={`${r.path}, last 1h`} values={trend(r.rpm)} />
      </span>
    ),
  },
]

type Job = {
  name: string
  queue: string
  done: string
  failed: number
  pct: string
  retries: string
  wait: string
  run: string
}
const jobs: Job[] = [
  {
    name: 'notify_job',
    queue: 'notifications',
    done: '6,420',
    failed: 312,
    pct: '4.6%',
    retries: '1,104',
    wait: '9.8s',
    run: '1.5s',
  },
  {
    name: 'order_delivery_job',
    queue: 'deliveries',
    done: '2,880',
    failed: 21,
    pct: '0.7%',
    retries: '188',
    wait: '1.1s',
    run: '820ms',
  },
  {
    name: 'send_push',
    queue: 'notifications',
    done: '830',
    failed: 0,
    pct: '0.0%',
    retries: '0',
    wait: '0.6s',
    run: '70ms',
  },
]
const jobCols: Column<Job>[] = [
  { id: 'job', header: 'Job · queue', cell: (j) => <CellPair main={j.name} note={j.queue} /> },
  { id: 'done', header: 'done /h', width: 64, align: 'right', cell: (j) => j.done },
  {
    id: 'failed',
    header: 'failed',
    width: 56,
    align: 'right',
    cell: (j) => <span className={j.failed ? CELL_TONE.err : CELL_TONE.muted}>{j.failed}</span>,
  },
  {
    id: 'pct',
    header: 'fail %',
    width: 56,
    align: 'right',
    cell: (j) => <span className={j.failed ? CELL_TONE.err : CELL_TONE.muted}>{j.pct}</span>,
  },
  {
    id: 'retries',
    header: 'retries',
    width: 60,
    align: 'right',
    cell: (j) => <span className={j.retries.length > 3 ? CELL_TONE.warn : undefined}>{j.retries}</span>,
  },
  {
    id: 'wait',
    header: 'wait p95',
    width: 72,
    align: 'right',
    cell: (j) => <span className={j.wait === '9.8s' ? CELL_TONE.warn : undefined}>{j.wait}</span>,
  },
  { id: 'run', header: 'run p95', width: 72, align: 'right', cell: (j) => j.run },
]

const hist = (peak: number) =>
  Array.from({ length: 47 }, (_, i) =>
    i >= 36 && i <= 40 ? peak - Math.abs(i - 37) * 3 : 1 + Math.round(noise(i, peak) * 2),
  )
const groups: (ErrorGroup & { key: string; where: string; events: number; first: string; last: string })[] = [
  {
    key: 'fp_3e91c0',
    badge: 'error',
    where: 'src/reports/build.ts:118 · 1 route · 500',
    events: 41,
    first: '09:12',
    last: '14:07:31',
    meta: 'fp_3e91c0 · 41 events · since 09:12',
    title: "TypeError: Cannot read properties of undefined (reading 'lineItems')",
    histogram: hist(14),
    window: ['yesterday 14:00', 'now'],
    evidence: {
      kind: 'frames',
      title: 'Top frames · from error.stack',
      frames:
        "TypeError: … (reading 'lineItems')\n  at ReportBuilder.build (build.ts:118:31)\n  at buildReport (route.ts:42:18)",
    },
    affected: [
      ['GET /api/v1/reports/:id', '41 · 500'],
      ['common field: dealer.id = 88', '31 of 41'],
    ],
    latest: { at: '14:07:31', id: 'req_8f2a7d', note: '3.4s · deploy 3f9a2c1' },
  },
  {
    key: 'fp_9a17d4',
    badge: 'error',
    where: 'src/payments/paystack.ts:88 · 1 route · 502',
    events: 5,
    first: '13:47',
    last: '13:50:40',
    meta: 'fp_9a17d4 · 5 events · first seen 13:47',
    title: 'paystack: upstream 503 Service Unavailable',
    histogram: hist(6),
    window: ['yesterday 14:00', 'now'],
    evidence: {
      kind: 'fields',
      title: 'What the line says · no error.stack on these lines',
      fields: [
        ['error.code', 'PROVIDER_UNAVAILABLE'],
        ['error.details', 'provider: paystack · reason: upstream_unavailable'],
        ['error.cause', 'FetchError: 503 Service Unavailable'],
        ['flow', 'create_payment'],
      ],
      note: 'Grouped by error name, message and flow, since there is no stack frame. Stacks are off outside production (LOG_STACK); the code and details above are usually enough.',
    },
    affected: [
      ['POST /api/v1/payments/charge', '5 · 502'],
      ['common field: payment.provider = paystack', '5 of 5'],
    ],
    latest: { at: '13:50:40', id: 'req_91c2e0', note: '2.0s · deploy 3f9a2c1' },
  },
  {
    key: 'rs_503',
    badge: '503',
    where: 'GET /api/v1/reports/export · no error object',
    events: 4,
    first: '11:40',
    last: '13:58:02',
    meta: 'route+status · 4 events · first seen 11:40',
    title: '503 Service Unavailable on GET /api/v1/reports/export',
    histogram: hist(5),
    window: ['yesterday 14:00', 'now'],
    evidence: {
      kind: 'fields',
      title: 'What the line says · a 503 with no error object',
      fields: [
        ['status_code', '503'],
        ['request.route', '/api/v1/reports/export'],
        ['flow', 'export_report'],
        [
          'error',
          <span key="e" className="text-muted-foreground">
            — not on the line
          </span>,
        ],
      ],
      note: 'The handler answered 503 without recording why, so quiet can only group it by route and status. Record the error where the 503 is returned (logging phase 05, error shape) and it gets its own group with a name and message.',
    },
    affected: [
      ['GET /api/v1/reports/export', '4 · 503'],
      ['common field: report.format = pdf', '4 of 4'],
    ],
    latest: { at: '13:58:02', id: 'req_7c4e19', note: '30.0s · deploy 3f9a2c1' },
    muted: false,
  },
]
type G = (typeof groups)[number]
const groupCols: Column<G>[] = [
  { id: 'error', header: 'Error', cell: (g) => <CellPair stacked main={g.title} note={g.where} /> },
  { id: 'events', header: 'events', width: 48, align: 'right', cell: (g) => g.events },
  {
    id: 'trend',
    header: '24h',
    width: 84,
    cell: (g) => <TrendBars size="mini" tone="err" label={`${g.title}, last 24h`} values={g.histogram.slice(-21)} />,
  },
  {
    id: 'first',
    header: 'first',
    width: 56,
    align: 'right',
    cell: (g) => <span className={cn('text-small', CELL_TONE.muted)}>{g.first}</span>,
  },
  { id: 'last', header: 'last', width: 64, align: 'right', cell: (g) => <span className="text-small">{g.last}</span> },
]

/** Dev only: P3 organisms with fixtures shaped like portal · soft · v0.2. */
export function OrganismParts() {
  const [open, setOpen] = useState<string | null>('fp_3e91c0')
  const [tab, setTab] = useState<'open' | 'muted'>('open')
  const [loading, setLoading] = useState(false)
  const group = groups.find((g) => g.key === open)
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => setLoading((l) => !l)}>
          {loading ? 'Show loaded' : 'Show loading'}
        </Button>
      </div>
      <div className="flex gap-3">
        <FigureCard loading={loading} title="Throughput" value="182 /min" context="10,926 jobs in 1h" />
        <FigureCard
          loading={loading}
          title="Failed"
          value="3.1%"
          tone="err"
          context="342 final failures · 18 cancelled"
        />
        <FigureCard
          loading={loading}
          title="Retries"
          value="1,331 /h"
          tone="warn"
          context="notify_job is 83% of them"
        />
        <FigureCard loading={loading} title="Queue wait p95" value="4.2s" context="p50 0.3s · from queue_wait_ms" />
      </div>
      <ChartCard
        title="Jobs per minute · 1h"
        loading={loading}
        legend={
          <Legend wide>
            <LegendItem marker="square">completed</LegendItem>
            <LegendItem marker="square" tone="warn">
              retried
            </LegendItem>
            <LegendItem marker="square" tone="err">
              failed
            </LegendItem>
          </Legend>
        }
        labels={['13:20', '13:35', '13:50', '14:05', 'now']}
        caption={
          <SpikeCaption
            action={
              <button
                type="button"
                className="flex shrink-0 items-center gap-1 font-medium text-ink text-small hover:underline"
              >
                Open in stream <ArrowRightIcon className="size-3" />
              </button>
            }
          >
            14:06–14:15 · notify_job · provider_502 spike · 214 failures
          </SpikeCaption>
        }
      >
        <StackedBars steps={steps} band={[47, 56]} label="Jobs per minute, last 1h" />
      </ChartCard>
      <DataTable
        title="Routes"
        meta="4 routes · from request.route · sorted by rpm"
        actions={
          <span className="flex h-7.5 w-55 items-center gap-2 rounded-lg bg-hover px-2.5 text-muted-foreground text-small">
            <SearchIcon className="size-3.5" /> Filter routes
          </span>
        }
        columns={routeCols}
        rows={routes}
        rowKey={(r) => r.method + r.path}
        rowLabel={(r) => `${r.method} ${r.path}`}
        onRowClick={() => {}}
        loading={loading}
        sample={routes}
      />
      <DataTable
        title="Jobs"
        meta="3 job names · sorted by failures"
        columns={jobCols}
        rows={jobs}
        rowKey={(j) => j.name}
        density="sm"
        onRowClick={() => {}}
        loading={loading}
        sample={jobs}
      />
      <div className="flex items-start gap-3">
        <DataTable
          className="min-w-0 flex-1"
          title="Error groups"
          actions={
            <PillToggle
              label="Groups"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'open', label: 'Open 3' },
                { value: 'muted', label: 'Muted 0' },
              ]}
            />
          }
          columns={groupCols}
          rows={tab === 'open' ? groups : []}
          rowKey={(g) => g.key}
          density="auto"
          selected={open}
          onRowClick={(g) => setOpen(g.key)}
          loading={loading}
          sample={groups}
          empty="No muted groups. Mute one from its panel and it moves here."
        />
        {group && <ErrorGroupPanel group={group} loading={loading} onClose={() => setOpen(null)} onOpenId={() => {}} />}
      </div>
    </div>
  )
}
