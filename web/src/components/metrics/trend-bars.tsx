import { cn } from '@/lib/utils'

/**
 * portal · soft · v0.2 → "Trend · 1h" in a table row: 24 bars, 3px wide,
 * 5px apart, up to 18px tall, from the bottom. Brand by default; a bar marked
 * `err` is a bad step (failed jobs, a 5xx spike). An empty step is a 2px stub.
 */
export function TrendBars({
  values,
  err,
  label,
  className,
}: {
  values: number[]
  /** Steps to draw in err, by index. */
  err?: ReadonlySet<number>
  /** What the bars show, for screen readers: "requests per 2.5 min, last 1h". */
  label: string
  className?: string
}) {
  const max = Math.max(1, ...values)
  const width = values.length * 5 - 2
  return (
    <svg
      role="img"
      aria-label={label}
      width={width}
      height="18"
      viewBox={`0 0 ${width} 18`}
      className={cn('block shrink-0', className)}
    >
      {values.map((v, i) => {
        const h = v > 0 ? Math.max(3, Math.round((v / max) * 18)) : 2
        return (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-position bars
            key={i}
            x={i * 5}
            y={18 - h}
            width="3"
            height={h}
            fill={v === 0 ? 'var(--soft-track)' : err?.has(i) ? 'var(--soft-err)' : 'var(--soft-brand)'}
          />
        )
      })}
    </svg>
  )
}
