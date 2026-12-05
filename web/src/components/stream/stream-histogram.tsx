import { useEffect, useRef, useState } from 'react'
import type { Bucket } from '@/gen'
import { clockOf, fmtClock, fmtCount, fmtTime, fmtWeekday } from '@/lib/format'
import type { Span } from '@/lib/histogram-jump'
import { isOn, type LevelChip } from '@/lib/levels'
import type { RulerHistory, RulerWant } from '@/lib/ruler-api'
import {
  bucketFor,
  bucketStarts,
  clampView,
  DAY,
  errorRuns,
  floorTo,
  HOUR,
  MIN,
  nearestWith,
  nextStart,
  reveal,
  stepWith,
  tickAt,
  type View,
  zoomAround,
} from '@/lib/ruler-scale'
import { cn } from '@/lib/utils'

/** Pointer travel before a press becomes a drag, so a plain click still jumps. */
const DRAG_SLOP = 4
/** Sideways scroll: pixels of scroll per bucket the lens moves. */
const PAN_STEP_PX = 24
/** Sideways scroll: the table lands this long after the scrolling stops. */
const PAN_SETTLE_MS = 280
/** Half the width of an error count under the dial ("28,112 errors"). */
const UNDER_HALF_PX = 32

type Part = { start: number; info: number; warn: number; error: number; total: number }

/**
 * soft · time ruler (03.1; DS "Time ruler · states and interactions", states 1–8,
 * and "Time ruler · 24 hours"). The last hour as 60 one-minute ticks on the
 * canvas. A minute with warn or error lines is a coloured tick; a white lens
 * sits on the right on "now", or on the minute the table was taken to. Only the
 * levels that are on count, so it shows what the table shows.
 *
 * With `onJump` it is a scrubber: press the band and drag, and the lens lifts and
 * follows the pointer; let go and it settles on the minute under it and the table
 * jumps there (a quiet minute takes the table to the nearest lines). Each minute
 * with lines is also a button (click, Enter / Space); ← / → step between them,
 * Home goes to the first, End / Escape back to live.
 *
 * Sideways scroll (two-finger swipe, or shift + wheel) slides the lens through
 * time a tick at a time; the table follows and lands when the scroll stops, and
 * scrolling forward past the last tick goes back to live. Pinch (or ⌘ + wheel)
 * zooms the window around the lens, from ten minutes to the hour, and with
 * `history` on to the whole searchable window (`reach` on): a quarter-hour tick
 * up to a day on screen, an hour tick beyond, the lens landing on one of them
 * (`ruler-scale.ts`). The window starts hard at `reach`; quarter hours before
 * the first line are dots the lens can't land on.
 */
export function StreamHistogram({
  buckets,
  since: sinceProp,
  width,
  levels,
  loading,
  dim,
  paused,
  lastLine,
  selected,
  onJump,
  onLive,
  onScrub,
  viewing,
  reach,
  history,
  onWant,
}: {
  buckets: Bucket[]
  /** Start of the first minute (unix ms); the buckets carry their own starts. */
  since?: number
  width: number
  levels: LevelChip[]
  loading?: boolean
  dim?: boolean
  /** Paused (03.2): the lens reads "paused" over the held line's time. */
  paused?: boolean
  /** The newest line's time: the lens shows it while offline (03.7). */
  lastLine?: number | null
  /** Start (unix ms) of the bucket the table was taken to. */
  selected?: number | null
  onJump?: (span: Span) => void
  /** End / Escape on the ruler: back to live. */
  onLive?: () => void
  /** While dragging: the bucket under the lens, so the table can scroll with it; `null` on release. */
  onScrub?: (span: Span | null) => void
  /** Paused and scrolled: the time of the table's top row; the lens sits on its bucket. */
  viewing?: number | null
  /** Start of the searchable window (unix ms): with `history`, the ruler zooms out to it. */
  reach?: number
  /** Buckets before the snapshot's hour, from search (`useRulerHistory`). */
  history?: RulerHistory
  /** What's on screen past the snapshot's hour, so the page can fetch it; `null` when nothing is. */
  onWant?: (want: RulerWant | null) => void
}) {
  const n = buckets.length
  const since = buckets[0]?.start ?? sinceProp ?? 0
  const edge = since + n * width
  const deep = history != null && reach != null
  const left = deep ? Math.min(since, floorTo(reach, HOUR, clockOf)) : since
  const right = Math.max(edge, left + 1)
  const total = right - left

  const track = useRef<HTMLDivElement>(null)
  const buttons = useRef(new Map<number, HTMLButtonElement>())
  const focusTo = useRef<number | null>(null)
  const press = useRef<{ x: number; moved: boolean } | null>(null)
  const swallowClick = useRef(false)
  /** While dragging: the time under the pointer. */
  const [drag, setDrag] = useState<number | null>(null)
  /** Dropped on a quiet bucket (`t`): the lens stays there while the table shows `for`. */
  const [rest, setRest] = useState<{ t: number; for: number } | null>(null)
  /**
   * Where the keyboard last sent the lens (a bucket's start, or `live`): that move is
   * instant, no motion (it fires too often to animate). Any other destination, e.g.
   * Resume / G back to now after a click, travels.
   */
  const [keyTo, setKeyTo] = useState<number | 'live' | null>(null)
  /**
   * How the lens gets to its bucket: `settle` after a drop (a short hop, strong
   * ease-out); `travel` otherwise, e.g. back to now on Resume / G (a trip across
   * the band, ease-in-out).
   */
  const [motion, setMotion] = useState<'settle' | 'travel'>('travel')
  /** The window on screen; `pinned` follows the live edge as it moves. */
  const [view, setView] = useState<View & { pinned: boolean }>({ start: 0, span: HOUR, pinned: true })
  const cur = clampView(view.pinned ? { start: right - view.span, span: view.span } : view, left, right)
  const { start: vs, span } = cur
  /** One bucket of the current scale: the snapshot's minute up to the hour. */
  const w = span <= HOUR ? width : bucketFor(span)
  /** While scrolling sideways: the bucket the lens has been moved to. */
  const [pan, setPanState] = useState<number | null>(null)
  // Wheel events come faster than renders: the running values live in refs too.
  const panRef = useRef<number | null>(null)
  const setPan = (t: number | null) => {
    panRef.current = t
    setPanState(t)
  }
  const viewRef = useRef(cur)
  viewRef.current = cur
  const setViewNow = (v: View) => {
    viewRef.current = v
    setView({ ...v, pinned: v.start + v.span >= right - 1 })
  }
  const panAcc = useRef(0)
  /** Just went back to live by scrolling: swallow the trackpad's leftover momentum. */
  const liveUntil = useRef(0)
  const panTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [trackPx, setTrackPx] = useState(1000)
  useEffect(() => {
    const el = track.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => e && setTrackPx(e.contentRect.width || 1000))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /** The bucket starting at `s` at the current scale: the snapshot from its hour, history before it. */
  const bucketAt = (s: number): Bucket | undefined => {
    if (s < since) return history?.get(w, s)
    if (w === width) return buckets[Math.round((s - since) / width)]
    const out: Bucket = { start: s, count: 0, debug: 0, info: 0, warn: 0, error: 0 }
    for (let i = Math.round((s - since) / width); i < n && buckets[i].start < s + w; i++) {
      out.count += buckets[i].count
      out.debug += buckets[i].debug
      out.info += buckets[i].info
      out.warn += buckets[i].warn
      out.error += buckets[i].error
    }
    return out
  }
  const partAt = (s: number): Part | null => {
    const b = bucketAt(s)
    if (!b) return null
    const info = (isOn(levels, 'info') ? b.info : 0) + (isOn(levels, 'debug') ? b.debug : 0)
    const warn = isOn(levels, 'warn') ? b.warn : 0
    const error = isOn(levels, 'error') ? b.error : 0
    // Lines without a level only show when nothing is filtered.
    const other = levels.length === 0 ? Math.max(0, b.count - b.info - b.debug - b.warn - b.error) : 0
    return { start: s, info: info + other, warn, error, total: info + other + warn + error }
  }
  const has = (s: number) => (partAt(s)?.total ?? 0) > 0

  // Where the record starts (state 4): the first hour with lines, to its first bucket when that's loaded.
  let firstAt = deep ? (history.first ?? null) : null
  if (firstAt != null && w < HOUR) {
    for (let s = firstAt; s < firstAt + HOUR; s += w) {
      const b = bucketAt(s)
      if (!b) break
      if (b.count > 0) {
        firstAt = s
        break
      }
    }
  }
  const lastStart = floorTo(Math.max(left, edge - 1), w, clockOf)
  const firstStart = Math.min(lastStart, floorTo(Math.max(left, firstAt ?? left), w, clockOf))
  const snap = (t: number) => Math.min(lastStart, Math.max(firstStart, floorTo(t, w, clockOf)))
  const spanOf = (s: number): Span => ({ from: s, to: s + w })
  const centerOf = (s: number) => (s + Math.min(s + w, right)) / 2

  // The lens: the pointer, the scroll, a quiet drop, the table's top row, the jump, else now.
  const restingT =
    rest && selected === rest.for && (viewing == null || floorTo(viewing, w, clockOf) === floorTo(rest.for, w, clockOf))
      ? rest.t
      : null
  const viewingT = viewing != null && viewing >= left && viewing < right ? viewing : null
  const anchor = drag ?? pan ?? restingT ?? viewingT ?? selected ?? null
  const atNow = anchor == null
  const lens = anchor == null ? lastStart : snap(anchor)
  const lensAt = ((drag ?? centerOf(lens)) - left) / total
  const lensPart = partAt(lens)
  const lastScrub = useRef<number | null>(null)
  const target: number | 'live' = selected ?? 'live'
  // The lens went somewhere the keyboard didn't send it: animate from now on.
  if (keyTo != null && keyTo !== target) setKeyTo(null)
  const instant = keyTo != null

  /** The time under `clientX`, through the zoomed window. */
  const timeOf = (clientX: number) => {
    const r = track.current?.getBoundingClientRect()
    const f = r && r.width > 0 ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0
    return Math.min(right - 1, vs + f * span)
  }
  /** Settle on bucket `s`; a quiet one sends the table to the nearest bucket with lines (state 5). */
  const land = (s: number) => {
    if (!onJump) return
    if (has(s)) {
      setRest(null)
      onJump(spanOf(s))
      return
    }
    const j = nearestWith(s, w, firstStart, edge, has)
    if (j != null) {
      setRest({ t: s, for: j })
      onJump(spanOf(j))
    }
  }

  // The lens moved off screen (a jump, the table, back to live): slide the window to it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the lens, not every render
  useEffect(() => {
    if (drag != null || pan != null) return
    const next = reveal(viewRef.current, lens, lens + w, left, right)
    if (next.start !== viewRef.current.start) setViewNow(next)
  }, [lens, w, drag, pan])
  // A key moved the lens to a bucket that is only now drawn: focus it.
  useEffect(() => {
    if (focusTo.current == null) return
    const el = buttons.current.get(focusTo.current)
    if (el) {
      el.focus()
      focusTo.current = null
    }
  })

  // Wheel: a native listener, so the page doesn't scroll sideways or zoom underneath.
  const onWheel = useRef<(e: WheelEvent) => void>(() => {})
  onWheel.current = (e: WheelEvent) => {
    if (!onJump || !n) return
    if (e.ctrlKey || e.metaKey) {
      // Pinch (trackpads send it as ctrl + wheel) or ⌘ + wheel: zoom around the lens.
      e.preventDefault()
      const at = panRef.current != null ? centerOf(panRef.current) : (drag ?? centerOf(lens))
      setViewNow(zoomAround(viewRef.current, Math.exp(e.deltaY * 0.01), at, left, right))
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
    const to = from + steps * w
    if (panTimer.current) clearTimeout(panTimer.current)
    if (to > lastStart) {
      // Forward past the last bucket: back to live.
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
    const s = Math.max(firstStart, to)
    setPan(s)
    onScrub?.(spanOf(s))
    // Keep the lens a bucket inside the window.
    const next = reveal(viewRef.current, s, s + w, left, right)
    if (next.start !== viewRef.current.start) setViewNow(next)
    panTimer.current = setTimeout(() => {
      panTimer.current = null
      panAcc.current = 0
      setPan(null)
      onScrub?.(null)
      setMotion('settle')
      land(s)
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

  // Drawn: the window and a window's width either side, so a pan or zoom has ticks to slide in.
  const drawFrom = Math.max(left, vs - span)
  const drawTo = Math.min(right, vs + 2 * span)
  const starts = n ? bucketStarts(drawFrom, drawTo, w, clockOf) : []
  // Past the snapshot's hour, the page fetches what's drawn: hours whole, minutes an hour and quarter hours a day at a time.
  const wants = deep && (span > HOUR || vs < since)
  const size = w <= MIN ? HOUR : DAY
  const wantFrom = wants && w < HOUR ? floorTo(drawFrom, size, clockOf) : 0
  const wantTo = wants && w < HOUR ? nextStart(floorTo(drawTo - 1, size, clockOf), size, clockOf) : 0
  useEffect(() => {
    onWant?.(wants ? { w, from: wantFrom, to: wantTo } : null)
  }, [onWant, wants, w, wantFrom, wantTo])

  const pxPerMs = trackPx / span
  const pos = (t: number) => `${((t - left) / total) * 100}%`
  const coarse = w > width
  const parts = starts.map((s) => ({
    s,
    p: partAt(s),
    dot: firstAt != null && s + w <= firstAt,
    tick: tickAt(s, {
      w,
      clock: clockOf,
      weekday: fmtWeekday,
      since,
      last: lastStart,
      span,
      pxPerHour: pxPerMs * HOUR,
    }),
  }))
  // The bucket still filling sits off its slot (its tick centres on what has passed): its hour isn't written.
  const tail = parts.find(({ s }) => s === lastStart && s + w > right)
  if (coarse && tail) tail.tick = { ...tail.tick, label: null }
  const showFirst = !loading && firstAt != null && firstAt > left + w && firstAt >= drawFrom && firstAt < drawTo
  // Under the dial: the lens, the day names and "History starts" come first; an error run
  // is named only where it clears them and the run before it.
  const under = [
    // The lens card covers what's under it.
    { x: (drag ?? centerOf(lens)) * pxPerMs, half: 34 },
    ...parts.flatMap(({ s, tick }) => (tick.day ? [{ x: centerOf(s) * pxPerMs, half: 22 }] : [])),
    ...(showFirst ? [{ x: centerOf(firstStart) * pxPerMs, half: 64 }] : []),
  ]
  const runLabels = (
    coarse
      ? errorRuns(
          parts.flatMap(({ p }) => (p ? [p] : [])),
          w,
        )
      : []
  ).filter((r) => {
    const x = centerOf(r.start) * pxPerMs
    if (under.some((u) => Math.abs(u.x - x) < u.half + UNDER_HALF_PX + 4)) return false
    under.push({ x, half: UNDER_HALF_PX })
    return true
  })
  const nameOf = (s: number) => (coarse ? `${fmtWeekday(s)} ${fmtClock(s)}` : fmtClock(s))
  const hardLeft = deep && vs <= left + 1
  const step = (dir: 1 | -1) => stepWith(atNow ? lastStart + w : lens, dir, w, firstStart, edge, has)

  return (
    <figure
      aria-label="Lines over time"
      // overflow-x: clip keeps the full-width lens layer (moved with translateX) from widening the page;
      // the lens card still fits inside the side padding, and nothing is clipped top or bottom.
      className={cn(
        'm-0 flex shrink-0 overflow-x-clip pt-3.5 pr-11 pb-[18px] pl-6',
        // 03.7: offline keeps the ticks as they were; the lens says so instead.
        dim && 'pointer-events-none',
      )}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: pointer scrubbing; each bucket is its own button */}
      <div
        ref={track}
        className={cn(
          'relative h-[72px] w-full touch-none select-none rounded-xl has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/35',
          // The strip runs on past the window's left edge: cut it there (room for the first label and
          // the focus ring), but leave the right open for the lens card at now.
          '[clip-path:inset(-16px_-44px_-24px_-10px)]',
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
          const t = timeOf(e.clientX)
          setDrag(t)
          // The table scrolls with the lens, once per bucket crossed.
          const s = snap(t)
          if (s !== lastScrub.current) {
            lastScrub.current = s
            onScrub?.(spanOf(s))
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
          lastScrub.current = null
          onScrub?.(null)
          land(snap(timeOf(e.clientX)))
        }}
        onPointerCancel={() => {
          press.current = null
          setDrag(null)
          lastScrub.current = null
          onScrub?.(null)
        }}
        onKeyDown={(e) => {
          if (!onJump) return
          let k: number | null = null
          if (e.key === 'ArrowLeft') k = step(-1)
          else if (e.key === 'ArrowRight') k = step(1)
          else if (e.key === 'Home')
            k = has(firstStart) ? firstStart : stepWith(firstStart, 1, w, firstStart, edge, has)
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
          if (k == null) return
          setKeyTo(k)
          land(k)
          focusTo.current = k
        }}
      >
        {/*
          The strip: the whole window, as wide as the zoom makes it and slid to the part
          on screen, both with transforms on this one element, so ticks and lens zoom and
          pan together. Only the ticks near the screen are drawn.
        */}
        <div
          className="absolute inset-y-0 left-0 transition-[width,translate] duration-200 ease-out motion-reduce:transition-none"
          style={{ width: `${(total / span) * 100}%`, translate: `${-((vs - left) / total) * 100}% 0` }}
        >
          {parts.map(({ s, p, dot, tick }) => {
            const tall = tick.kind === 'tall'
            const mid = tick.kind === 'mid'
            const pulse = loading || (p == null && history?.pending)
            const tone = p?.error ? 'err' : p?.warn ? 'warn' : null
            const box = { left: pos(s), width: `${((Math.min(s + w, right) - s) / total) * 100}%` }
            const mark = dot ? (
              // Before the record starts (state 4): a dot, nothing to land on.
              <span
                aria-hidden
                className="absolute top-[34.5px] left-1/2 z-[1] h-[3px] w-[3px] -translate-x-1/2 rounded-full bg-sunken dark:bg-track"
              />
            ) : (
              <span
                aria-hidden
                className={cn(
                  'absolute left-1/2 z-[1] w-[3px] -translate-x-1/2 rounded-full',
                  pulse
                    ? 'top-8 h-2 animate-pulse bg-track'
                    : tone || tall || mid
                      ? tall && !tone
                        ? 'top-[26px] h-5'
                        : 'top-[29.5px] h-[13px]'
                      : 'top-8 h-2',
                  !pulse &&
                    (tone === 'err'
                      ? 'bg-err/70'
                      : tone === 'warn'
                        ? 'bg-warn'
                        : tall
                          ? 'bg-faint'
                          : mid
                            ? 'bg-faint/75'
                            : p?.total
                              ? 'bg-sunken dark:bg-track'
                              : 'bg-sunken/50 dark:bg-track/50'),
                )}
              />
            )
            const caption = tick.label && !loading && (
              <span
                aria-hidden
                className="absolute top-0 left-1/2 w-11 -translate-x-1/2 text-center font-medium text-faint text-small tabular-nums"
              >
                {tick.label}
              </span>
            )
            const day = tick.day && !loading && (
              <span
                aria-hidden
                className="absolute top-14 left-1/2 w-11 -translate-x-1/2 text-center font-semibold text-[11px] text-muted-foreground leading-4"
              >
                {tick.day}
              </span>
            )
            const label = p
              ? `${nameOf(s)} · ${fmtCount(p.total)} lines${p.error ? ` · ${p.error} errors` : ''}${p.warn ? ` · ${p.warn} warnings` : ''}`
              : nameOf(s)
            if (!onJump || !p?.total || dot)
              return (
                <span key={s} title={label} className="absolute top-0 h-full" style={box}>
                  {caption}
                  {mark}
                  {day}
                </span>
              )
            const isSelected = selected != null && selected === s
            return (
              <button
                key={s}
                ref={(el) => {
                  if (el) buttons.current.set(s, el)
                  else buttons.current.delete(s)
                }}
                type="button"
                title={`${label} · click to jump`}
                aria-label={`${label}. Jump to ${nameOf(s)}`}
                aria-pressed={isSelected}
                data-selected={isSelected || undefined}
                tabIndex={isSelected || (selected == null && s === lastStart) ? 0 : -1}
                onClick={() => {
                  if (swallowClick.current) {
                    swallowClick.current = false
                    return
                  }
                  setRest(null)
                  onJump(spanOf(s))
                }}
                // The page's own Enter / Space shortcuts must not swallow the button's.
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
                }}
                className="group/tick absolute top-0 h-full cursor-pointer outline-none"
                style={box}
              >
                {caption}
                {/* Hover: a pale ghost lens with the clock time under the pointer (state 2). */}
                {drag == null && s !== lens && (
                  <span
                    aria-hidden
                    className="absolute -top-1.5 left-1/2 z-[2] hidden h-[84px] w-[68px] -translate-x-1/2 justify-center rounded-xl bg-surface/70 pt-1.5 font-semibold text-muted-foreground text-small [@media(hover:hover)_and_(pointer:fine)]:group-hover/tick:flex"
                  >
                    {fmtClock(s)}
                  </span>
                )}
                {mark}
                {day}
              </button>
            )
          })}
          {/* Errors named under the first tick of each run, where there is room (24 hours, state 1). */}
          {!loading &&
            runLabels.map((r) => (
              <span
                key={`err-${r.start}`}
                aria-hidden
                className="pointer-events-none absolute top-14 w-max -translate-x-1/2 whitespace-nowrap text-center font-medium text-[11px] text-err leading-4"
                style={{ left: pos(centerOf(r.start)) }}
              >
                {fmtCount(r.errors)} {r.errors === 1 ? 'error' : 'errors'}
              </span>
            ))}
          {/* The record starts part way in (state 4). */}
          {showFirst && firstAt != null && (
            <span
              aria-hidden
              className="pointer-events-none absolute top-14 w-max -translate-x-1/2 whitespace-nowrap text-center font-medium text-[11px] text-muted-foreground leading-4"
              style={{ left: pos(centerOf(firstStart)) }}
            >
              History starts {fmtClock(firstAt)}
            </span>
          )}
          {/*
          The lens. A full-width layer moved with translateX(%), so the percentage is
          of the band: no measuring, and only transform animates. It follows the
          pointer 1:1 while dragging, then settles on the bucket with a strong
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
                : motion === 'settle' || (restingT == null && viewingT != null)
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
              <span
                className={cn(
                  'font-semibold text-small tabular-nums',
                  dim && atNow ? 'text-muted-foreground' : paused && atNow ? 'text-warn-ink' : 'text-brand',
                )}
              >
                {dim && atNow ? 'offline' : paused && atNow ? 'paused' : atNow ? 'now' : n ? fmtClock(lens) : ''}
              </span>
              <span className="absolute top-7 h-7 w-[3px] rounded-full bg-brand" />
              <span
                className={cn(
                  'font-semibold text-foreground text-small tabular-nums',
                  (loading || drag != null || !lensPart) && 'invisible',
                )}
              >
                {(dim || paused) && atNow && lastLine != null
                  ? fmtTime(lastLine).slice(0, 8)
                  : lensPart?.total
                    ? `${fmtCount(lensPart.total)} lines`
                    : 'quiet'}
              </span>
            </span>
          </span>
        </div>
        {/* The far left fades out while there is more past; at the window's start it ends hard. */}
        {!hardLeft && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-5 left-0 z-[4] h-8 w-16 bg-gradient-to-r from-background to-transparent"
          />
        )}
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
