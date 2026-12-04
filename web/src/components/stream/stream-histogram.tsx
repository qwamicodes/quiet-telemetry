import { useEffect, useRef, useState } from 'react'
import type { Bucket } from '@/gen'
import { fmtClock } from '@/lib/format'
import type { Span } from '@/lib/histogram-jump'
import { isOn, type LevelChip } from '@/lib/levels'
import { cn } from '@/lib/utils'

/** Pointer travel before a press becomes a drag, so a plain click still jumps. */
const DRAG_SLOP = 4
/** Sideways scroll: pixels of scroll per minute the lens moves. */
const PAN_STEP_PX = 24
/** Sideways scroll: the table lands this long after the scrolling stops. */
const PAN_SETTLE_MS = 280
/** Zoom: the narrowest window, in minutes. */
const MIN_SPAN = 10
/** Labels thin out as the window widens: the time every N minutes, a medium tick halfway. */
const labelEvery = (span: number) => (span > 40 ? 20 : span > 20 ? 10 : 5)

/**
 * soft · time ruler (03.1; DS "Time ruler · states and interactions", states 1–8).
 * The last hour as 60 one-minute ticks on the canvas. A minute with warn or error
 * lines is a coloured tick; a white lens sits on the right on "now", or on the
 * minute the table was taken to. Only the levels that are on count, so it shows
 * what the table shows.
 *
 * With `onJump` it is a scrubber: press the band and drag, and the lens lifts and
 * follows the pointer; let go and it settles on the minute under it and the table
 * jumps there (a quiet minute takes the table to the nearest lines). Each minute
 * with lines is also a button (click, Enter / Space); ← / → step between them,
 * Home goes to the first, End / Escape back to live.
 *
 * Sideways scroll (two-finger swipe, or shift + wheel) slides the lens through
 * time minute by minute; the table follows and lands when the scroll stops, and
 * scrolling forward past the last minute goes back to live. Pinch (or ⌘ + wheel)
 * zooms the window between the hour and ten minutes around the lens.
 */
export function StreamHistogram({
  buckets,
  width,
  levels,
  loading,
  dim,
  selected,
  onJump,
  onLive,
  onScrub,
  viewing,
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
  /** End / Escape on the ruler: back to live. */
  onLive?: () => void
  /** While dragging: the minute under the lens, so the table can scroll with it; `null` on release. */
  onScrub?: (span: Span | null) => void
  /** Paused and scrolled: the time of the table's top row; the lens sits on its minute. */
  viewing?: number | null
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
  const track = useRef<HTMLDivElement>(null)
  const buttons = useRef(new Map<number, HTMLButtonElement>())
  const press = useRef<{ x: number; moved: boolean } | null>(null)
  const swallowClick = useRef(false)
  /** While dragging: where the pointer is along the band, 0–1. */
  const [drag, setDrag] = useState<number | null>(null)
  /** Dropped on a quiet minute: the lens stays there while the table shows `for`. */
  const [rest, setRest] = useState<{ i: number; for: number } | null>(null)
  /**
   * Where the keyboard last sent the lens (a minute's start, or `live`): that move is
   * instant, no motion (it fires too often to animate). Any other destination, e.g.
   * Resume / G back to now after a click, travels.
   */
  const [keyTo, setKeyTo] = useState<number | 'live' | null>(null)
  /**
   * How the lens gets to its minute: `settle` after a drop (a short hop, strong
   * ease-out); `travel` otherwise, e.g. back to now on Resume / G (a trip across
   * the band, ease-in-out).
   */
  const [motion, setMotion] = useState<'settle' | 'travel'>('travel')
  /** The window on screen, in minutes: `span` wide from `start` (zoomed out: the whole hour). */
  const [view, setView] = useState({ start: 0, span: 60 })
  const span = Math.min(Math.max(view.span, Math.min(MIN_SPAN, n)), Math.max(1, n))
  const start = Math.min(Math.max(0, view.start), Math.max(0, n - span))
  /** While scrolling sideways: the minute the lens has been moved to. */
  const [pan, setPanState] = useState<number | null>(null)
  // Wheel events come faster than renders: the running values live in refs too.
  const panRef = useRef<number | null>(null)
  const setPan = (i: number | null) => {
    panRef.current = i
    setPanState(i)
  }
  const viewRef = useRef(view)
  viewRef.current = view
  const setViewNow = (v: { start: number; span: number }) => {
    viewRef.current = v
    setView(v)
  }
  const panAcc = useRef(0)
  /** Just went back to live by scrolling: swallow the trackpad's leftover momentum. */
  const liveUntil = useRef(0)
  const panTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const snap = (f: number) => Math.min(n - 1, Math.max(0, Math.floor(f * n)))
  const selIdx = selected != null ? parts.findIndex((p) => p.start === selected) : -1
  // The minute the table is showing (paused and scrolled), if it is on the ruler.
  const viewIdx = viewing != null && n ? Math.floor((viewing - parts[0].start) / width) : -1
  const inView = viewIdx >= 0 && viewIdx < n ? viewIdx : null
  // A quiet drop keeps the lens on the quiet minute until the table is scrolled elsewhere.
  const resting = rest && selected === rest.for && (inView == null || parts[inView]?.start === rest.for) ? rest.i : null
  const lens = drag != null ? snap(drag) : (pan ?? resting ?? inView ?? (selIdx >= 0 ? selIdx : n - 1))
  const atNow = drag == null && pan == null && resting == null && inView == null && selIdx < 0
  const lastScrub = useRef(-1)
  const lensAt = drag ?? (lens + 0.5) / Math.max(1, n)
  const lensPart = parts[lens]
  const target: number | 'live' = selected ?? 'live'
  // The lens went somewhere the keyboard didn't send it: animate from now on.
  if (keyTo != null && keyTo !== target) setKeyTo(null)
  const instant = keyTo != null

  const spanOf = (i: number): Span => ({ from: parts[i].start, to: parts[i].start + width })
  /** Where `clientX` falls along the whole hour (0–1), through the zoomed window. */
  const fracOf = (clientX: number) => {
    const r = track.current?.getBoundingClientRect()
    const f = r && r.width > 0 ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0
    return n ? (start + f * span) / n : 0
  }
  /** Settle on minute `i`; a quiet one sends the table to the nearest minute with lines (state 5). */
  const land = (i: number) => {
    if (!onJump || !parts[i]) return
    if (parts[i].total > 0) {
      setRest(null)
      onJump(spanOf(i))
      return
    }
    for (let d = 1; d < n; d++) {
      const j = [i + d, i - d].find((k) => k >= 0 && k < n && parts[k].total > 0)
      if (j != null) {
        setRest({ i, for: parts[j].start })
        onJump(spanOf(j))
        return
      }
    }
  }
  // Wheel: a native listener, so the page doesn't scroll sideways or zoom underneath.
  const onWheel = useRef<(e: WheelEvent) => void>(() => {})
  onWheel.current = (e: WheelEvent) => {
    if (!onJump || !n) return
    if (e.ctrlKey || e.metaKey) {
      // Pinch (trackpads send it as ctrl + wheel) or ⌘ + wheel: zoom around the lens.
      e.preventDefault()
      const cur = viewRef.current
      const curSpan = Math.min(Math.max(cur.span, Math.min(MIN_SPAN, n)), n)
      const curStart = Math.min(Math.max(0, cur.start), n - curSpan)
      const next = Math.min(n, Math.max(Math.min(MIN_SPAN, n), curSpan * Math.exp(e.deltaY * 0.01)))
      const anchor = (panRef.current ?? lens) + 0.5
      const onScreen = (anchor - curStart) / curSpan
      setViewNow({ span: next, start: Math.min(Math.max(0, anchor - onScreen * next), n - next) })
      return
    }
    const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0
    if (!dx) return
    e.preventDefault()
    if (dx > 0 && performance.now() < liveUntil.current) return
    panAcc.current += dx
    const steps = Math.trunc(panAcc.current / PAN_STEP_PX)
    if (!steps) return
    panAcc.current -= steps * PAN_STEP_PX
    const from = panRef.current ?? lens
    const to = from + steps
    if (panTimer.current) clearTimeout(panTimer.current)
    if (to > n - 1) {
      // Forward past the last minute: back to live.
      panAcc.current = 0
      liveUntil.current = performance.now() + 400
      setPan(null)
      onScrub?.(null)
      if (!atNow) {
        setRest(null)
        onLive?.()
      }
      return
    }
    const i = Math.max(0, to)
    setPan(i)
    onScrub?.(spanOf(i))
    // Keep the lens a minute inside the window while zoomed.
    const v = viewRef.current
    const vSpan = Math.min(Math.max(v.span, Math.min(MIN_SPAN, n)), n)
    const vStart = Math.min(Math.max(0, v.start), n - vSpan)
    if (i < vStart + 1 || i + 1 > vStart + vSpan)
      setViewNow({ span: vSpan, start: Math.min(Math.max(0, i < vStart + 1 ? i - 1 : i + 2 - vSpan), n - vSpan) })
    panTimer.current = setTimeout(() => {
      panTimer.current = null
      panAcc.current = 0
      setPan(null)
      onScrub?.(null)
      setMotion('settle')
      land(i)
    }, PAN_SETTLE_MS)
  }
  useEffect(() => {
    const el = track.current
    if (!el) return
    const h = (e: WheelEvent) => onWheel.current(e)
    el.addEventListener('wheel', h, { passive: false })
    return () => {
      el.removeEventListener('wheel', h)
      if (panTimer.current) clearTimeout(panTimer.current)
    }
  }, [])

  const every = labelEvery(span)
  const step = (dir: 1 | -1) => {
    const from = atNow ? n : lens
    for (let k = from + dir; k >= 0 && k < n; k += dir) {
      if (parts[k].total > 0) return k
    }
    return null
  }

  return (
    <figure
      aria-label="Lines over the last hour"
      // overflow-x: clip keeps the full-width lens layer (moved with translateX) from widening the page;
      // the lens card still fits inside the side padding, and nothing is clipped top or bottom.
      className={cn(
        'm-0 flex shrink-0 overflow-x-clip pt-3.5 pr-11 pb-[18px] pl-6',
        dim && 'pointer-events-none opacity-60',
      )}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer scrubbing; each minute is its own button */}
      <div
        ref={track}
        className={cn(
          'relative h-[72px] w-full touch-none select-none rounded-xl has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/35',
          onJump && (drag != null ? 'cursor-grabbing' : 'cursor-grab'),
        )}
        onPointerDown={(e) => {
          if (!onJump || e.button !== 0) return
          press.current = { x: e.clientX, moved: false }
          setKeyTo(null)
        }}
        onPointerMove={(e) => {
          const p = press.current
          if (!p) return
          if (!p.moved) {
            if (Math.abs(e.clientX - p.x) < DRAG_SLOP) return
            p.moved = true
            e.currentTarget.setPointerCapture(e.pointerId)
          }
          const f = fracOf(e.clientX)
          setDrag(f)
          // The table scrolls with the lens, once per minute crossed.
          const i = snap(f)
          if (i !== lastScrub.current) {
            lastScrub.current = i
            onScrub?.(spanOf(i))
          }
        }}
        onPointerUp={(e) => {
          const p = press.current
          press.current = null
          if (!p?.moved) return
          // The press was a drag: the button under the pointer must not also jump.
          swallowClick.current = true
          setMotion('settle')
          setDrag(null)
          lastScrub.current = -1
          onScrub?.(null)
          land(snap(fracOf(e.clientX)))
        }}
        onPointerCancel={() => {
          press.current = null
          setDrag(null)
          lastScrub.current = -1
          onScrub?.(null)
        }}
        onKeyDown={(e) => {
          if (!onJump) return
          let k: number | null = null
          if (e.key === 'ArrowLeft') k = step(-1)
          else if (e.key === 'ArrowRight') k = step(1)
          else if (e.key === 'Home') k = parts.findIndex((p) => p.total > 0)
          else if (e.key === 'End' || e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            setKeyTo('live')
            setRest(null)
            onLive?.()
            return
          } else return
          e.preventDefault()
          e.stopPropagation()
          if (k == null || k < 0) return
          setKeyTo(parts[k].total > 0 ? parts[k].start : null)
          land(k)
          buttons.current.get(k)?.focus()
        }}
      >
        {/*
          The strip: the whole hour, as wide as the zoom makes it and slid to the window,
          both with transforms on this one element, so ticks and lens zoom and pan together.
        */}
        <div
          className="absolute inset-y-0 left-0 flex transition-[width,translate] duration-200 ease-out motion-reduce:transition-none"
          style={{ width: `${(n / span) * 100}%`, translate: `${-(start / Math.max(1, n)) * 100}% 0` }}
        >
          {parts.map((p, i) => {
            // Counted from the left edge, so the first label sits under the fade (03.1).
            const tall = i % every === 0 && i !== n - 1
            const mid = !tall && every >= 10 && i % (every / 2) === 0
            const tone = p.error ? 'err' : p.warn ? 'warn' : null
            const label = `${fmtClock(p.start)} · ${p.total.toLocaleString()} lines${p.error ? ` · ${p.error} errors` : ''}${p.warn ? ` · ${p.warn} warnings` : ''}`
            const tick = (
              <span
                aria-hidden
                className={cn(
                  'absolute left-1/2 z-[1] w-[3px] -translate-x-1/2 rounded-full',
                  loading
                    ? 'top-8 h-2 animate-pulse bg-track'
                    : tone || tall || mid
                      ? tall && !tone
                        ? 'top-[26px] h-5'
                        : 'top-[29.5px] h-[13px]'
                      : 'top-8 h-2',
                  !loading &&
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
            if (!onJump || !p.total)
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed-position minutes
                <span key={i} title={label} className="relative h-full flex-1">
                  {caption}
                  {tick}
                </span>
              )
            const isSelected = selected != null && selected === p.start
            return (
              <button
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed-position minutes
                key={i}
                ref={(el) => {
                  if (el) buttons.current.set(i, el)
                  else buttons.current.delete(i)
                }}
                type="button"
                title={`${label} · click to jump`}
                aria-label={`${label}. Jump to ${fmtClock(p.start)}`}
                aria-pressed={isSelected}
                data-selected={isSelected || undefined}
                tabIndex={isSelected || (selIdx < 0 && i === n - 1) ? 0 : -1}
                onClick={() => {
                  if (swallowClick.current) {
                    swallowClick.current = false
                    return
                  }
                  setRest(null)
                  onJump({ from: p.start, to: p.start + width })
                }}
                // The page's own Enter / Space shortcuts must not swallow the button's.
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
                }}
                className="group/tick relative h-full flex-1 cursor-pointer outline-none"
              >
                {caption}
                {/* Hover: a pale ghost lens with the clock time under the pointer (state 2). */}
                {drag == null && i !== lens && (
                  <span
                    aria-hidden
                    className="absolute -top-1.5 left-1/2 z-[2] hidden h-[84px] w-[68px] -translate-x-1/2 justify-center rounded-xl bg-surface/70 pt-1.5 font-semibold text-muted-foreground text-small [@media(hover:hover)_and_(pointer:fine)]:group-hover/tick:flex"
                  >
                    {fmtClock(p.start)}
                  </span>
                )}
                {tick}
              </button>
            )
          })}
          {/*
          The lens. A full-width layer moved with translateX(%), so the percentage is
          of the band: no measuring, and only transform animates. It follows the
          pointer 1:1 while dragging, then settles on the minute with a strong
          ease-out; keyboard moves are instant.
        */}
          <span
            aria-hidden
            data-testid="ruler-lens"
            className={cn(
              'pointer-events-none absolute inset-0 z-[3] transition-transform motion-reduce:transition-none',
              // Following the table or settling after a drop: short and quick; a trip back to now: ease-in-out.
              pan != null
                ? 'duration-[180ms] ease-out'
                : motion === 'settle' || (resting == null && inView != null)
                  ? 'duration-[220ms] ease-out'
                  : 'duration-300 ease-in-out',
              (drag != null || instant) && 'transition-none',
            )}
            style={{ transform: `translateX(${lensAt * 100}%)` }}
            onTransitionEnd={(e) => {
              if (e.target === e.currentTarget) setMotion('travel')
            }}
          >
            <span
              className={cn(
                'absolute -top-1.5 left-0 flex h-[84px] w-[68px] -translate-x-1/2 flex-col items-center justify-between rounded-xl bg-surface pt-1.5 pb-1 shadow-float',
                // Held (state 3): the lens lifts.
                'transition-[scale,box-shadow] duration-150 ease-out motion-reduce:transition-none',
                drag != null && 'scale-105 shadow-[0_12px_32px_rgb(17_18_20/16%)] motion-reduce:scale-100',
              )}
            >
              <span className="font-semibold text-brand text-small tabular-nums">
                {atNow ? 'now' : lensPart ? fmtClock(lensPart.start) : ''}
              </span>
              <span className="absolute top-7 h-7 w-[3px] rounded-full bg-brand" />
              <span
                className={cn(
                  'font-semibold text-foreground text-small tabular-nums',
                  (loading || drag != null) && 'invisible',
                )}
              >
                {lensPart?.total ? `${lensPart.total.toLocaleString()} lines` : 'quiet'}
              </span>
            </span>
          </span>
        </div>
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
