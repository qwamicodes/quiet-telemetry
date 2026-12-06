import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { ArrowRightIcon, InfoIcon } from 'lucide-react'
import { ComputedFrom } from '@/components/metrics/computed-from'
import { CELL_TONE, CellPair, type Column, DataTable } from '@/components/metrics/data-table'
import { FigureCard } from '@/components/metrics/figure-card'
import { Legend, LegendItem } from '@/components/metrics/legend'
import { type Range, RangePicker } from '@/components/metrics/range-picker'
import { ChartCard, SpikeCaption, StackedBars } from '@/components/metrics/stacked-bars'
import { Button } from '@/components/ui/button'
import type { JobRow, SourceJobs } from '@/gen'
import { fmtClock, fmtCount } from '@/lib/format'
import { fmtMs, fmtRate, type MetricsWindow, useSourceJobs } from '@/lib/metrics-api'

const sourceRoute = getRouteApi('/sources/$name')

/** Counts in the tables and figures: `6,420`, `9.4`, `0`. */
const fmtNum = (n: number) =>
  n >= 100
    ? Math.round(n).toLocaleString('en-US')
    : n >= 10
      ? n.toFixed(0)
      : n === 0
        ? '0'
        : n.toFixed(1).replace(/\.0$/, '')

/** Job lines in Search around a time: `flow:"notify_job"`, oldest first. */
const jobSearch = (name: string, from: number, to: number, job?: string | null) => ({
  source: name,
  q: job ? `flow:"${job}"` : undefined,
  from,
  to,
  order: 'oldest' as const,
  view: 'lines' as const,
})

/** The window's job lines, a whole chart wide, as labels: start, three between, `now`. */
function labels(j: SourceJobs, zoomed: boolean): string[] {
  const span = j.to - j.from
  return [0, 0.25, 0.5, 0.75].map((f) => fmtClock(j.from + span * f)).concat(zoomed ? fmtClock(j.to) : 'now')
}

const SAMPLE: SourceJobs = {
  from: 0,
  to: 3_600_000,
  step_ms: 60_000,
  steps: Array.from({ length: 60 }, (_, i) => ({ t: i * 60_000, completed: 40, retried: 4, failed: 0 })),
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
    attempts: 12_000,
  },
  jobs: Array.from({ length: 4 }, (_, i) => ({
    name: `job_${'x'.repeat(i * 3)}`,
    queue: 'notifications',
    done_per_hour: 400,
    failed: 0,
    fail_rate: 0,
    retries: 0,
    wait_p95: 100,
    run_p95: 100,
  })),
  spike: null,
}

/**
 * portal · soft · v0.2 02.1 → a source's Jobs tab: where the numbers come
 * from and the window, four figures, jobs per minute (with a failure spike
 * banded and named), and the jobs table, most failures first.
 */
export function SourceJobsTab({
  name,
  range,
  zoom,
}: {
  name: string
  range: Range
  zoom?: { from: number; to: number }
}) {
  const navigate = sourceRoute.useNavigate()
  const go = useNavigate()
  const w: MetricsWindow = { range, zoom }
  const q = useSourceJobs(name, w)
  const j = q.data
  const loading = !j
  const shown = j ?? SAMPLE
  const s = shown.summary
  return (
    <div className="flex flex-col gap-3">
      <ComputedFrom
        aside={
          <RangePicker
            value={zoom ? null : range}
            onChange={(r) =>
              navigate({
                search: (x) => ({ ...x, window: r === '1h' ? undefined : r, from: undefined, to: undefined }),
                replace: true,
              })
            }
          />
        }
      >
        from one line per job attempt: job_id, queue, attempt, final, error, queue_wait_ms, duration_ms · a failure
        counts once, on the final attempt
      </ComputedFrom>

      <div className="flex gap-3">
        <FigureCard
          loading={loading}
          title="Throughput"
          value={`${fmtNum(s.per_min)} /min`}
          context={`${fmtCount(Math.round(s.completed))} jobs in ${zoom ? 'the window' : range}`}
        />
        <FigureCard
          loading={loading}
          title="Failed"
          value={s.fail_rate == null ? undefined : fmtRate(s.fail_rate)}
          tone={s.failed > 0 ? 'err' : 'ink'}
          context={`${fmtCount(Math.round(s.failed))} final ${s.failed === 1 ? 'failure' : 'failures'}`}
        />
        <FigureCard
          loading={loading}
          title="Retries"
          value={`${fmtNum(s.retries_per_hour)} /h`}
          tone={s.retried > 0 ? 'warn' : 'ink'}
          context={
            s.top_retry_job && s.top_retry_share != null
              ? `${s.top_retry_job} is ${Math.round(s.top_retry_share * 100)}% of them`
              : 'no retries in the window'
          }
        />
        <FigureCard
          loading={loading}
          title="Queue wait p95"
          value={s.wait_p95 == null ? undefined : fmtMs(s.wait_p95)}
          context={s.wait_p50 == null ? 'needs queue_wait_ms' : `p50 ${fmtMs(s.wait_p50)} · from queue_wait_ms`}
        />
      </div>

      <ChartCard
        title={`Jobs per minute · ${zoom ? 'window' : range}`}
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
        labels={labels(shown, !!zoom)}
        caption={
          j?.spike ? (
            <SpikeCaption
              action={
                <Link
                  to="/search"
                  search={jobSearch(name, j.spike.from, j.spike.to, j.spike.job)}
                  className="flex shrink-0 items-center gap-1 font-medium text-ink text-small outline-none hover:underline focus-visible:underline"
                >
                  Open in stream <ArrowRightIcon className="size-3" />
                </Link>
              }
            >
              {[
                `${fmtClock(j.spike.from)}–${fmtClock(j.spike.to)}`,
                j.spike.job,
                j.spike.error ? `${j.spike.error} spike` : 'failure spike',
                `${fmtCount(Math.round(j.spike.failures))} failures`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </SpikeCaption>
          ) : null
        }
      >
        <StackedBars
          steps={shown.steps}
          band={j?.spike ? [j.spike.first_step, j.spike.last_step] : undefined}
          label={`Jobs per minute, ${zoom ? 'zoomed window' : `last ${range}`}`}
        />
      </ChartCard>

      <DataTable
        title="Jobs"
        meta={`${shown.jobs.length} job ${shown.jobs.length === 1 ? 'name' : 'names'} · sorted by failures`}
        columns={jobColumns(true)}
        rows={shown.jobs}
        rowKey={(r) => `${r.name}\t${r.queue}`}
        rowLabel={(r) => r.name}
        density="sm"
        loading={loading}
        sample={SAMPLE.jobs}
        onRowClick={(r) => go({ to: '/search', search: jobSearch(name, shown.from, shown.to, r.name) })}
        empty="No job attempts in this window."
      />
    </div>
  )
}

/** The jobs table's columns; the full Jobs tab adds fail %. */
function jobColumns(full: boolean): Column<JobRow>[] {
  const cols: Column<JobRow>[] = [
    {
      id: 'job',
      header: full ? 'Job · queue' : 'Job',
      cell: (r) => <CellPair main={r.name} note={r.queue || undefined} />,
    },
    { id: 'done', header: 'done /h', width: 64, align: 'right', cell: (r) => fmtNum(r.done_per_hour) },
    {
      id: 'failed',
      header: 'failed',
      width: 56,
      align: 'right',
      cell: (r) => <span className={r.failed > 0 ? CELL_TONE.err : CELL_TONE.muted}>{fmtNum(r.failed)}</span>,
    },
  ]
  if (full) {
    cols.push({
      id: 'pct',
      header: 'fail %',
      width: 56,
      align: 'right',
      cell: (r) => (
        <span
          className={
            (r.fail_rate ?? 0) >= 0.01 ? CELL_TONE.err : (r.fail_rate ?? 0) > 0 ? CELL_TONE.warn : CELL_TONE.muted
          }
        >
          {r.fail_rate == null ? '—' : fmtRate(r.fail_rate)}
        </span>
      ),
    })
  }
  cols.push(
    {
      id: 'retries',
      header: 'retries',
      width: 60,
      align: 'right',
      cell: (r) => <span className={r.retries >= 10 ? CELL_TONE.warn : undefined}>{fmtNum(r.retries)}</span>,
    },
    {
      id: 'wait',
      header: full ? 'wait p95' : 'queue p95',
      width: 72,
      align: 'right',
      cell: (r) => (
        <span className={(r.wait_p95 ?? 0) >= 4000 ? CELL_TONE.warn : undefined}>
          {r.wait_p95 == null ? '—' : fmtMs(r.wait_p95)}
        </span>
      ),
    },
    {
      id: 'run',
      header: 'run p95',
      width: 72,
      align: 'right',
      cell: (r) => (r.run_p95 == null ? '—' : fmtMs(r.run_p95)),
    },
  )
  return cols
}

/**
 * 02.2 → the jobs card on the Overview of a source that writes requests and
 * job attempts: the table, failing jobs first, and a way to the Jobs tab.
 */
export function JobsCard({ name, j }: { name: string; j: SourceJobs }) {
  const navigate = sourceRoute.useNavigate()
  const go = useNavigate()
  const failing = j.jobs.filter((r) => r.failed > 0).length
  const queues = [...new Set(j.jobs.map((r) => r.queue).filter(Boolean))]
  return (
    <DataTable
      title="Jobs"
      meta={[
        `${j.jobs.length} ${j.jobs.length === 1 ? 'job' : 'jobs'}`,
        queues.length ? queues.slice(0, 2).join(' and ') + (queues.length > 2 ? ` +${queues.length - 2}` : '') : null,
        failing ? `${failing} failing` : null,
      ]
        .filter(Boolean)
        .join(' · ')}
      actions={
        <Button
          variant="secondary"
          className="h-7 rounded-full bg-sunken px-3 text-small hover:bg-track"
          onClick={() => navigate({ search: (x) => ({ ...x, tab: 'jobs' }), replace: true })}
        >
          Open Jobs tab
        </Button>
      }
      columns={jobColumns(false)}
      rows={j.jobs.slice(0, 5)}
      rowKey={(r) => `${r.name}\t${r.queue}`}
      rowLabel={(r) => r.name}
      density="sm"
      onRowClick={(r) => go({ to: '/search', search: jobSearch(name, j.from, j.to, r.name) })}
    />
  )
}

/** Under the Overview of a source with jobs: where the card comes from. */
export function JobsHint() {
  return (
    <p className="flex items-center gap-2 px-1 font-mono text-micro text-muted-foreground">
      <InfoIcon aria-hidden className="size-3.25 shrink-0 text-faint" />
      the Jobs tab and this card appear once a source writes job lines (job_id with attempt), next to its routes · a
      pure worker opens on Jobs instead
    </p>
  )
}
