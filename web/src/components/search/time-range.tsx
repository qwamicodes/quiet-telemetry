import { useQuery } from '@tanstack/react-query'
import { CheckIcon, ChevronDownIcon, ClockIcon } from 'lucide-react'
import { useState } from 'react'
import { Skeleton } from 'skullet/react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { Bucket, HistoryTimeline } from '@/gen'
import { fetchJson } from '@/lib/api'
import { fmtClock, fmtCount, fmtWindow } from '@/lib/format'
import { fmtDay, useHistoryTimeline } from '@/lib/history-search'
import { searchResponse } from '@/lib/schemas'
import { toQuery } from '@/lib/search-api'
import { RANGE_MS, RANGES, type Range } from '@/lib/search-params'
import { cn } from '@/lib/utils'

const BARS = 48

/** The whole window as a mini histogram; drag across it to pick a range (design 05.2). */
export function WindowBrush({
  buckets,
  since,
  until,
  from,
  to,
  onPick,
}: {
  buckets: Bucket[]
  since: number
  until: number
  /** The range shown now (highlighted). */
  from: number
  to: number
  onPick: (from: number, to: number | undefined) => void
}) {
  const [drag, setDrag] = useState<[number, number] | null>(null)
  const width = (until - since) / Math.max(1, buckets.length)
  const inRange = (i: number) => {
    if (drag) return i >= Math.min(...drag) && i <= Math.max(...drag)
    const start = since + i * width
    return start + width > from && start < to
  }
  const finish = () => {
    if (!drag) return
    const [a, b] = [Math.min(...drag), Math.max(...drag)]
    setDrag(null)
    onPick(since + a * width, b === buckets.length - 1 ? undefined : since + (b + 1) * width)
  }
  const day = until - since <= 86_400_000
  return (
    <figure aria-label="Lines in the window" className="flex flex-col gap-1">
      <div
        className={cn(RULER, 'cursor-crosshair touch-none select-none')}
        onPointerUp={finish}
        onPointerLeave={finish}
      >
        {buckets.map((b, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-position buckets
            key={i}
            data-testid="brush-bar"
            data-on={inRange(i) || undefined}
            title={`${fmtClock(since + i * width)} · ${fmtCount(b.count)} lines`}
            onPointerDown={(e) => {
              e.preventDefault()
              setDrag([i, i])
            }}
            onPointerEnter={() => drag && setDrag([drag[0], i])}
            className={rulerTick(i, inRange(i), inRange(i) && !inRange(i - 1)).cell}
          >
            <span className={rulerTick(i, inRange(i), false).tick} />
          </span>
        ))}
      </div>
      <figcaption className="flex justify-between font-mono text-[11px] text-muted-foreground">
        <span>
          {day ? 'yesterday ' : ''}
          {fmtClock(since)}
        </span>
        <span>now</span>
      </figcaption>
    </figure>
  )
}

/**
 * soft · window ruler (05.2): evenly spaced ticks on a grey 28px track at radius 10, every
 * twelfth one taller; the picked stretch ticks in brand on the brand tint, its start marked
 * by a 2px brand edge.
 */
function rulerTick(i: number, on: boolean, startsRun: boolean) {
  const major = i % 12 === 0
  return {
    cell: cn(
      'flex h-full flex-1 items-center justify-center',
      on && 'bg-brand-tint',
      startsRun && 'shadow-[inset_2px_0_0_var(--brand)]',
    ),
    tick: cn(
      'w-0.5 rounded-full',
      major && !on ? 'h-3' : 'h-1.5',
      on ? 'bg-brand' : major ? 'bg-[#C4C4CA] dark:bg-faint' : 'bg-[#D6D6DA] dark:bg-track',
    ),
  }
}
const RULER = 'flex h-7 overflow-clip rounded-[10px] bg-canvas'

/** Sample bar heights (%) for the brush's skeleton: a quiet night, a busy afternoon. */
const SAMPLE_BARS = Array.from({ length: BARS }, (_, i) => 20 + Math.round(60 * Math.sin((i / BARS) * Math.PI) ** 2))

/**
 * While the window's histogram loads (P4.3): the brush's own layout from sample
 * bars, measured into skeleton bars (divs: skullet reads an empty span as a line of
 * text). No handlers or test ids: nothing to pick yet.
 */
function BrushSkeleton() {
  return (
    <Skeleton loading>
      <figure className="flex flex-col gap-1">
        <div className="flex h-9 items-end gap-px">
          {SAMPLE_BARS.map((h, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-position buckets
            <div key={i} className="flex h-full flex-1 items-end">
              <div className="w-full" style={{ height: `${h}%` }} />
            </div>
          ))}
        </div>
        <figcaption className="flex justify-between font-mono text-[11px]">
          <span>yesterday 12:00</span>
          <span>now</span>
        </figcaption>
      </figure>
    </Skeleton>
  )
}

/** Cells on the history ruler: the whole reach in even slices, like the 24h window's ticks. */
const HISTORY_CELLS = 48

/**
 * v1.1-22 (soft · 14.22): the same ruler as the window (05.2), spanning the picker's reach
 * (30 days). Before the oldest retained hour the ticks stay faint grey; stored history ticks
 * light brand and the recent local window full brand, all on the brand tint from the first
 * stored hour. A tick searches its slice.
 */
export function AvailableHistory({
  timeline,
  reachMs,
  onPick,
}: {
  timeline: HistoryTimeline
  reachMs: number
  onPick: (from: number, to: number | undefined) => void
}) {
  const until = timeline.now
  const since = Math.min(timeline.from, until - reachMs)
  const step = (until - since) / HISTORY_CELLS
  const localFrom = timeline.local_from ?? until
  const cells = Array.from({ length: HISTORY_CELLS }, (_, i) => {
    const start = since + i * step
    const end = start + step
    const lines = timeline.bars.filter((b) => b.start < end && b.end > start).reduce((n, b) => n + b.lines, 0)
    const held = end > timeline.from
    const local = end > localFrom
    return { start, end, lines, held, local }
  })
  const firstHeld = cells.findIndex((c) => c.held)
  return (
    <figure aria-label="Available history" className="flex flex-col gap-1.5">
      <div className={RULER}>
        {cells.map((c, i) =>
          c.held ? (
            <button
              key={c.start}
              type="button"
              data-testid="history-bar"
              data-local={c.local || undefined}
              title={`${fmtDay(c.start)} ${fmtClock(c.start)} · ${fmtCount(c.lines)} events${c.local ? ' · recent' : ' · stored'}`}
              aria-label={`Search from ${fmtDay(c.start)} ${fmtClock(c.start)}`}
              onClick={() => onPick(c.start, c.end >= until ? undefined : c.end)}
              className={cn(
                rulerTick(i, true, i === firstHeld).cell,
                'outline-none hover:bg-brand/15 focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:ring-inset',
              )}
            >
              <span className={cn(rulerTick(i, true, false).tick, !c.local && 'opacity-45')} />
            </button>
          ) : (
            <span key={c.start} aria-hidden className={rulerTick(i, false, false).cell}>
              <span className={rulerTick(i, false, false).tick} />
            </span>
          ),
        )}
      </div>
      <figcaption className="flex justify-between font-mono text-[11px] text-muted-foreground leading-[14px]">
        <span>
          {fmtDay(since)}
          {timeline.from > since + step ? ` · no history before ${fmtDay(timeline.from)}` : ''}
        </span>
        <span>now</span>
      </figcaption>
    </figure>
  )
}

const LABEL: Record<Range, string> = {
  '15m': 'Last 15 minutes',
  '1h': 'Last 1 hour',
  '6h': 'Last 6 hours',
  '24h': 'Last 24 hours',
  '3d': 'Last 3 days',
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
}

const pad = (n: number) => String(n).padStart(2, '0')
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const dayStart = (ms: number) => new Date(new Date(ms).setHours(0, 0, 0, 0)).getTime()

/** A custom-range field (05.2): `today 08:07`, `yesterday 22:10`, `Oct 22 14:07`. */
export function fmtRangeField(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const days = Math.round((dayStart(now) - dayStart(ms)) / 86_400_000)
  if (days === 0) return `today ${hhmm(d)}`
  if (days === 1) return `yesterday ${hhmm(d)}`
  return `${d.toLocaleString('en-US', { month: 'short' })} ${d.getDate()} ${hhmm(d)}`
}

/**
 * Reads what was typed: `now`, `today 08:07`, `yesterday 22:10`, `08:07`
 * (today), `2026-11-22 14:07`, `Oct 22 14:07`. `undefined` for now; `null`
 * when it can't be read.
 */
export function parseRangeField(text: string, now = Date.now()): number | undefined | null {
  const t = text.trim().toLowerCase()
  if (t === '' || t === 'now') return undefined
  const rel = /^(?:(today|yesterday)\s+)?(\d{1,2}):(\d{2})$/.exec(t)
  if (rel) {
    const d = new Date(now)
    if (rel[1] === 'yesterday') d.setDate(d.getDate() - 1)
    d.setHours(Number(rel[2]), Number(rel[3]), 0, 0)
    return Number(rel[2]) < 24 && Number(rel[3]) < 60 ? d.getTime() : null
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})[ t](\d{1,2}):(\d{2})$/.exec(t)
  if (iso) return new Date(+iso[1], +iso[2] - 1, +iso[3], +iso[4], +iso[5]).getTime()
  const md = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{1,2}):(\d{2})$/.exec(t)
  if (md) {
    const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(md[1])
    if (month < 0) return null
    const d = new Date(now)
    const at = new Date(d.getFullYear(), month, +md[2], +md[3], +md[4]).getTime()
    // "Dec 31" typed in January means last year.
    return at > now ? new Date(d.getFullYear() - 1, month, +md[2], +md[3], +md[4]).getTime() : at
  }
  return null
}

export function TimeRange({
  range,
  from,
  to,
  retentionMs,
  onRange,
  onCustom,
  q,
  source,
}: {
  range: Range
  from?: number
  to?: number
  retentionMs: number
  onRange: (r: Range) => void
  onCustom: (from: number, to: number | undefined) => void
  /** The current search, so the window histogram counts what it matches. */
  q?: string
  source?: string
}) {
  const [open, setOpen] = useState(false)
  // Whole window, counted when the picker opens (rounded to the minute for the cache).
  const windowUntil = Math.ceil(Date.now() / 60_000) * 60_000
  const windowSince = windowUntil - retentionMs
  const hist = useQuery({
    queryKey: ['window-histogram', q, source, windowUntil, retentionMs],
    enabled: open,
    staleTime: 60_000,
    queryFn: ({ signal }) =>
      fetchJson(
        `/api/search?${toQuery({ q: q || undefined, source, since: windowSince, until: windowUntil, limit: 1, buckets: BARS })}`,
        searchResponse,
        { signal },
      ),
  })
  // Retained history (v1.1-22) reaches further than the local window.
  const timeline = useHistoryTimeline().data ?? null
  const reach = Math.max(retentionMs, timeline ? Date.now() - timeline.from : 0)
  const ranges = RANGES.filter((r) => RANGE_MS[r] <= reach || (r === '30d' && timeline != null))
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const [start, setStart] = useState(() => fmtRangeField(from ?? Date.now() - RANGE_MS[range]))
  const [end, setEnd] = useState(() => (to ? fmtRangeField(to) : 'now'))
  const a = parseRangeField(start)
  const b = parseRangeField(end)
  const bad = a == null || b === null || (b !== undefined && b <= a)
  const tzShort =
    new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
      .formatToParts(new Date())
      .find((p) => p.type === 'timeZoneName')?.value ?? ''
  // Enter in either field applies; there is no Apply button (05.2).
  const apply = () => {
    if (bad || a == null) return
    onCustom(a, b ?? undefined)
    setOpen(false)
  }
  const label = from ? 'Custom' : `Last ${range}`

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button variant="outline" className="h-9 rounded-[11px] px-2.5 font-medium text-small" />}
      >
        <ClockIcon />
        {label}
        <ChevronDownIcon className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 gap-0 rounded-2xl p-0">
        <div className="flex flex-col p-1" role="listbox" aria-label="Time range">
          {ranges.map((r) => {
            const on = !from && r === range
            return (
              <button
                key={r}
                type="button"
                role="option"
                aria-selected={on}
                onClick={() => {
                  onRange(r)
                  setOpen(false)
                }}
                className="flex h-[30px] items-center gap-2 rounded-[9px] px-2 text-left font-medium text-small outline-none hover:bg-hover focus-visible:bg-hover aria-selected:bg-hover"
              >
                <CheckIcon className={on ? 'size-3.5' : 'size-3.5 opacity-0'} />
                <span className="flex-1">{LABEL[r]}</span>
                <span className="font-mono font-normal text-[11px] text-muted-foreground">
                  {r}
                  {timeline
                    ? RANGE_MS[r] === retentionMs
                      ? ' · recent'
                      : r === ranges[ranges.length - 1]
                        ? ' · whole history'
                        : ''
                    : RANGE_MS[r] === retentionMs
                      ? ' · whole window'
                      : ''}
                </span>
              </button>
            )
          })}
        </div>
        <div className="border-t p-3">
          <p className="mb-2 font-medium text-[11px] text-muted-foreground leading-[14px]">
            {`${timeline ? ranges[ranges.length - 1] : fmtWindow(retentionMs)} window`}
          </p>
          {timeline ? (
            <AvailableHistory
              timeline={timeline}
              reachMs={RANGE_MS[ranges[ranges.length - 1]]}
              onPick={(a, b) => {
                onCustom(Math.round(a), b && Math.round(b))
                setOpen(false)
              }}
            />
          ) : hist.data?.histogram ? (
            <WindowBrush
              buckets={hist.data.histogram}
              since={hist.data.since}
              until={hist.data.until}
              from={from ?? Date.now() - RANGE_MS[range]}
              to={to ?? Date.now()}
              onPick={(a, b) => {
                onCustom(Math.round(a), b && Math.round(b))
                setOpen(false)
              }}
            />
          ) : (
            <BrushSkeleton />
          )}
        </div>
        <div className="border-t p-3">
          <p className="mb-2 font-medium text-[11px] text-muted-foreground leading-[14px]">Custom range</p>
          <div className="flex items-center gap-2">
            <input
              type="text"
              aria-label="From"
              aria-invalid={a == null || undefined}
              value={start}
              onChange={(e) => setStart(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && apply()}
              className="h-8 min-w-0 flex-1 rounded-[11px] bg-canvas px-2.5 font-mono text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/35 aria-invalid:ring-2 aria-invalid:ring-destructive/35"
            />
            <span className="text-muted-foreground">→</span>
            <input
              type="text"
              aria-label="To"
              aria-invalid={b === null || (b !== undefined && a != null && b <= a) || undefined}
              value={end}
              placeholder="now"
              onChange={(e) => setEnd(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && apply()}
              className="h-8 min-w-0 flex-1 rounded-[11px] bg-canvas px-2.5 font-mono text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/35 aria-invalid:ring-2 aria-invalid:ring-destructive/35"
            />
          </div>
          <p className="mt-2 text-[11px] text-muted-foreground leading-4">
            Times in {tz}
            {tzShort ? ` (${tzShort})` : ''}.{' '}
            {timeline
              ? `Ranges older than the recent ${fmtWindow(retentionMs)} are searched in connected storage.`
              : `Events older than this source's ${fmtWindow(retentionMs)} retention have expired.`}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  )
}
