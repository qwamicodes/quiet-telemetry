import type { ReactNode } from 'react'
import { Skeleton } from 'skullet/react'
import { MetricValue } from '@/components/metrics/metric-value'
import { cn } from '@/lib/utils'

/**
 * portal · soft · v0.2 02.1 → a figure: one number with its title and one line
 * under it ("Throughput · 182 /min · 10,926 jobs in 1h"). No chart.
 */
export function FigureCard({
  title,
  value,
  tone,
  context,
  loading,
  className,
}: {
  title: string
  value?: ReactNode
  tone?: 'ink' | 'err' | 'warn' | 'faint'
  context?: ReactNode
  /** Drawn by skullet from a sample figure, the same size as a loaded one. */
  loading?: boolean
  className?: string
}) {
  const shown = loading ? { value: '182 /min', context: '10,926 jobs in 1h' } : { value, context }
  return (
    <section
      aria-label={title}
      aria-busy={loading || undefined}
      className={cn('flex min-w-0 flex-1 flex-col gap-1.5 rounded-card bg-surface px-4.5 py-4', className)}
    >
      <h3 className="text-muted-foreground text-small">{title}</h3>
      <Skeleton id={`metrics-figure:${title}`} loading={loading} label={`Loading ${title}`}>
        <div className="flex flex-col gap-1.5">
          <MetricValue value={shown.value ?? '—'} tone={shown.value == null ? 'faint' : tone} />
          {shown.context != null && <p className="font-mono text-muted-foreground text-small">{shown.context}</p>}
        </div>
      </Skeleton>
    </section>
  )
}
