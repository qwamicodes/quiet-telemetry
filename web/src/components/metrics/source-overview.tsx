import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { ClockIcon, InfoIcon, RefreshCwIcon, SearchIcon, TriangleAlertIcon } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { ComputedFrom } from '@/components/metrics/computed-from'
import { CELL_TONE, CellRoute, type Column, DataTable } from '@/components/metrics/data-table'
import { Hatch, HatchChip } from '@/components/metrics/hatch'
import { Legend, LegendItem } from '@/components/metrics/legend'
import { MetricCard } from '@/components/metrics/metric-card'
import { type ChartSeries, EmptyChart, MetricChart } from '@/components/metrics/metric-chart'
import { type Range, RangePicker } from '@/components/metrics/range-picker'
import { JobsCard, JobsHint } from '@/components/metrics/source-jobs'
import { TrendBars } from '@/components/metrics/trend-bars'
import { Button } from '@/components/ui/button'
import type { BackfillStatus, DeployImpact, RouteImpact, RouteMetrics, SourceInfo, SourceMetrics } from '@/gen'
import { fmtAgo, fmtClock, fmtCount, fmtPct } from '@/lib/format'
import {
  fmtChange,
  fmtMs,
  fmtRate,
  fmtRpm,
  type MetricsWindow,
  useDeployImpact,
  useSourceJobs,
  useSourceMetrics,
  useSourceRoutes,
} from '@/lib/metrics-api'
import { useSourceFields } from '@/lib/stream-api'
import { cn } from '@/lib/utils'

const sourceRoute = getRouteApi('/sources/$name')

/** How a named window reads in sentences: "the last hour". */
const RANGE_WORDS: Record<Range, string> = {
  '1h': 'the last hour',
  '6h': 'the last 6 hours',
  '24h': 'the last 24 hours',
  '7d': 'the last 7 days',
}

/** Share of sampled request lines without `sample_rate` above which the 01.6 banner shows. */
const UNWEIGHTED_SHARE = 0.05

const hideKey = (name: string) => `quiet.metrics.unweighted-hidden.${name}`

/**
 * portal · soft · v0.2 page 01 → a source's Overview: where the numbers come
 * from and the window, three metric cards, the routes table, and a hint.
 * States (01.1–01.7): live, zoomed, filling in after an upgrade, sampled
 * without `sample_rate`, nothing in the window, not enough structure.
 */
export function SourceOverview({
  name,
  info,
  range,
  zoom,
}: {
  name: string
  info?: SourceInfo
  range: Range
  zoom?: { from: number; to: number }
}) {
  const navigate = sourceRoute.useNavigate()
  const w: MetricsWindow = { range, zoom }
  const metrics = useSourceMetrics(name, w)
  const routes = useSourceRoutes(name, w)
  const m = metrics.data
  const impact = useDeployImpact(name, w).data ?? null
  const jobs = useSourceJobs(name, w).data
  const hasJobs = !!jobs && jobs.jobs.length > 0
  const loading = !m
  const setWindow = (next: { window?: Range; from?: number; to?: number }) =>
    navigate({ search: (s) => ({ ...s, window: next.window, from: next.from, to: next.to }), replace: true })
  const resetZoom = () => setWindow({ window: range === '1h' ? undefined : range })

  // Esc leaves a zoom (01.5).
  useEffect(() => {
    if (!zoom) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && resetZoom()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const [hidden, setHidden] = useState(() => localStorage.getItem(hideKey(name)) === '1')
  const s = m?.summary
  const unweighted = !!s && s.request_lines > 0 && s.unweighted / s.request_lines > UNWEIGHTED_SHARE
  // A worker that writes job attempts has structure: its card is the jobs one.
  const workerOnly = !!s && s.request_lines === 0 && hasJobs
  const noStructure = !!s && s.request_lines === 0 && s.lines > 0 && !hasJobs
  const nothing = !!s && s.lines === 0
  const zoomLabel = zoom ? `${fmtClock(zoom.from)}–${fmtClock(zoom.to)}` : null
  const fixedSince = unweighted && m ? sampleRateSince(m) : null

  // A pure worker's Overview: its jobs (it opens on the Jobs tab, 02.2).
  if (workerOnly && jobs) {
    return (
      <div className="flex flex-col gap-3">
        <JobsCard name={name} j={jobs} />
        <JobsHint />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {m?.backfill && <BackfillBanner b={m.backfill} />}
      {unweighted && !hidden && s && (
        <SamplingBanner
          fixedSince={fixedSince}
          share={s.unweighted / s.request_lines}
          onHide={() => {
            localStorage.setItem(hideKey(name), '1')
            setHidden(true)
          }}
          name={name}
        />
      )}
      {noStructure && <StructureBanner name={name} />}

      {!noStructure && (
        <ComputedFrom
          aside={
            <span className="flex items-center gap-2">
              {zoomLabel && (
                <span className="flex h-7 shrink-0 items-center gap-2 rounded-full bg-brand-tint pr-1.5 pl-3">
                  <span className="font-medium font-mono text-brand text-small">{zoomLabel}</span>
                  <button
                    type="button"
                    onClick={resetZoom}
                    className="flex h-5 items-center rounded-full bg-surface px-2 font-medium text-ink text-micro outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/35"
                  >
                    Reset
                  </button>
                </span>
              )}
              <RangePicker
                value={zoom ? null : range}
                onChange={(r) => setWindow({ window: r === '1h' ? undefined : r })}
              />
            </span>
          }
        >
          {sourceLine({ m, name, range, zoomLabel, unweighted, info })}
        </ComputedFrom>
      )}

      <Cards
        m={m}
        loading={loading}
        range={range}
        zoomLabel={zoomLabel}
        unweighted={unweighted}
        noStructure={noStructure}
        impact={impact}
        onZoom={(a, b) => {
          if (!m) return
          const span = m.to - m.from
          setWindow({ window: range === '1h' ? undefined : range, from: m.from + a * span, to: m.from + b * span })
        }}
      />

      {impact && !noStructure && <ImpactBanner name={name} impact={impact} />}

      {noStructure ? (
        <Needs name={name} />
      ) : impact && !nothing ? (
        <ImpactTable name={name} impact={impact} />
      ) : nothing ? (
        <NothingCard name={name} info={info} range={range} onWiden={(r) => setWindow({ window: r })} />
      ) : (
        <RoutesTable
          name={name}
          routes={routes.data?.routes}
          loading={!routes.data}
          meta={routesMeta({ count: routes.data?.routes.length ?? 0, m, zoomLabel, unweighted })}
          unweighted={unweighted}
          range={range}
          zoomed={!!zoom}
        />
      )}

      {hasJobs && jobs && !noStructure && <JobsCard name={name} j={jobs} />}

      {hasJobs && !noStructure ? (
        <JobsHint />
      ) : (
        <Hint>
          {impact && !noStructure
            ? 'click a route to open its lines around the deploy · before and after compare the 20 minutes either side of the marker'
            : hint({ m, zoom: !!zoom, unweighted, nothing, noStructure, range })}
        </Hint>
      )}
    </div>
  )
}

// ---- where the numbers come from ---------------------------------------------------

function sourceLine({
  m,
  name,
  range,
  zoomLabel,
  unweighted,
  info,
}: {
  m?: SourceMetrics
  name: string
  range: Range
  zoomLabel: string | null
  unweighted: boolean
  info?: SourceInfo
}): string {
  if (!m) return 'from status_code and duration_ms on stored lines'
  const s = m.summary
  if (zoomLabel) {
    return `zoomed to ${zoomLabel} by dragging across a chart · every number below is for this window · Esc or Reset returns to ${range}`
  }
  if (m.backfill) {
    return 'from status_code and duration_ms on stored lines · newest hours first, then back to the start of the window · new lines are counted as they arrive'
  }
  if (s.lines === 0) {
    const last = info?.last_ts
    return `nothing from ${name} in the last ${range}${last ? ` · last line ${fmtAgo(last)} (${fmtClock(last)})` : ''} · the stream and search still have everything stored`
  }
  if (unweighted) {
    return 'from status_code and duration_ms on stored lines · counts are of written lines only · error rate reads high because dropped lines were clean successes'
  }
  const sampling =
    s.requests > s.request_lines + 0.5 ? 'sampled lines weighted by sample_rate' : 'every line kept (no sampling)'
  return `from status_code and duration_ms on ${s.request_lines.toLocaleString('en-US')} request lines in the last ${range} · ${sampling} · 4xx shown, not counted as errors`
}

function routesMeta({
  count,
  m,
  zoomLabel,
  unweighted,
}: {
  count: number
  m?: SourceMetrics
  zoomLabel: string | null
  unweighted: boolean
}): string {
  const routes = `${count} ${count === 1 ? 'route' : 'routes'}`
  if (m?.backfill) return `${routes} so far · counts grow as older hours fill in`
  if (unweighted) return `${routes} · rpm counts written lines`
  if (zoomLabel) return `${routes} · ${zoomLabel} · sorted by rpm`
  return `${routes} · from request.route · sorted by rpm`
}

function hint({
  m,
  zoom,
  unweighted,
  nothing,
  noStructure,
  range,
}: {
  m?: SourceMetrics
  zoom: boolean
  unweighted: boolean
  nothing: boolean
  noStructure: boolean
  range: Range
}): string | null {
  if (noStructure) return null
  if (zoom)
    return 'Open stream keeps the zoomed window · drag again to zoom further · the routes table follows the window'
  if (m?.backfill) {
    return 'backfill reads the lines stored on this server, then retained history in object storage, back 7 days · the stream and search are not affected'
  }
  if (nothing) {
    return `a quiet ${range === '1h' ? 'hour' : 'window'} is not an error: charts read 0, not a gap, when the source sent nothing · a stopped container shows its own banner on Sources`
  }
  if (unweighted) {
    return 'error rate and latency are fair when errors and slow requests are always kept; only clean successes are dropped, so the error rate reads high until sample_rate is set'
  }
  return 'click a route to open the stream filtered to it · drag across a chart to zoom the window · rpm and error rate are weighted, p50 and p95 come from duration_ms'
}

function Hint({ children }: { children: ReactNode }) {
  if (!children) return null
  return (
    <p className="flex items-center gap-2 px-1 font-mono text-micro text-muted-foreground">
      <InfoIcon aria-hidden className="size-3.25 shrink-0 text-faint" />
      {children}
    </p>
  )
}

// ---- the three cards ---------------------------------------------------------------

function Cards({
  m,
  loading,
  range,
  zoomLabel,
  unweighted,
  noStructure,
  impact,
  onZoom,
}: {
  m?: SourceMetrics
  loading: boolean
  range: Range
  zoomLabel: string | null
  unweighted: boolean
  noStructure: boolean
  /** A deploy that changed 5xx or p95 (01.2): its marker and the before values. */
  impact: DeployImpact | null
  onZoom: (from: number, to: number) => void
}) {
  if (noStructure) {
    return (
      <div className="grid grid-cols-3 gap-3">
        {(
          [
            ['Requests', 'status_code'],
            ['Server errors', 'status_code'],
            ['Latency', 'duration_ms'],
          ] as const
        ).map(([title, field]) => (
          <MetricCard
            key={title}
            title={title}
            chart={
              <Hatch className="h-16">
                <HatchChip>needs {field}</HatchChip>
              </Hatch>
            }
          />
        ))}
      </div>
    )
  }
  const s = m?.summary
  const steps = m?.steps ?? []
  const span = m ? m.to - m.from : 1
  // While the backfill runs, the part before it is hatched and not drawn.
  const filling = m?.counted_from != null ? (m.counted_from - m.from) / span : undefined
  const shown = (v: (st: (typeof steps)[number]) => number | null) =>
    steps.map((st) => (m?.counted_from != null && st.t < m.counted_from ? null : v(st)))
  const labels: [string, string, string] | undefined = m
    ? [startLabel(m.from, m.to), fmtClock(m.from + span / 2), zoomLabel ? fmtClock(m.to) : 'now']
    : undefined
  const nothing = !!s && s.lines === 0
  const weighted = !unweighted
  // 01.2: only the deploy that changed something is marked, with its version.
  const marker =
    impact && m && impact.deploy.at >= m.from && impact.deploy.at < m.to
      ? [{ at: (impact.deploy.at - m.from) / span, label: shortVersion(impact.deploy.version) }]
      : []
  const at = impact ? fmtClock(impact.first_line_at ?? impact.deploy.at) : ''
  const slowerAfter =
    !!impact && impact.p95_before != null && impact.p95_after != null && impact.p95_after > impact.p95_before * 1.2
  const peak = (k: 'err5' | 'p99') =>
    steps.reduce<{ v: number; t: number } | null>((best, st) => {
      const v = st[k]
      return v != null && (best == null || v > best.v) ? { v, t: st.t } : best
    }, null)

  const requests = (
    <MetricCard
      title="Requests"
      loading={loading}
      aside={
        <Legend>
          <LegendItem>per min</LegendItem>
        </Legend>
      }
      value={s ? `${weighted ? '' : '~'}${fmtRpm(s.rpm)}` : undefined}
      context={
        s
          ? unweighted
            ? 'written lines/min'
            : nothing
              ? `rpm · no lines in the last ${range}`
              : m?.backfill
                ? `rpm · last ${m.backfill.hours_done}h so far`
                : zoomLabel
                  ? `rpm · ${zoomLabel}`
                  : ['rpm', fmtChange(s.rpm, s.prev_rpm, range)].filter(Boolean).join(' · ')
          : undefined
      }
      chart={
        nothing ? (
          <EmptyChart />
        ) : (
          <MetricChart
            label={`Requests per minute, ${zoomLabel ?? `last ${range}`}`}
            onZoom={onZoom}
            fillingUntil={filling}
            deploys={marker}
            series={[
              // 01.6 keeps the normal card; the page banner says the counts are written lines.
              { values: shown((st) => st.rpm), tone: 'brand', area: true },
            ]}
          />
        )
      }
      labels={labels}
    />
  )

  const p5 = peak('err5')
  const errors = (
    <MetricCard
      title="Server errors"
      loading={loading}
      aside={
        <Legend>
          <LegendItem tone="err">5xx</LegendItem>
          <LegendItem tone="warn">4xx</LegendItem>
        </Legend>
      }
      value={s?.err5 != null ? fmtRate(s.err5) : undefined}
      tone={s?.err5 ? 'err' : 'ink'}
      context={
        s
          ? s.err5 == null
            ? 'no requests to rate'
            : unweighted
              ? '5xx · of written lines'
              : impact?.errors && impact.err5_before != null
                ? `5xx · was ${fmtRate(impact.err5_before)} before ${at}`
                : zoomLabel && p5
                  ? `5xx · peak ${fmtRate(p5.v)} at ${fmtClock(p5.t)}`
                  : `5xx · 4xx ${fmtRate(s.err4 ?? 0)} drawn, not counted`
          : undefined
      }
      chart={
        nothing ? (
          <EmptyChart />
        ) : (
          <MetricChart
            label={`Server error rate, ${zoomLabel ?? `last ${range}`}`}
            onZoom={onZoom}
            fillingUntil={filling}
            deploys={marker}
            series={[
              { values: shown((st) => st.err4), tone: 'warn', faint: true },
              { values: shown((st) => st.err5), tone: 'err', area: true },
            ]}
          />
        )
      }
      labels={labels}
    />
  )

  const p99 = peak('p99')
  const latency = (
    <MetricCard
      title="Latency"
      loading={loading}
      aside={
        <Legend>
          <LegendItem tone="faint">p50</LegendItem>
          <LegendItem>p95</LegendItem>
          <LegendItem tone="warn">p99</LegendItem>
        </Legend>
      }
      value={s?.p95 != null ? fmtMs(s.p95) : undefined}
      tone={slowerAfter ? 'warn' : 'ink'}
      context={
        s
          ? s.p95 == null
            ? s.request_lines > 0
              ? `${fmtCount(s.timed)} of ${fmtCount(s.request_lines)} lines carry duration_ms`
              : 'no durations in the window'
            : slowerAfter && impact?.p95_before != null
              ? `p95 · was ${fmtMs(impact.p95_before)} before ${at}`
              : zoomLabel && p99
                ? `p95 · p99 ${fmtMs(p99.v)} at ${fmtClock(p99.t)}`
                : ['p95', s.p50 != null && `p50 ${fmtMs(s.p50)}`, s.p99 != null && `p99 ${fmtMs(s.p99)}`]
                    .filter(Boolean)
                    .join(' · ')
          : undefined
      }
      chart={
        nothing ? (
          <EmptyChart />
        ) : s && s.request_lines > 0 && s.timed === 0 ? (
          <Hatch className="h-16">
            <HatchChip tone="brand">needs duration_ms</HatchChip>
          </Hatch>
        ) : (
          <MetricChart
            label={`Latency percentiles, ${zoomLabel ?? `last ${range}`}`}
            onZoom={onZoom}
            scale="sqrt"
            fillingUntil={filling}
            deploys={marker}
            series={
              [
                { values: shown((st) => st.p50), tone: 'faint' },
                { values: shown((st) => st.p95), tone: 'brand' },
                { values: shown((st) => st.p99), tone: 'warn', stroke: 'dotted' },
              ] satisfies ChartSeries[]
            }
          />
        )
      }
      labels={labels}
    />
  )

  return (
    <div className="grid grid-cols-3 gap-3">
      {requests}
      {errors}
      {latency}
    </div>
  )
}

/** The window's first label: `13:15`, or `yesterday 14:00` when it starts on an earlier day. */
function startLabel(from: number, to: number): string {
  const a = new Date(from)
  const b = new Date(to)
  if (a.toDateString() === b.toDateString()) return fmtClock(from)
  const days = Math.round((b.setHours(0, 0, 0, 0) - a.setHours(0, 0, 0, 0)) / 86_400_000)
  return `${days === 1 ? 'yesterday' : `${days}d ago`} ${fmtClock(from)}`
}

// ---- routes ------------------------------------------------------------------------

const errTone = (v: number | null) =>
  v == null || v === 0 ? CELL_TONE.muted : v >= 0.05 ? CELL_TONE.err : v >= 0.01 ? CELL_TONE.warn : CELL_TONE.muted
const slowTone = (ms: number | null) =>
  ms == null ? CELL_TONE.muted : ms >= 3000 ? CELL_TONE.err : ms >= 400 ? CELL_TONE.warn : undefined

const SAMPLE_ROUTES: RouteMetrics[] = Array.from({ length: 5 }, (_, i) => ({
  method: 'GET',
  route: `/api/v1/orders/${'x'.repeat(i * 3)}`,
  no_route: false,
  rpm: 100,
  err5: 0,
  err4: 0,
  p50: 30,
  p95: 60,
  trend: Array(24).fill(10),
}))

function RoutesTable({
  name,
  routes,
  loading,
  meta,
  unweighted,
  range,
  zoomed,
}: {
  name: string
  routes?: RouteMetrics[]
  loading: boolean
  meta: string
  unweighted: boolean
  range: Range
  zoomed: boolean
}) {
  const navigate = useNavigate()
  const [filter, setFilter] = useState('')
  const [all, setAll] = useState(false)
  const matching = useMemo(
    () => (routes ?? []).filter((r) => `${r.method} ${r.route}`.toLowerCase().includes(filter.trim().toLowerCase())),
    [routes, filter],
  )
  // The busiest ten, then the rest on request (like "Show 21 more fields", 04.1).
  const shown = all || filter ? matching : matching.slice(0, ROUTES_SHOWN)
  const more = matching.length - shown.length
  const columns: Column<RouteMetrics>[] = [
    {
      id: 'route',
      header: 'Route',
      cell: (r) =>
        r.no_route ? (
          <span className="text-muted-foreground">{r.route}</span>
        ) : (
          <CellRoute method={r.method} path={r.route} />
        ),
    },
    { id: 'rpm', header: 'rpm', width: 64, align: 'right', cell: (r) => `${unweighted ? '~' : ''}${fmtRpm(r.rpm)}` },
    {
      id: '5xx',
      header: '5xx',
      width: 64,
      align: 'right',
      cell: (r) => <span className={errTone(r.err5)}>{r.err5 == null ? '—' : fmtRate(r.err5)}</span>,
    },
    {
      id: '4xx',
      header: '4xx',
      width: 64,
      align: 'right',
      cell: (r) => <span className={CELL_TONE.muted}>{r.err4 == null ? '—' : fmtRate(r.err4)}</span>,
    },
    {
      id: 'p50',
      header: 'p50',
      width: 72,
      align: 'right',
      cell: (r) => <span className={CELL_TONE.soft}>{r.p50 == null ? '—' : fmtMs(r.p50)}</span>,
    },
    {
      id: 'p95',
      header: 'p95',
      width: 72,
      align: 'right',
      cell: (r) => <span className={slowTone(r.p95)}>{r.p95 == null ? '—' : fmtMs(r.p95)}</span>,
    },
    {
      id: 'trend',
      header: `Trend · ${zoomed ? 'window' : range}`,
      width: 132,
      cell: (r) => (
        <span className="block pl-3">
          <TrendBars label={`${r.method} ${r.route}, requests over the window`} values={r.trend} />
        </span>
      ),
    },
  ]
  return (
    <DataTable
      title="Routes"
      meta={meta}
      actions={
        <label className="flex h-7.5 w-55 items-center gap-2 rounded-lg bg-hover px-2.5 text-muted-foreground text-small focus-within:ring-2 focus-within:ring-ring/35">
          <SearchIcon aria-hidden className="size-3.5 shrink-0" />
          <input
            aria-label="Filter routes"
            placeholder="Filter routes"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-muted-foreground"
          />
        </label>
      }
      columns={columns}
      rows={shown}
      rowKey={(r) => `${r.method} ${r.route}`}
      rowLabel={(r) => `${r.method} ${r.route}`.trim()}
      onRowClick={(r) =>
        navigate({
          to: '/',
          // The (no route) row opens the source's stream as it is: there is no route to filter by.
          search: r.no_route ? { source: name } : { source: name, q: `request.route:"${r.route}"` },
        })
      }
      loading={loading}
      sample={SAMPLE_ROUTES}
      empty={filter ? `No route matches “${filter}”.` : 'No routes in this window yet.'}
      footer={
        more > 0 ? (
          <button
            type="button"
            onClick={() => setAll(true)}
            className="self-start rounded-md px-4.5 pt-2.5 pb-1 text-muted-foreground text-small outline-none hover:text-foreground focus-visible:underline"
          >
            Show {more} more {more === 1 ? 'route' : 'routes'}
          </button>
        ) : null
      }
    />
  )
}

const ROUTES_SHOWN = 10

// ---- deploy impact (01.2) ----------------------------------------------------------

/** A commit sha shows as its first 7 characters; a version as written. */
function shortVersion(v: string): string {
  return /^[0-9a-f]{12,}$/i.test(v) ? v.slice(0, 7) : v
}

/** Its lines around the deploy, read from the deploy on (Search, lines view). */
function deploySearch(name: string, impact: DeployImpact, q?: string) {
  const at = impact.first_line_at ?? impact.deploy.at
  return {
    source: name,
    q,
    from: impact.deploy.at - 20 * 60_000,
    to: impact.deploy.at + 20 * 60_000,
    at,
    order: 'oldest' as const,
    view: 'lines' as const,
  }
}

function ImpactBanner({ name, impact }: { name: string; impact: DeployImpact }) {
  const d = impact.deploy
  const at = impact.first_line_at ?? d.at
  const versions = `${shortVersion(d.previous)} → ${shortVersion(d.version)}`
  const after =
    impact.errors && impact.first_error_at != null ? Math.max(0, Math.round((impact.first_error_at - at) / 1000)) : null
  const title = impact.errors
    ? after != null
      ? `Errors started ${after < 60 ? `${after} s` : `${Math.round(after / 60)} min`} after the ${fmtClock(at)} deploy (${versions})`
      : `Errors went up after the ${fmtClock(at)} deploy (${versions})`
    : `Slower after the ${fmtClock(at)} deploy (${versions})`
  const parts = [
    impact.err5_before != null && impact.err5_after != null
      ? `5xx went from ${fmtRate(impact.err5_before)} to ${fmtRate(impact.err5_after)}`
      : null,
    impact.p95_before != null && impact.p95_after != null
      ? `p95 from ${fmtMs(impact.p95_before).replace(/(\d)(ms|s)$/, '$1 $2')} to ${fmtMs(impact.p95_after).replace(/(\d)(ms|s)$/, '$1 $2')}`
      : null,
  ].filter(Boolean)
  return (
    <section
      role="status"
      aria-label="After a deploy"
      className="flex items-center gap-3.5 rounded-card bg-warn-bg py-3.5 pr-4 pl-4.5"
    >
      <TriangleAlertIcon aria-hidden className="size-4.5 shrink-0 text-warn-ink" />
      <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <h3 className="font-semibold text-body text-ink">{title}</h3>
        <p className="text-ink-2 text-ui leading-[18px]">{parts.join(' and ')}.</p>
      </div>
      {impact.errors && (
        <Button
          variant="secondary"
          className="h-7 shrink-0 rounded-full bg-surface px-3 text-small hover:bg-hover"
          nativeButton={false}
          render={<Link to="/sources/$name" params={{ name }} search={{ tab: 'errors' }} />}
        >
          Open error groups
        </Button>
      )}
      <Button
        className="h-7 shrink-0 rounded-full px-3 text-small"
        nativeButton={false}
        render={<Link to="/search" search={deploySearch(name, impact)} />}
      >
        Open stream at {fmtClock(at)}
      </Button>
    </section>
  )
}

const CHANGE: Record<RouteImpact['change'], { label: string; tone: string }> = {
  new_errors: { label: 'new errors', tone: 'bg-err-bg text-err-ink' },
  more_errors: { label: 'more errors', tone: 'bg-err-bg text-err-ink' },
  slower: { label: 'slower', tone: 'bg-warn-bg text-warn-ink' },
  no_change: { label: 'no change', tone: 'bg-track text-muted-foreground' },
}

function ImpactTable({ name, impact }: { name: string; impact: DeployImpact }) {
  const navigate = useNavigate()
  const rate = (v: number | null) => (v == null ? '—' : fmtRate(v))
  const ms = (v: number | null) => (v == null ? '—' : fmtMs(v))
  const columns: Column<RouteImpact>[] = [
    {
      id: 'route',
      header: 'Route',
      cell: (r) =>
        r.no_route ? (
          <span className="text-muted-foreground">{r.route}</span>
        ) : (
          <CellRoute method={r.method} path={r.route} />
        ),
    },
    {
      id: 'e5b',
      header: '5xx before',
      width: 80,
      align: 'right',
      cell: (r) => <span className={CELL_TONE.muted}>{rate(r.err5_before)}</span>,
    },
    {
      id: 'e5a',
      header: '5xx after',
      width: 80,
      align: 'right',
      cell: (r) => (
        <span className={r.change === 'new_errors' || r.change === 'more_errors' ? CELL_TONE.err : CELL_TONE.muted}>
          {rate(r.err5_after)}
        </span>
      ),
    },
    {
      id: 'pb',
      header: 'p95 before',
      width: 80,
      align: 'right',
      cell: (r) => <span className={CELL_TONE.soft}>{ms(r.p95_before)}</span>,
    },
    {
      id: 'pa',
      header: 'p95 after',
      width: 80,
      align: 'right',
      cell: (r) => <span className={r.change === 'slower' ? CELL_TONE.warn : undefined}>{ms(r.p95_after)}</span>,
    },
    {
      id: 'change',
      header: 'Change',
      width: 104,
      cell: (r) => (
        <span
          className={cn(
            'ml-3 inline-flex h-5 items-center rounded-full px-2 font-medium font-mono text-micro',
            CHANGE[r.change].tone,
          )}
        >
          {CHANGE[r.change].label}
        </span>
      ),
    },
  ]
  return (
    <DataTable
      title="Routes"
      meta="20 min before vs after the deploy · sorted by change"
      columns={columns}
      rows={impact.routes}
      rowKey={(r) => `${r.method} ${r.route}`}
      rowLabel={(r) => `${r.method} ${r.route}`.trim()}
      onRowClick={(r) =>
        navigate({
          to: '/search',
          search: deploySearch(name, impact, r.no_route ? undefined : `request.route:"${r.route}"`),
        })
      }
      empty="No route had enough requests either side of the deploy to compare."
    />
  )
}

// ---- states ------------------------------------------------------------------------

function BackfillBanner({ b }: { b: BackfillStatus }) {
  const eta =
    b.eta_ms == null
      ? null
      : b.eta_ms < 60_000
        ? 'under a minute left'
        : `about ${Math.round(b.eta_ms / 60_000)} min left`
  return (
    <section
      role="status"
      aria-label="Counting stored lines"
      className="flex items-center gap-4 rounded-card bg-surface px-4.5 py-3.5"
    >
      <RefreshCwIcon aria-hidden className="size-4.5 shrink-0 text-brand" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="font-semibold text-body text-ink">Rolling up the last {b.hours_total} hours of lines</h3>
          <span className="font-mono text-muted-foreground text-small">
            {[`${b.hours_done} of ${b.hours_total} hours`, `${fmtCount(b.lines)} lines`, eta]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="Hours counted"
          aria-valuemin={0}
          aria-valuemax={b.hours_total}
          aria-valuenow={b.hours_done}
          className="flex h-1.5 rounded-full bg-track"
        >
          <span
            className="h-full rounded-full bg-brand transition-[width] duration-500 ease-out"
            style={{ width: `${(b.hours_done / b.hours_total) * 100}%` }}
          />
        </div>
        <p className="text-ink-2 text-small leading-[17px]">
          First start after upgrading to v0.2. Charts work now and fill in as older hours are counted; the stream and
          search are not affected.
        </p>
      </div>
    </section>
  )
}

/**
 * When a source that sampled without `sample_rate` started sending it: the
 * start of the steps after the last one with unweighted lines, if those steps
 * hold enough request lines to tell (20). `null` while it still doesn't.
 */
export function sampleRateSince(m: SourceMetrics): number | null {
  let last = -1
  m.steps.forEach((st, i) => {
    if (st.unweighted > 0) last = i
  })
  if (last < 0) return null
  const after = m.steps.slice(last + 1)
  const lines = after.reduce((n, st) => n + st.request_lines, 0)
  return lines >= 20 ? after[0].t : null
}

function SamplingBanner({
  share,
  onHide,
  name,
  fixedSince,
}: {
  share: number
  onHide: () => void
  name: string
  /** Lines carry sample_rate since then; earlier ones in the window don't. */
  fixedSince: number | null
}) {
  if (fixedSince != null) {
    return (
      <section
        role="status"
        aria-label="Sampled without sample_rate"
        className="flex items-start gap-3.5 rounded-card bg-warn-bg px-4.5 py-3.5"
      >
        <TriangleAlertIcon aria-hidden className="size-4.5 shrink-0 text-warn" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h3 className="font-semibold text-body text-warn-ink">
            Lines since {fmtClock(fixedSince)} carry sample_rate
          </h3>
          <p className="text-ink-2 text-small leading-[17px]">
            Earlier lines in this window were sampled without it ({fmtPct(share)} of request lines), so counts before{' '}
            {fmtClock(fixedSince)} are written lines, not real traffic. This note goes once those lines are out of the
            window.
          </p>
        </div>
        <Button variant="outline" className="h-7.5 shrink-0 rounded-full px-3.5" onClick={onHide}>
          Hide for this source
        </Button>
      </section>
    )
  }
  return (
    <section
      role="status"
      aria-label="Sampled without sample_rate"
      className="flex items-start gap-3.5 rounded-card bg-warn-bg px-4.5 py-3.5"
    >
      <TriangleAlertIcon aria-hidden className="size-4.5 shrink-0 text-warn" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h3 className="font-semibold text-body text-warn-ink">
          This source samples its lines but doesn't say by how much
        </h3>
        <p className="text-ink-2 text-small leading-[17px]">
          {fmtPct(share)} of request lines carry sample_reason but no sample_rate, so quiet can't scale the counts back
          up. Request counts below are written lines, not real traffic.
        </p>
        <code className="w-fit rounded-lg bg-surface px-2.5 py-2 font-mono text-ink text-small">
          "sample_reason": "sampled", "sample_rate": 0.1
        </code>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button variant="outline" className="h-7.5 rounded-full px-3.5" onClick={onHide}>
          Hide for this source
        </Button>
        <Button
          className="h-7.5 rounded-full px-3.5"
          nativeButton={false}
          render={<Link to="/sources/$name" params={{ name }} search={{ tab: 'setup' }} />}
        >
          Open Logging setup
        </Button>
      </div>
    </section>
  )
}

function StructureBanner({ name }: { name: string }) {
  return (
    <section
      role="status"
      aria-label="Not enough structure"
      className="flex items-center gap-3.5 rounded-card bg-brand-tint py-3.5 pr-4 pl-4.5"
    >
      <InfoIcon aria-hidden className="size-4.5 shrink-0 text-brand" />
      <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <h3 className="font-semibold text-body text-ink">Not enough structure for metrics yet</h3>
        <p className="text-ink-2 text-ui leading-[18px]">
          {name} writes lines without status_code or duration_ms, so quiet can't compute rates or latency. Lines still
          stream, search and stitch as usual. Metrics fill in by themselves once lines carry these fields.
        </p>
      </div>
      <Button
        className="h-7 shrink-0 rounded-full px-3"
        nativeButton={false}
        render={<Link to="/sources/$name" params={{ name }} search={{ tab: 'setup' }} />}
      >
        Set up logging
      </Button>
    </section>
  )
}

const NEEDS: { keys: string[]; label: string; does: string; optional?: boolean }[] = [
  { keys: ['status_code', 'status'], label: 'status_code', does: 'requests and error rate' },
  { keys: ['duration_ms'], label: 'duration_ms', does: 'p50, p95, p99' },
  {
    keys: ['request.route', 'route'],
    label: 'request.route',
    does: 'the routes table (path works, ids are collapsed)',
  },
  {
    keys: ['sample_rate'],
    label: 'sample_rate',
    does: 'only when lines are sampled; keeps rates true',
    optional: true,
  },
  { keys: ['level', 'error'], label: 'level, error', does: 'error grouping works now' },
]

const REQUEST_EXAMPLE = `{
  "level": "info",
  "request_id": "req_8f2a8c",
  "method": "POST",
  "request": { "route": "/api/v1/orders" },
  "status_code": 201,
  "duration_ms": 142,
  "sample_reason": "sampled",
  "sample_rate": 0.1
}`

/** 01.3: which fields metrics need, how many recent lines carry them, and one line that has them all. */
function Needs({ name }: { name: string }) {
  const fields = useSourceFields(name, 10_000).data
  const cov = (keys: string[]) =>
    Math.max(0, ...keys.map((k) => fields?.fields.find((f) => f.key === k)?.coverage ?? 0))
  const [copied, setCopied] = useState(false)
  return (
    <div className="flex items-start gap-3">
      <section aria-label="What metrics need" className="flex min-w-0 flex-1 flex-col rounded-card bg-surface pb-2">
        <header className="flex h-13 items-center justify-between px-4.5">
          <h3 className="font-semibold text-body text-ink">What metrics need</h3>
          <span className="font-mono text-micro text-muted-foreground">
            {fields ? `checked on the last ${fmtCount(fields.sampled)} lines` : 'checking recent lines…'}
          </span>
        </header>
        <ul>
          {NEEDS.map((n) => {
            const c = cov(n.keys)
            const state = c > 0 ? 'ok' : n.optional ? 'warn' : 'err'
            return (
              <li key={n.label} className="flex h-[38px] items-center gap-3 px-4.5">
                <span
                  role="img"
                  aria-label={state === 'ok' ? 'present' : state === 'warn' ? 'optional' : 'missing'}
                  className={cn(
                    'w-3.5 shrink-0 font-mono text-[13px]',
                    state === 'ok' ? 'text-ok' : state === 'warn' ? 'text-warn' : 'text-err',
                  )}
                >
                  {state === 'ok' ? '✓' : state === 'warn' ? '!' : '×'}
                </span>
                <span className="w-37.5 shrink-0 font-mono text-[13px] text-brand">{n.label}</span>
                <span
                  className={cn(
                    'w-11 shrink-0 text-right font-mono text-small',
                    state === 'ok' ? 'text-ok-ink' : state === 'warn' ? 'text-warn-ink' : 'text-err',
                  )}
                >
                  {fields ? (state === 'warn' ? '—' : fmtPct(c)) : ''}
                </span>
                <span className="min-w-0 flex-1 text-muted-foreground text-small">{n.does}</span>
              </li>
            )
          })}
        </ul>
      </section>
      <section
        aria-label="One line per request"
        className="flex w-105 shrink-0 flex-col gap-3 rounded-card bg-surface px-4.5 py-4"
      >
        <header className="flex items-center justify-between">
          <h3 className="font-semibold text-body text-ink">One line per request</h3>
          <Button
            variant="secondary"
            className="h-6 rounded-full bg-hover px-2.5 text-small hover:bg-track"
            onClick={async () => {
              await navigator.clipboard?.writeText(REQUEST_EXAMPLE)
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </header>
        <pre className="overflow-x-auto rounded-row bg-hover px-3.5 py-3 font-mono text-ink text-small leading-[18px]">
          {REQUEST_EXAMPLE}
        </pre>
        <p className="text-muted-foreground text-small leading-[17px]">
          The quiet-logging skill writes this from one middleware. Health checks count too; mute them in the stream if
          they crowd the rest.
        </p>
      </section>
    </div>
  )
}

/** 01.7: nothing from the source in the window, and two ways on. */
function NothingCard({
  name,
  info,
  range,
  onWiden,
}: {
  name: string
  info?: SourceInfo
  range: Range
  onWiden: (r: Range) => void
}) {
  const wider: Range | null = range === '1h' || range === '6h' ? '24h' : range === '24h' ? '7d' : null
  const last = info?.last_ts
  return (
    <section
      aria-label="No requests"
      className="flex flex-col items-center gap-2.5 rounded-card bg-surface px-4.5 py-10 text-center"
    >
      <span className="flex size-9 items-center justify-center rounded-full bg-sunken">
        <ClockIcon aria-hidden className="size-4 text-muted-foreground" />
      </span>
      <h3 className="font-semibold text-body text-ink">No requests in {RANGE_WORDS[range]}</h3>
      <p className="w-115 max-w-full text-ink-2 text-ui leading-[19px]">
        {last ? `${name} last wrote a line at ${fmtClock(last)}. ` : `${name} hasn't written a line yet. `}
        {wider
          ? 'Widen the window to see its routes, or open the stream to watch for the next line.'
          : 'Open the stream to watch for the next line.'}
      </p>
      <div className="flex gap-2 pt-1">
        {wider && (
          <Button className="h-7.5 rounded-full px-3.5" onClick={() => onWiden(wider)}>
            Show last {wider}
          </Button>
        )}
        <Button
          variant="secondary"
          className="h-7.5 rounded-full bg-sunken px-3.5 hover:bg-track"
          nativeButton={false}
          render={<Link to="/" search={{ source: name }} />}
        >
          Open stream
        </Button>
      </div>
    </section>
  )
}
