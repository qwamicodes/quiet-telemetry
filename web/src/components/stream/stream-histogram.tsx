import type { Bucket } from '@/gen'
import { fmtClock } from '@/lib/format'
import type { Span } from '@/lib/histogram-jump'
import { isOn, type LevelChip } from '@/lib/levels'
import { cn } from '@/lib/utils'

/** Every 20th minute gets a tall tick and the time; every 10th a medium one (soft · time ruler). */
const LABEL_EVERY = 20
const MID_EVERY = 10

/**
 * soft · time ruler (03.1; DS "Time ruler · states and interactions", states 1–8).
 * The last hour as 60 one-minute ticks on the canvas. A minute with warn or error
 * lines is a coloured tick; a white lens sits on the right on "now", or on the
 * minute the table was taken to. Only the levels that are on count, so it shows
 * what the table shows.
 *
 * With `onJump`, each minute with lines is a button (click, or Enter / Space when
 * focused) that takes the table to that minute; hovering shows a pale ghost lens.
 */
export function StreamHistogram({
  buckets,
  width,
  levels,
  loading,
  dim,
  selected,
  onJump,
}: {
  buckets: Bucket[]
  /** Start of the first minute (unix ms); the buckets carry their own starts. */
  since?: number
  width: number
  levels: LevelChip[]
  loading?: boolean
  dim?: boolean
  /** Start (unix ms) of the minute the table was taken to. */
  selected?: number | null
  onJump?: (span: Span) => void
}) {
  const parts = buckets.map((b) => {
    const info = (isOn(levels, 'info') ? b.info : 0) + (isOn(levels, 'debug') ? b.debug : 0)
    const warn = isOn(levels, 'warn') ? b.warn : 0
    const error = isOn(levels, 'error') ? b.error : 0
    // Lines without a level only show when nothing is filtered.
    const other = levels.length === 0 ? Math.max(0, b.count - b.info - b.debug - b.warn - b.error) : 0
    return { start: b.start, info: info + other, warn, error, total: info + other + warn + error }
  })
  const n = parts.length
  // The lens: on the minute jumped to, else on now (the last minute).
  const lensAt = selected != null ? parts.findIndex((p) => p.start === selected) : -1
  const lens = lensAt >= 0 ? lensAt : n - 1
  const atNow = lensAt < 0
  return (
    <figure
      aria-label="Lines over the last hour"
      className={cn('m-0 flex shrink-0 pt-3.5 pr-11 pb-[18px] pl-6', dim && 'pointer-events-none opacity-60')}
    >
      <div className="relative flex h-[72px] w-full">
        {parts.map((p, i) => {
          // Counted from the left edge, so the first label sits under the fade (03.1).
          const tall = i % LABEL_EVERY === 0 && i !== n - 1
          const mid = !tall && i % MID_EVERY === 0
          const tone = p.error ? 'err' : p.warn ? 'warn' : null
          const isLens = i === lens
          const label = `${fmtClock(p.start)} · ${p.total.toLocaleString()} lines${p.error ? ` · ${p.error} errors` : ''}${p.warn ? ` · ${p.warn} warnings` : ''}`
          const tick = (
            <span
              aria-hidden
              className={cn(
                'absolute left-1/2 z-[1] w-[3px] -translate-x-1/2 rounded-full',
                loading
                  ? 'top-8 h-2 animate-pulse bg-track'
                  : isLens
                    ? 'top-[22px] z-[3] h-7 bg-brand'
                    : tone || tall || mid
                      ? tall && !tone
                        ? 'top-[26px] h-5'
                        : 'top-[29.5px] h-[13px]'
                      : 'top-8 h-2',
                !loading &&
                  !isLens &&
                  (tone === 'err'
                    ? 'bg-err/70'
                    : tone === 'warn'
                      ? 'bg-warn'
                      : tall
                        ? 'bg-faint'
                        : mid
                          ? 'bg-faint/75'
                          : p.total
                            ? 'bg-sunken dark:bg-track'
                            : 'bg-sunken/50 dark:bg-track/50'),
              )}
            />
          )
          const caption = tall && !loading && (
            <span
              aria-hidden
              className="absolute top-0 left-1/2 w-11 -translate-x-1/2 text-center font-medium text-faint text-small tabular-nums"
            >
              {fmtClock(p.start)}
            </span>
          )
          // The lens: a white card behind the brand tick; "now" + the minute's lines, or the time it landed on.
          const lensCard = isLens && !loading && (
            <span
              aria-hidden
              data-testid="ruler-lens"
              className="absolute -top-1.5 left-1/2 z-[2] flex h-[84px] w-[68px] -translate-x-1/2 flex-col items-center justify-between rounded-xl bg-surface pt-1.5 pb-1 shadow-float"
            >
              <span className="font-semibold text-brand text-small">{atNow ? 'now' : fmtClock(p.start)}</span>
              <span className="font-semibold text-foreground text-small tabular-nums">
                {p.total ? `${p.total.toLocaleString()} lines` : 'quiet'}
              </span>
            </span>
          )
          if (!onJump || !p.total)
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed-position minutes
              <span key={i} title={label} className="relative h-full flex-1">
                {caption}
                {lensCard}
                {tick}
              </span>
            )
          const isSelected = selected != null && selected === p.start
          return (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed-position minutes
              key={i}
              type="button"
              title={`${label} · click to jump`}
              aria-label={`${label}. Jump to ${fmtClock(p.start)}`}
              aria-pressed={isSelected}
              data-selected={isSelected || undefined}
              onClick={() => onJump({ from: p.start, to: p.start + width })}
              // The page's own Enter / Space shortcuts must not swallow the button's.
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
              }}
              className="group/tick relative h-full flex-1 cursor-pointer outline-none"
            >
              {caption}
              {lensCard}
              {/* Hover or focus: a pale ghost lens with the clock time under the pointer. */}
              {!isLens && (
                <span
                  aria-hidden
                  className="absolute -top-1.5 left-1/2 z-[2] hidden h-[84px] w-[68px] -translate-x-1/2 justify-center rounded-xl bg-surface/70 pt-1.5 font-semibold text-muted-foreground text-small group-hover/tick:flex group-focus-visible/tick:flex group-focus-visible/tick:ring-2 group-focus-visible/tick:ring-ring/35"
                >
                  {fmtClock(p.start)}
                </span>
              )}
              {tick}
            </button>
          )
        })}
        {/* The far left fades out: there is more past. */}
        <span
          aria-hidden
          className="pointer-events-none absolute top-5 left-0 z-[4] h-8 w-16 bg-gradient-to-r from-background to-transparent"
        />
      </div>
    </figure>
  )
}

/** Fold live lines that arrived after the snapshot into its buckets. */
export function withLive(
  buckets: Bucket[],
  since: number,
  width: number,
  after: number,
  lines: { ts: number; level: string | null }[],
): Bucket[] {
  const extra = lines.filter((l) => l.ts > after && l.ts >= since && l.ts < since + width * buckets.length)
  if (!extra.length) return buckets
  const out = buckets.map((b) => ({ ...b }))
  for (const l of extra) {
    const b = out[Math.floor((l.ts - since) / width)]
    if (!b) continue
    b.count++
    if (l.level === 'trace' || l.level === 'debug') b.debug++
    else if (l.level === 'info') b.info++
    else if (l.level === 'warn') b.warn++
    else if (l.level === 'error' || l.level === 'fatal') b.error++
  }
  return out
}
