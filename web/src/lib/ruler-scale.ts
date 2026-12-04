/**
 * The time ruler's scale maths (DS "Time ruler · 24 hours", "How the dial
 * scales"): which bucket a window shows, where the ticks and labels go, which
 * stretches to fetch, and how the window zooms and pans. Pure, so the ruler
 * (`stream-histogram.tsx`) only draws; tested in `ruler-scale.test.ts`.
 *
 * Times are unix ms. Hours and days follow the display clock (`clockOf`), so
 * a zone 30 minutes off UTC still gets its ticks on the hour.
 */

export const MIN = 60_000
export const QUARTER = 15 * MIN
export const HOUR = 60 * MIN
export const DAY = 24 * HOUR
/** Zoom: the narrowest window. */
export const MIN_SPAN = 10 * MIN
/** The most histogram bars one search returns (the server's cap). */
export const MAX_BARS = 240

/** Hour, minute, second of a time on the display clock. */
export type Clock = (ts: number) => [number, number, number]

export const utcClock: Clock = (ts) => {
  const d = new Date(ts)
  return [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi))
const pad = (n: number) => String(n).padStart(2, '0')

/** One tick per bucket: a minute up to an hour on screen, a quarter hour up to a day, an hour beyond. */
export const bucketFor = (span: number) => (span <= HOUR ? MIN : span <= DAY ? QUARTER : HOUR)

/** Start of the bucket `w` wide (a minute, quarter hour, hour or day) that holds `t`. */
export function floorTo(t: number, w: number, clock: Clock): number {
  // Zones are whole minutes off UTC: minutes need no clock.
  if (w <= MIN) return t - (((t % w) + w) % w)
  const [h, m, s] = clock(t)
  const into = w >= DAY ? h * HOUR + m * MIN : w >= HOUR ? m * MIN : (m % (w / MIN)) * MIN
  return t - into - s * 1000 - (((t % 1000) + 1000) % 1000)
}

/** The bucket after the one starting at `s` (a day is 23 or 25 hours across a clock change). */
export function nextStart(s: number, w: number, clock: Clock): number {
  return w >= DAY ? floorTo(s + w + 2 * HOUR, w, clock) : s + w
}

/** Starts of the buckets `w` wide that cover `[from, to)`. */
export function bucketStarts(from: number, to: number, w: number, clock: Clock): number[] {
  const out: number[] = []
  for (let s = floorTo(from, w, clock); s < to && out.length < 20_000; s = nextStart(s, w, clock)) out.push(s)
  return out
}

/**
 * How often an hour is written, from the room one hour gets (board state 5):
 * 56px or more "14:00" every hour, 36–56px "14", below that every second
 * hour, and further apart as the window widens (every 3, 4, 6, 12, 24 hours).
 */
export function hourLabels(pxPerHour: number): { every: number; long: boolean } {
  if (pxPerHour >= 56) return { every: 1, long: true }
  if (pxPerHour >= 36) return { every: 1, long: false }
  const every = [2, 3, 4, 6, 12].find((k) => pxPerHour * k >= 36) ?? 24
  return { every, long: false }
}

/** The minute dial (built): the time every 20 / 10 / 5 minutes as the window narrows. */
export const minuteEvery = (span: number) => (span > 40 * MIN ? 20 : span > 20 * MIN ? 10 : 5)

export interface Tick {
  kind: 'tall' | 'mid' | 'small'
  /** Written over the tick. */
  label: string | null
  /** Written under the midnight tick (`Tue`). */
  day: string | null
}

/**
 * The tick for the bucket starting at `start`, `w` wide.
 * Minutes: as built, counted from `since` (the hour's first minute) so the
 * first label sits under the fade; never on the last minute (`last`), the lens
 * covers it. Quarter hours: tall on the hour, medium on the half hour, hours
 * written as room allows. Hours: tall at midnight, medium where written.
 */
export function tickAt(
  start: number,
  o: {
    w: number
    clock: Clock
    weekday: (ts: number) => string
    since: number
    last: number
    span: number
    pxPerHour: number
  },
): Tick {
  if (o.w <= MIN) {
    const every = minuteEvery(o.span)
    const i = Math.round((start - o.since) / MIN)
    const tall = ((i % every) + every) % every === 0 && start !== o.last
    const half = every / 2
    const mid = !tall && every >= 10 && ((i % half) + half) % half === 0
    if (!tall) return { kind: mid ? 'mid' : 'small', label: null, day: null }
    const [h, m] = o.clock(start)
    return { kind: 'tall', label: `${pad(h)}:${pad(m)}`, day: null }
  }
  const [h, m] = o.clock(start)
  const { every, long } = hourLabels(o.pxPerHour)
  const onHour = m === 0
  const written = onHour && h % every === 0
  const label = written ? (long ? `${pad(h)}:00` : pad(h)) : null
  const day = onHour && h === 0 ? o.weekday(start) : null
  if (o.w < HOUR) return { kind: onHour ? 'tall' : m === 30 ? 'mid' : 'small', label, day }
  return { kind: h === 0 ? 'tall' : written ? 'mid' : 'small', label, day }
}

/** One search for a stretch of buckets: `n` bars `w` wide from `since`. */
export interface Stretch {
  w: number
  since: number
  n: number
}

/**
 * The stretches to fetch so `[from, to)` has buckets `w` wide: minutes an
 * hour at a time, quarter hours a day at a time, so each is cached and
 * reused as the window pans. (Hours come in one stretch, `overview`.)
 */
export function stretches(w: number, from: number, to: number, clock: Clock): Stretch[] {
  const size = w <= MIN ? HOUR : DAY
  return bucketStarts(from, to, size, clock).map((s) => ({
    w,
    since: s,
    n: Math.round((nextStart(s, size, clock) - s) / w),
  }))
}

/** Every hour of the searchable window, `reach` to `edge`, in one search (at most 240 hours). */
export function overview(reach: number, edge: number, clock: Clock): Stretch {
  const since = floorTo(reach, HOUR, clock)
  const n = Math.max(1, Math.ceil((edge - since) / HOUR))
  return n > MAX_BARS ? { w: HOUR, since: since + (n - MAX_BARS) * HOUR, n: MAX_BARS } : { w: HOUR, since, n }
}

/** The window on screen: `span` ms wide from `start`. */
export interface View {
  start: number
  span: number
}

/** Keep the window inside `[left, right)` and no narrower than ten minutes. */
export function clampView(v: View, left: number, right: number): View {
  const total = Math.max(1, right - left)
  const span = clamp(v.span, Math.min(MIN_SPAN, total), total)
  return { start: clamp(v.start, left, right - span), span }
}

/** Zoom by `factor` around `anchor`: it keeps its place on screen. */
export function zoomAround(v: View, factor: number, anchor: number, left: number, right: number): View {
  const cur = clampView(v, left, right)
  const span = clampView({ start: cur.start, span: cur.span * factor }, left, right).span
  const onScreen = (anchor - cur.start) / cur.span
  return clampView({ start: anchor - onScreen * span, span }, left, right)
}

/** Slide the window (same width) so `[from, to)` is on screen with a bucket to spare either side. */
export function reveal(v: View, from: number, to: number, left: number, right: number): View {
  const cur = clampView(v, left, right)
  const margin = Math.min(to - from, Math.max(0, (cur.span - (to - from)) / 2))
  if (from - margin < cur.start) return clampView({ ...cur, start: from - margin }, left, right)
  if (to + margin > cur.start + cur.span) return clampView({ ...cur, start: to + margin - cur.span }, left, right)
  return cur
}

/**
 * The nearest bucket to `s` (later first, then earlier) for which `has` is
 * true, within `[lo, hi)`; `null` when none is.
 */
export function nearestWith(s: number, w: number, lo: number, hi: number, has: (s: number) => boolean) {
  for (let d = 1; s + d * w < hi || s - d * w >= lo; d++) {
    if (s + d * w < hi && has(s + d * w)) return s + d * w
    if (s - d * w >= lo && has(s - d * w)) return s - d * w
  }
  return null
}

/** The next bucket from `s` in direction `dir` for which `has` is true, within `[lo, hi)`. */
export function stepWith(s: number, dir: 1 | -1, w: number, lo: number, hi: number, has: (s: number) => boolean) {
  for (let k = s + dir * w; k >= lo && k < hi; k += dir * w) if (has(k)) return k
  return null
}

/** Runs of buckets in a row with errors, named under their first tick ("6 errors"). */
export function errorRuns(parts: readonly { start: number; error: number }[], w: number) {
  const runs: { start: number; errors: number }[] = []
  let prev: number | null = null
  for (const p of parts) {
    if (!p.error) {
      prev = null
      continue
    }
    const last = runs[runs.length - 1]
    if (prev != null && last && p.start - prev <= w) last.errors += p.error
    else runs.push({ start: p.start, errors: p.error })
    prev = p.start
  }
  return runs
}
