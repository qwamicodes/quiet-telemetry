import type { ReactNode } from 'react'
import { Skeleton } from 'skullet/react'
import { MetricChart } from '@/components/metrics/metric-chart'
import { MetricValue } from '@/components/metrics/metric-value'
import { cn } from '@/lib/utils'

/**
 * metric chart card · v0.2: one number and its last window on a source's
 * Overview. Title with a legend (or a state pill) on the right, the value
 * with one line of context, a 64px chart, then three time labels or a note.
 * Every state keeps the 64px slot, so cards side by side stay aligned.
 */
export function MetricCard({
  title,
  aside,
  value,
  tone,
  context,
  chart,
  labels,
  note,
  noteTone = 'muted',
  loading,
  className,
}: {
  title: string
  /** Legend, state pill (zoom, sampled) or a faint word ("last 1h"). */
  aside?: ReactNode
  value?: ReactNode
  tone?: 'ink' | 'err' | 'warn' | 'faint'
  context?: ReactNode
  /** The 64px chart: `MetricChart`, `EmptyChart` or a `Hatch`. */
  chart?: ReactNode
  /** Start, middle and end of the window: "13:15", "13:45", "now". */
  labels?: [string, string, string]
  /** Instead of labels: why the card reads as it does. */
  note?: ReactNode
  noteTone?: 'muted' | 'warn'
  loading?: boolean
  className?: string
}) {
  // While loading, skullet measures the real card drawn from a sample, so the
  // skeleton is the card's exact shape and nothing moves when the numbers land.
  const shown = loading ? SAMPLE : { aside, value, tone, context, chart, labels, note }
  return (
    <section
      aria-label={title}
      aria-busy={loading || undefined}
      className={cn('flex min-w-0 flex-col gap-2.5 rounded-card bg-surface px-4.5 pt-4 pb-3.5', className)}
    >
      <header className="flex items-center justify-between gap-3">
        <h3 className="text-muted-foreground text-small">{title}</h3>
        {shown.aside && (
          <Skeleton id={`metrics-card-aside:${title}`} loading={loading}>
            {/* flex, so the aside is the same 14px tall loaded and loading */}
            <div className="flex">{shown.aside}</div>
          </Skeleton>
        )}
      </header>
      <Skeleton id={`metrics-card:${title}`} loading={loading} label={`Loading ${title}`}>
        <div className="flex flex-col gap-2.5">
          <MetricValue
            value={shown.value ?? '—'}
            tone={shown.value == null ? 'faint' : shown.tone}
            context={shown.context}
          />
          {shown.chart}
          {shown.note ? (
            <p className={cn('text-small', noteTone === 'warn' ? 'text-warn-ink' : 'text-muted-foreground')}>
              {shown.note}
            </p>
          ) : (
            shown.labels && (
              <div className="flex justify-between font-mono text-faint text-micro">
                {shown.labels.map((l) => (
                  <span key={l}>{l}</span>
                ))}
              </div>
            )
          )}
        </div>
      </Skeleton>
    </section>
  )
}

/** What a loading card is measured from: a typical requests card. */
const SAMPLE = {
  aside: <span className="font-mono text-micro">per min</span>,
  value: '2,310',
  tone: 'ink' as const,
  context: 'rpm · +4% vs prev 1h',
  chart: (
    <MetricChart
      label="Loading"
      series={[{ values: [5, 6, 5, 6, 5, 6, 5, 6, 5, 6, 5, 6], tone: 'brand', area: true }]}
    />
  ),
  labels: ['13:15', '13:45', 'now'] as [string, string, string],
  note: undefined,
}
