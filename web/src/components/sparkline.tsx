import type { Bucket } from '@/gen'
import { cn } from '@/lib/utils'

/**
 * A row-sized volume chart: the last hour as thin rounded ticks on a canvas
 * pill, errors red (design 06.1). Quiet minutes are a faint dot.
 */
export function Sparkline({ buckets, bars = 24, className }: { buckets: Bucket[]; bars?: number; className?: string }) {
  // Fold the minute buckets into `bars` ticks.
  const per = Math.max(1, Math.ceil(buckets.length / bars))
  const folded: { count: number; error: number }[] = []
  for (let i = 0; i < buckets.length; i += per) {
    const part = buckets.slice(i, i + per)
    folded.push({ count: part.reduce((n, b) => n + b.count, 0), error: part.reduce((n, b) => n + b.error, 0) })
  }
  const max = Math.max(1, ...folded.map((b) => b.count))
  return (
    <span
      aria-hidden
      data-testid="sparkline"
      className={cn(
        'flex h-5 w-[120px] shrink-0 items-center justify-between rounded-full bg-canvas px-1.5',
        className,
      )}
    >
      {folded.map((b, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed-position ticks
          key={i}
          className={cn(
            'w-0.5 shrink-0 rounded-full',
            b.count === 0 ? 'h-0.5 bg-faint/50' : b.error * 2 > b.count ? 'bg-err' : 'bg-chart-1',
          )}
          style={b.count ? { height: Math.max(3, Math.round((b.count / max) * 18)) } : undefined}
        />
      ))}
    </span>
  )
}
