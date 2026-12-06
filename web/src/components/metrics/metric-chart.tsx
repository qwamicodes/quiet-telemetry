import { type PointerEvent, type ReactNode, useId, useRef, useState } from 'react'
import { HatchChip } from '@/components/metrics/hatch'
import { cn } from '@/lib/utils'

/** The chart's drawing box: the card stretches it, strokes keep their width. */
const W = 340
const H = 64
const HEADROOM = 1.25

/**
 * One line on a metric chart.
 * - `area` fills under the line (Requests, a zoomed 5xx).
 * - `faint` is drawn but never counted (4xx), thinner, warn at 55%.
 * - `dashed` marks lines kept without sample_rate; `dotted` is p99.
 */
export type ChartSeries = {
  /** One value per time step; `null` is a gap (nothing to draw there). */
  values: (number | null)[]
  tone: 'brand' | 'err' | 'warn' | 'faint'
  area?: boolean
  faint?: boolean
  stroke?: 'solid' | 'dashed' | 'dotted'
}

const STROKE: Record<ChartSeries['tone'], string> = {
  brand: 'var(--soft-brand)',
  err: 'var(--soft-err)',
  warn: 'var(--soft-warn)',
  faint: 'var(--soft-faint)',
}
const AREA: Partial<Record<ChartSeries['tone'], string>> = {
  brand: 'var(--soft-chart-area)',
  err: 'var(--soft-chart-err-area)',
}
const DASH = { solid: undefined, dashed: '4 3', dotted: '3 2' } as const

/**
 * metric chart card · v0.2 → the 64px chart. Lines share one scale; deploys
 * are dashed rules; a backfill hatches the part not counted yet; dragging
 * across it picks a window to zoom into.
 */
export function MetricChart({
  series,
  deploys = [],
  fillingUntil,
  onZoom,
  scale = 'linear',
  label,
  className,
}: {
  series: ChartSeries[]
  /** Where versions changed, as a share of the width (0 to 1). */
  deploys?: number[]
  /** Backfill: the share of the width (from the left) still being counted, hatched. */
  fillingUntil?: number
  /** Called with the dragged window as shares of the width (0 to 1). */
  onZoom?: (from: number, to: number) => void
  /** `log` for latency, so p50, p95 and p99 each get room instead of p99 flattening the rest. */
  scale?: 'linear' | 'log'
  /** What the chart shows, for screen readers: "Requests per minute, last 1h". */
  label: string
  className?: string
}) {
  const hatchId = useId()
  const all = series.flatMap((s) => s.values.filter((v): v is number => v != null && v > 0))
  // Headroom over the highest value, so steady traffic sits a third down like the board, not on the edge.
  const y = yScale(all, scale)
  const startX = fillingUntil ? fillingUntil * W + 2 : 0
  const { drag, handlers } = useDragWindow(onZoom)

  return (
    <div className={cn('relative h-16 shrink-0 select-none', onZoom && 'cursor-crosshair', className)} {...handlers}>
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="block size-full overflow-visible"
      >
        {fillingUntil != null && fillingUntil > 0 && (
          <>
            <defs>
              <pattern id={hatchId} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="2" height="6" fill="var(--soft-chart-hatch)" />
              </pattern>
            </defs>
            <rect x="0" y="8" width={fillingUntil * W - 2} height={H - 8} rx="6" fill="var(--soft-hover)" />
            <rect x="0" y="8" width={fillingUntil * W - 2} height={H - 8} rx="6" fill={`url(#${hatchId})`} />
          </>
        )}
        {deploys.map((at) => (
          <line
            key={at}
            x1={at * W}
            x2={at * W}
            y1="0"
            y2={H}
            stroke="var(--soft-muted)"
            strokeDasharray="2 3"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        {series.map((s, i) => {
          const pts = points(s.values, y, startX)
          const line = path(pts)
          const fill = s.stroke === 'dashed' ? 'var(--soft-chart-area-faint)' : AREA[s.tone]
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: series keep their order
            <g key={i}>
              {s.area && fill && line && (
                <path d={`${line} L${pts.at(-1)?.[0]} ${H} L${pts[0][0]} ${H} Z`} fill={fill} />
              )}
              {line && (
                <path
                  d={line}
                  fill="none"
                  stroke={s.faint ? 'var(--soft-chart-faint)' : STROKE[s.tone]}
                  strokeWidth={s.faint ? 1.25 : 1.5}
                  strokeDasharray={DASH[s.stroke ?? 'solid']}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </g>
          )
        })}
      </svg>
      {fillingUntil != null && fillingUntil > 0 && (
        <span
          className="absolute top-2 bottom-0 flex items-center justify-center"
          style={{ left: 0, width: `${fillingUntil * 100}%` }}
        >
          <HatchChip>filling in</HatchChip>
        </span>
      )}
      {drag && (
        <span
          aria-hidden
          className="absolute inset-y-0 rounded-xs bg-chart-zoom"
          style={{ left: `${Math.min(drag.a, drag.b) * 100}%`, width: `${Math.abs(drag.b - drag.a) * 100}%` }}
        />
      )}
    </div>
  )
}

/** A chart with nothing to draw: a dashed baseline and one way out ("try last 24h"). */
export function EmptyChart({ action, onAction }: { action?: ReactNode; onAction?: () => void }) {
  return (
    <div className="relative flex h-16 shrink-0 items-center justify-center">
      <span aria-hidden className="absolute inset-x-0 bottom-1 border-line border-t border-dashed" />
      {action && (
        <HatchChip surface="hover" onClick={onAction}>
          {action}
        </HatchChip>
      )}
    </div>
  )
}

/** Value → share of the chart's height (0 at the bottom, 1 at the top). */
function yScale(values: number[], scale: 'linear' | 'log'): (v: number) => number {
  const max = Math.max(1, ...values) * HEADROOM
  if (scale === 'linear') return (v) => v / max
  // Log: from half the smallest value, so the lowest line keeps off the floor.
  const lo = Math.log(Math.max(1e-6, Math.min(...values, max) / 2))
  const hi = Math.log(max)
  return (v) => (v <= 0 ? 0 : Math.max(0, (Math.log(v) - lo) / (hi - lo || 1)))
}

/** Each value's spot in the drawing box; gaps (`null`) end a line. */
function points(values: (number | null)[], y: (v: number) => number, startX: number): [number, number][] {
  const span = W - startX
  const step = values.length > 1 ? span / (values.length - 1) : 0
  const out: [number, number][] = []
  values.forEach((v, i) => {
    if (v == null) return
    out.push([startX + i * step, H - 2 - y(v) * (H - 10)])
  })
  return out
}

function path(pts: [number, number][]) {
  if (pts.length === 0) return ''
  return pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ')
}

/** Drag across the chart to pick a window; a click without a drag does nothing. */
function useDragWindow(onZoom?: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null)
  const box = useRef<DOMRect | null>(null)
  const at = (e: PointerEvent) => {
    const r = box.current
    return r ? Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) : 0
  }
  if (!onZoom) return { drag: null, handlers: {} }
  return {
    drag,
    handlers: {
      onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
        if (e.button !== 0) return
        box.current = e.currentTarget.getBoundingClientRect()
        e.currentTarget.setPointerCapture(e.pointerId)
        const x = at(e)
        setDrag({ a: x, b: x })
      },
      onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
        if (drag) setDrag({ ...drag, b: at(e) })
      },
      onPointerUp: () => {
        if (drag && Math.abs(drag.b - drag.a) > 0.02) onZoom(Math.min(drag.a, drag.b), Math.max(drag.a, drag.b))
        setDrag(null)
      },
      onPointerCancel: () => setDrag(null),
    },
  }
}
