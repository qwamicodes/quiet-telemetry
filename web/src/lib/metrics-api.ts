import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import type { Range } from '@/components/metrics/range-picker'
import type {
  BackfillStatus,
  Deploy,
  DeployImpact,
  MetricStep,
  MetricSummary,
  RouteImpact,
  RouteMetrics,
  SourceMetrics,
  SourceRoutes,
} from '@/gen'
import { fetchJson } from '@/lib/api'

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
