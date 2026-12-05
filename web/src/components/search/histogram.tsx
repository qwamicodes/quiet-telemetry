import type { Bucket } from '@/gen'
import { fmtClock, fmtCount } from '@/lib/format'
import { barWidth, type Span } from '@/lib/histogram-jump'
import { fmtDay } from '@/lib/history-search'
import { cn } from '@/lib/utils'

/**
 * Matches over time; a bar is red when it holds errors, amber for warnings.
 * With `onJump`, a bar is a button (click, or Enter / Space when focused) that
 * takes the results to its time; `selected` marks that bar.
 */
export function Histogram({
  buckets,
  since,
  until,
  selected = -1,
  onJump,
  unsearched = [],
}: {
  /**
   * Ranges retained history did not search (expired, gaps, not yet asked):
   * hatched, with what happened written over wide ones (v1.1-19, 21).
   */
  unsearched?: { from: number; to: number; label?: string }[]
  buckets: Bucket[]
  since: number
  until: number
  /** Index of the bar the results were taken to. */
  selected?: number
  onJump?: (span: Span, index: number) => void
}) {
  const max = Math.max(1, ...buckets.map((b) => b.count))
  const ticks = [0, 1 / 3, 2 / 3, 1].map((f) => since + (until - since) * f)
  // Over two days the axis reads in dates (`23 Oct`), else in clock times.
  const tick = until - since > 2 * 86_400_000 ? fmtDay : fmtClock
  const width = barWidth(buckets, since, until)
  const span = Math.max(1, until - since)
  const pct = (t: number) => `${(Math.min(1, Math.max(0, (t - since) / span)) * 100).toFixed(3)}%`
  const total = buckets.reduce((n, b) => n + b.count, 0)
  const levels = (
    [
      ['info', 'bg-brand', buckets.some((b) => b.info > 0)],
      ['warn', 'bg-warn', buckets.some((b) => b.warn > 0)],
      ['error', 'bg-err', buckets.some((b) => b.error > 0)],
    ] as const
  ).filter(([, , on]) => on)
  // soft · search time ruler (05.1): a white 32px track at radius 11; an empty bucket is a grey tick,
  // a bucket with matches a level-coloured pill whose height follows its count. Counts sit to the right.
  return (
    <figure aria-label="Matches over time" className="flex items-start gap-4">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="relative flex h-8 items-stretch overflow-clip rounded-[11px] bg-surface px-2">
          {unsearched
            .filter((u) => u.to > since && u.from < until)
            .map((u) => (
              <span
                key={`${u.from}-${u.to}`}
                aria-hidden={!u.label}
                data-testid="histogram-unsearched"
                style={{ left: pct(u.from), width: `calc(${pct(Math.min(u.to, until))} - ${pct(u.from)})` }}
                className="pointer-events-none absolute inset-y-0 flex items-center justify-center overflow-hidden bg-[repeating-linear-gradient(135deg,color-mix(in_oklab,var(--foreground)_5%,transparent)_0_1px,transparent_1px_7px)]"
              >
                {u.label && (u.to - u.from) / span > 0.12 && (
                  <span className="truncate px-2 font-mono text-[11px] text-muted-foreground leading-[18px]">
                    {u.label}
                  </span>
                )}
              </span>
            ))}
          {buckets.map((b, i) => {
            const end = i === buckets.length - 1 ? until : b.start + width
            const grey = unsearched.some((u) => b.start < u.to && end > u.from)
            const label = `${fmtClock(b.start)} · ${b.count} lines${grey ? ' · not searched' : ''}`
            const bar = b.count ? (
              <span
                style={{ height: `${Math.round(10 + (b.count / max) * 12)}px` }}
                className={cn('w-1 rounded-full', b.error ? 'bg-err' : b.warn ? 'bg-warn' : 'bg-brand')}
              />
            ) : (
              <span className="h-1.5 w-0.5 rounded-full bg-sunken" />
            )
            if (!onJump || !b.count)
              return (
                <span
                  key={b.start}
                  title={label}
                  data-unsearched={grey || undefined}
                  className="flex h-full flex-1 items-center justify-center"
                >
                  {bar}
                </span>
              )
            // The server folds the remainder of the range into the last bar.
            const to = i === buckets.length - 1 ? Math.max(b.start + width, until + 1) : b.start + width
            const isSelected = i === selected
            return (
              <button
                key={b.start}
                type="button"
                title={`${label} · click to jump`}
                aria-label={`${label}. Jump to ${fmtClock(b.start)}`}
                aria-pressed={isSelected}
                data-selected={isSelected || undefined}
                onClick={() => onJump({ from: b.start, to }, i)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
                }}
                className={cn(
                  'flex h-full flex-1 cursor-pointer items-center justify-center rounded-md outline-none',
                  'hover:bg-hover focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-ring/35',
                  isSelected && 'bg-brand-tint hover:bg-brand-tint',
                )}
              >
                {bar}
              </button>
            )
          })}
        </div>
        <figcaption className="flex justify-between font-mono text-[11px] text-muted-foreground leading-[14px] tabular-nums">
          {ticks.map((t) => (
            <span key={t}>{tick(t)}</span>
          ))}
        </figcaption>
      </div>
      <div className="flex h-8 w-[132px] shrink-0 flex-col items-end justify-center gap-0.5 max-md:hidden">
        <span className="font-medium text-[13px] text-foreground leading-4">
          {fmtCount(total)} {total === 1 ? 'event' : 'events'}
        </span>
        {levels.length > 0 && (
          <span className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground leading-[14px]">
            {levels.map(([name, dot]) => (
              <span key={name} className="flex items-center gap-1.5">
                <span aria-hidden className={cn('size-1.5 rounded-full', dot)} />
                {name}
              </span>
            ))}
          </span>
        )}
      </div>
    </figure>
  )
}
