import type { ReactNode } from 'react'
import { Skeleton } from 'skullet/react'
import { cn } from '@/lib/utils'

/** One step of a stacked bar: counts per kind, drawn bottom up in this order. */
export type StackStep = { completed: number; retried: number; failed: number }

const H = 84
const BAR = 14
const STEP = 18
const KINDS = [
  ['completed', 'var(--soft-brand)'],
  ['retried', 'var(--soft-warn)'],
  ['failed', 'var(--soft-err)'],
] as const

/**
 * portal · soft · v0.2 02.1 → "Jobs per minute": a bar per step, completed
 * at the bottom, then retried, then failed. A spike's steps get an err band
 * drawn over them. Stretches to the card; 84px tall.
 */
export function StackedBars({
  steps,
  band,
  label,
  className,
}: {
  steps: StackStep[]
  /** First and last step of a spike, inclusive, banded in err. */
  band?: [number, number]
  label: string
  className?: string
}) {
  const width = Math.max(STEP, steps.length * STEP - (STEP - BAR))
  const max = Math.max(1, ...steps.map((s) => s.completed + s.retried + s.failed)) * 1.15
  return (
    <svg
      role="img"
      aria-label={label}
      width="100%"
      height={H}
      viewBox={`0 0 ${width} ${H}`}
      preserveAspectRatio="none"
      className={cn('block shrink-0', className)}
    >
      {steps.map((s, i) => {
        let top = H
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed-position bars
          <g key={i}>
            {KINDS.map(([kind, fill]) => {
              const h = Math.round((s[kind] / max) * H)
              if (h <= 0) return null
              top -= h
              return <rect key={kind} x={i * STEP} y={top} width={BAR} height={h} fill={fill} />
            })}
          </g>
        )
      })}
      {band && (
        <rect
          data-band
          x={band[0] * STEP - 4}
          y="0"
          width={(band[1] - band[0]) * STEP + BAR + 8}
          height={H}
          fill="var(--soft-chart-band)"
        />
      )}
    </svg>
  )
}

/**
 * The card a wide chart sits in: title on the left, legend on the right,
 * the chart, time labels spread under it, then an optional caption
 * (a spike's summary with a way into the stream).
 */
export function ChartCard({
  title,
  legend,
  labels,
  caption,
  loading,
  children,
  className,
}: {
  title: string
  legend?: ReactNode
  labels?: string[]
  caption?: ReactNode
  /** skullet draws the chart and labels from what's passed while it loads. */
  loading?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <section
      aria-label={title}
      aria-busy={loading || undefined}
      className={cn('flex flex-col gap-3 rounded-card bg-surface px-4.5 pt-4 pb-3.5', className)}
    >
      <header className="flex items-center justify-between gap-3">
        <h3 className="text-muted-foreground text-small">{title}</h3>
        {legend}
      </header>
      <Skeleton id={`metrics-chart:${title}`} loading={loading} label={`Loading ${title}`}>
        <div className="flex flex-col gap-3">
          {children}
          {labels && (
            <div className="flex justify-between font-mono text-faint text-micro">
              {labels.map((l) => (
                <span key={l}>{l}</span>
              ))}
            </div>
          )}
        </div>
      </Skeleton>
      {!loading && caption}
    </section>
  )
}

/** Under a chart: what the band is, in err ink, and one way to look at it. */
export function SpikeCaption({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5">
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-err" />
      <p className="min-w-0 truncate font-mono text-err-ink text-small">{children}</p>
      {action}
    </div>
  )
}
