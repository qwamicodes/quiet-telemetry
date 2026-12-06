import { cn } from '@/lib/utils'

/** Bar shapes from portal · soft · v0.2. */
const SIZE = {
  /** "Trend · 1h" in a routes row: 3px bars, 5px apart, 18 tall. */
  row: { bar: 3, step: 5, height: 18 },
  /** "24h" in an error-group row: 2px bars, 4px apart, 18 tall. */
  mini: { bar: 2, step: 4, height: 18 },
  /** The error group panel: 5px bars, 8px apart, 40 tall, stretched to the panel. */
  panel: { bar: 5, step: 8, height: 40 },
} as const

/**
 * Bars over a window, from the bottom. Brand by default, `tone="err"` for
 * error counts; a bar in `err` marks a bad step. An empty step is a 2px stub.
 */
export function TrendBars({
  values,
  err,
  tone = 'brand',
  size = 'row',
  ceiling,
  label,
  className,
}: {
  values: number[]
  /** Steps to draw in err, by index. */
  err?: ReadonlySet<number>
  /** `muted`: a muted error group's grey bars (03.2). */
  tone?: 'brand' | 'err' | 'muted'
  /** The value at the top of the bars, when it is above the largest (a muted group's reopen rate). */
  ceiling?: number
  size?: keyof typeof SIZE
  /** What the bars show, for screen readers: "requests per 2.5 min, last 1h". */
  label: string
  className?: string
}) {
  const { bar, step, height } = SIZE[size]
  const max = Math.max(1, ceiling ?? 0, ...values)
  const width = values.length * step - (step - bar)
  const stretch = size === 'panel'
  const fill = tone === 'err' ? 'var(--soft-err)' : tone === 'muted' ? 'var(--soft-faint)' : 'var(--soft-brand)'
  return (
    <svg
      role="img"
      aria-label={label}
      width={stretch ? '100%' : width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio={stretch ? 'none' : undefined}
      className={cn('block shrink-0', className)}
    >
      {values.map((v, i) => {
        const h = v > 0 ? Math.max(2, Math.round((v / max) * height)) : 2
        return (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-position bars
            key={i}
            x={i * step}
            y={height - h}
            width={bar}
            height={h}
            fill={v === 0 && tone === 'brand' ? 'var(--soft-track)' : err?.has(i) ? 'var(--soft-err)' : fill}
          />
        )
      })}
    </svg>
  )
}
