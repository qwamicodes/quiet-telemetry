import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import type { Range } from '@/components/metrics/range-picker'
import type {
  AffectedRoute,
  BackfillStatus,
  CommonField,
  Deploy,
  DeployImpact,
  ErrorGroupDetail,
  ErrorGroupRow,
  FieldStat,
  FieldUse,
  GroupMute,
  JobRow,
  JobSpike,
  JobStep,
  JobSummary,
  LastError,
  LatestError,
  MetricStep,
  MetricSummary,
  RouteImpact,
  RouteMetrics,
  SourceErrors,
  SourceFieldStats,
  SourceJobs,
  SourceMetrics,
  SourceRoutes,
} from '@/gen'
import { fetchJson, sendJson } from '@/lib/api'

const num = z.number()
const maybe = z.number().nullable()

const metricStep = z.object({
  t: num,
  rpm: num,
  err5: maybe,
  err4: maybe,
  p50: maybe,
  p95: maybe,
  p99: maybe,
  request_lines: num,
  unweighted: num,
}) satisfies z.ZodType<MetricStep>

const metricSummary = z.object({
  rpm: num,
  prev_rpm: maybe,
  err5: maybe,
  err4: maybe,
  p50: maybe,
  p95: maybe,
  p99: maybe,
  requests: num,
  request_lines: num,
  lines: num,
  timed: num,
  unweighted: num,
}) satisfies z.ZodType<MetricSummary>

const deploy = z.object({
  at: num,
  version: z.string(),
  previous: z.string(),
  field: z.string(),
}) satisfies z.ZodType<Deploy>

const routeImpact = z.object({
  method: z.string(),
  route: z.string(),
  no_route: z.boolean(),
  err5_before: maybe,
  err5_after: maybe,
  p95_before: maybe,
  p95_after: maybe,
  change: z.enum(['new_errors', 'more_errors', 'slower', 'no_change']),
}) satisfies z.ZodType<RouteImpact>

export const deployImpact = z
  .object({
    deploy,
    err5_before: maybe,
    err5_after: maybe,
    p95_before: maybe,
    p95_after: maybe,
    errors: z.boolean(),
    first_line_at: maybe,
    first_error_at: maybe,
    routes: z.array(routeImpact),
  })
  .nullable() satisfies z.ZodType<DeployImpact | null>

const backfillStatus = z.object({
  hours_done: num,
  hours_total: num,
  lines: num,
  eta_ms: maybe,
}) satisfies z.ZodType<BackfillStatus>

export const sourceMetrics = z.object({
  from: num,
  to: num,
  step_ms: num,
  steps: z.array(metricStep),
  summary: metricSummary,
  deploys: z.array(deploy),
  counted_from: maybe,
  backfill: backfillStatus.nullable(),
}) satisfies z.ZodType<SourceMetrics>

const routeMetrics = z.object({
  method: z.string(),
  route: z.string(),
  no_route: z.boolean(),
  rpm: num,
  err5: maybe,
  err4: maybe,
  p50: maybe,
  p95: maybe,
  trend: z.array(num),
}) satisfies z.ZodType<RouteMetrics>

export const sourceRoutes = z.object({
  from: num,
  to: num,
  routes: z.array(routeMetrics),
}) satisfies z.ZodType<SourceRoutes>

/** What the Overview reads: a named window, or an exact range after a zoom. */
export type MetricsWindow = { range: Range; zoom?: { from: number; to: number } }

function windowQuery(w: MetricsWindow) {
  return w.zoom ? `from=${Math.round(w.zoom.from)}&to=${Math.round(w.zoom.to)}` : `window=${w.range}`
}

const path = (name: string, what: 'metrics' | 'routes', w: MetricsWindow) =>
  `/api/sources/${encodeURIComponent(name)}/${what}?${windowQuery(w)}`

/** The three cards. A live window refreshes every 15s; a zoom is fixed. */
export function useSourceMetrics(name: string, w: MetricsWindow) {
  return useQuery({
    queryKey: ['source-metrics', name, w.range, w.zoom?.from, w.zoom?.to],
    queryFn: ({ signal }) => fetchJson(path(name, 'metrics', w), sourceMetrics, { signal }),
    refetchInterval: w.zoom ? false : 15_000,
    placeholderData: keepPreviousData,
  })
}

const jobStep = z.object({ t: num, completed: num, retried: num, failed: num }) satisfies z.ZodType<JobStep>
const jobSummary = z.object({
  per_min: num,
  completed: num,
  failed: num,
  fail_rate: maybe,
  retried: num,
  retries_per_hour: num,
  top_retry_job: z.string().nullable(),
  top_retry_share: maybe,
  wait_p50: maybe,
  wait_p95: maybe,
  attempts: num,
}) satisfies z.ZodType<JobSummary>
const jobRow = z.object({
  name: z.string(),
  queue: z.string(),
  done_per_hour: num,
  failed: num,
  fail_rate: maybe,
  retries: num,
  wait_p95: maybe,
  run_p95: maybe,
}) satisfies z.ZodType<JobRow>
const jobSpike = z.object({
  from: num,
  to: num,
  failures: num,
  first_step: num,
  last_step: num,
  job: z.string().nullable(),
  error: z.string().nullable(),
}) satisfies z.ZodType<JobSpike>
export const sourceJobs = z.object({
  from: num,
  to: num,
  step_ms: num,
  steps: z.array(jobStep),
  summary: jobSummary,
  jobs: z.array(jobRow),
  spike: jobSpike.nullable(),
}) satisfies z.ZodType<SourceJobs>

/** Job attempts: the Jobs tab (02.1) and the jobs card (02.2). */
export function useSourceJobs(name: string, w: MetricsWindow, enabled = true) {
  return useQuery({
    queryKey: ['source-jobs', name, w.range, w.zoom?.from, w.zoom?.to],
    queryFn: ({ signal }) =>
      fetchJson(`/api/sources/${encodeURIComponent(name)}/jobs?${windowQuery(w)}`, sourceJobs, { signal }),
    refetchInterval: w.zoom ? false : 15_000,
    placeholderData: keepPreviousData,
    enabled,
  })
}

const groupMute = z.object({
  at: num,
  by: z.string(),
  note: z.string().nullable(),
  reopen_per_bar: num,
}) satisfies z.ZodType<GroupMute>
const errorGroupRow = z.object({
  fp: z.string(),
  kind: z.enum(['stack', 'no_stack', 'status', 'message']),
  title: z.string(),
  sub: z.string(),
  events: num,
  histogram: z.array(num),
  first_seen: num,
  last_seen: num,
  routes: num,
  status: maybe,
  mute: groupMute.nullable(),
}) satisfies z.ZodType<ErrorGroupRow>
const lastError = z.object({ title: z.string(), at: num }) satisfies z.ZodType<LastError>
export const sourceErrors = z.object({
  from: num,
  to: num,
  open: z.array(errorGroupRow),
  muted: z.array(errorGroupRow),
  open_events: num,
  muted_events: num,
  request_lines: num,
  last_error: lastError.nullable(),
  groups_24h: num,
}) satisfies z.ZodType<SourceErrors>
const affectedRoute = z.object({ route: z.string(), events: num, status: maybe }) satisfies z.ZodType<AffectedRoute>
const commonField = z.object({
  key: z.string(),
  value: z.string(),
  count: num,
  of: num,
}) satisfies z.ZodType<CommonField>
const latestError = z.object({
  at: num,
  flow_id: z.string().nullable(),
  line_id: num,
  duration_ms: maybe,
  version: z.string().nullable(),
  message: z.string().nullable(),
}) satisfies z.ZodType<LatestError>
export const errorGroupDetail = z.object({
  group: errorGroupRow,
  histogram: z.array(num),
  frames: z.string().nullable(),
  fields: z.array(z.tuple([z.string(), z.string()])),
  affected: z.array(affectedRoute),
  common: commonField.nullable(),
  latest: latestError.nullable(),
  reopen_per_bar: maybe,
}) satisfies z.ZodType<ErrorGroupDetail>

const errorsPath = (name: string) => `/api/sources/${encodeURIComponent(name)}/errors`

/** The Errors tab (03): groups in the window, open and muted. */
export function useSourceErrors(name: string, w: MetricsWindow) {
  return useQuery({
    queryKey: ['source-errors', name, w.range, w.zoom?.from, w.zoom?.to],
    queryFn: ({ signal }) => fetchJson(`${errorsPath(name)}?${windowQuery(w)}`, sourceErrors, { signal }),
    refetchInterval: w.zoom ? false : 15_000,
    placeholderData: keepPreviousData,
  })
}

/** One group's panel; nothing while no group is picked. */
export function useErrorGroup(name: string, fp: string | undefined, w: MetricsWindow) {
  return useQuery({
    queryKey: ['error-group', name, fp, w.range, w.zoom?.from, w.zoom?.to],
    queryFn: ({ signal }) =>
      fetchJson(`${errorsPath(name)}/${encodeURIComponent(fp ?? '')}?${windowQuery(w)}`, errorGroupDetail, { signal }),
    enabled: !!fp,
    refetchInterval: w.zoom ? false : 15_000,
  })
}

/** Mute or unmute a group (03.2); the tab and panel read again after. */
export function useMuteGroup(name: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ fp, mute, note }: { fp: string; mute: boolean; note?: string }) =>
      sendJson(`${errorsPath(name)}/${encodeURIComponent(fp)}/mute`, {
        method: mute ? 'POST' : 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: mute ? JSON.stringify({ note: note || null }) : undefined,
      }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['source-errors', name] })
      qc.invalidateQueries({ queryKey: ['error-group', name] })
    },
  })
}

const fieldUse = z.object({
  kind: z.enum(['metric', 'join', 'search', 'conflict']),
  label: z.string(),
}) satisfies z.ZodType<FieldUse>
const fieldStat = z.object({
  key: z.string(),
  kind: z.string(),
  mixed: z.boolean(),
  contract: z.boolean(),
  error: z.boolean(),
  coverage: num,
  distinct: maybe,
  example: z.string(),
  used_for: fieldUse,
}) satisfies z.ZodType<FieldStat>
export const sourceFieldStats = z.object({
  from: num,
  to: num,
  lines: num,
  read: num,
  fields: z.array(fieldStat),
}) satisfies z.ZodType<SourceFieldStats>

/** The Fields tab (04.1): every field the window's lines carried. */
export function useFieldStats(name: string, w: MetricsWindow) {
  return useQuery({
    queryKey: ['field-stats', name, w.range, w.zoom?.from, w.zoom?.to],
    queryFn: ({ signal }) =>
      fetchJson(`/api/sources/${encodeURIComponent(name)}/field-stats?${windowQuery(w)}`, sourceFieldStats, {
        signal,
      }),
    refetchInterval: w.zoom ? false : 30_000,
    placeholderData: keepPreviousData,
  })
}

/** The newest deploy in the window that changed 5xx or p95 (01.2), or `null`. */
export function useDeployImpact(name: string, w: MetricsWindow) {
  return useQuery({
    queryKey: ['deploy-impact', name, w.range, w.zoom?.from, w.zoom?.to],
    queryFn: ({ signal }) =>
      fetchJson(`/api/sources/${encodeURIComponent(name)}/deploy-impact?${windowQuery(w)}`, deployImpact, { signal }),
    refetchInterval: w.zoom ? false : 30_000,
    placeholderData: keepPreviousData,
  })
}

/** The routes table, busiest first. */
export function useSourceRoutes(name: string, w: MetricsWindow) {
  return useQuery({
    queryKey: ['source-routes', name, w.range, w.zoom?.from, w.zoom?.to],
    queryFn: ({ signal }) => fetchJson(path(name, 'routes', w), sourceRoutes, { signal }),
    refetchInterval: w.zoom ? false : 15_000,
    placeholderData: keepPreviousData,
  })
}

// ---- formats ----------------------------------------------------------------------

/** Requests per minute: `2,310`, `9.4`, `0.31`. */
export function fmtRpm(rpm: number): string {
  if (rpm >= 100) return Math.round(rpm).toLocaleString('en-US')
  if (rpm >= 10) return rpm.toFixed(0)
  if (rpm >= 1) return rpm.toFixed(1).replace(/\.0$/, '')
  return rpm === 0 ? '0' : rpm.toFixed(2)
}

/** A rate as on the boards: `0.41%` under 1%, `3.8%` under 10%, `31%` above; `0.0%` for none. */
export function fmtRate(share: number): string {
  const p = share * 100
  if (p === 0) return '0.0%'
  if (p < 1) return `${p.toFixed(2)}%`
  if (p < 10) return `${p.toFixed(1)}%`
  return `${Math.round(p)}%`
}

/** A duration: `41ms`, `212ms`, `1.5s`, `38s`. */
export function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.round(ms / 1000)}s`
}

/** `+4% vs prev 1h`, or nothing when there is no earlier window to compare with. */
export function fmtChange(now: number, prev: number | null, range: string): string | null {
  if (prev == null || prev <= 0) return null
  const d = Math.round(((now - prev) / prev) * 100)
  return `${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d)}% vs prev ${range}`
}
