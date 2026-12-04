import { describe, expect, it } from 'vitest'
import {
  bucketFor,
  bucketStarts,
  type Clock,
  clampView,
  DAY,
  errorRuns,
  floorTo,
  HOUR,
  hourLabels,
  MAX_BARS,
  MIN,
  MIN_SPAN,
  nearestWith,
  overview,
  QUARTER,
  reveal,
  stepWith,
  stretches,
  tickAt,
  utcClock,
  zoomAround,
} from '@/lib/ruler-scale'

/** Tue 2026-12-01 00:00 UTC. */
const T0 = Date.UTC(2026, 11, 1)
/** A clock 5:30 ahead of UTC (India): its hours fall on UTC half hours. */
const ist: Clock = (ts) => utcClock(ts + 5.5 * HOUR)
const weekday = (ts: number) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(ts).getUTCDay()]

describe('ruler scale', () => {
  it('a minute up to an hour on screen, a quarter hour up to a day, an hour beyond', () => {
    expect(bucketFor(MIN_SPAN)).toBe(MIN)
    expect(bucketFor(HOUR)).toBe(MIN)
    expect(bucketFor(HOUR + 1)).toBe(QUARTER)
    expect(bucketFor(DAY)).toBe(QUARTER)
    expect(bucketFor(DAY + 1)).toBe(HOUR)
    expect(bucketFor(7 * DAY)).toBe(HOUR)
  })

  it('buckets start on the display clock', () => {
    const t = T0 + 14 * HOUR + 22 * MIN + 31_500
    expect(floorTo(t, MIN, utcClock)).toBe(T0 + 14 * HOUR + 22 * MIN)
    expect(floorTo(t, QUARTER, utcClock)).toBe(T0 + 14 * HOUR + 15 * MIN)
    expect(floorTo(t, HOUR, utcClock)).toBe(T0 + 14 * HOUR)
    expect(floorTo(t, DAY, utcClock)).toBe(T0)
    // 14:22 UTC is 19:52 in India: its hour began at 19:00 there, 13:30 UTC.
    expect(floorTo(t, HOUR, ist)).toBe(T0 + 13.5 * HOUR)
    expect(floorTo(t, DAY, ist)).toBe(T0 - 5.5 * HOUR)
  })

  it('lists the buckets that cover a stretch', () => {
    expect(bucketStarts(T0 + 10 * MIN, T0 + HOUR, QUARTER, utcClock)).toEqual([
      T0,
      T0 + QUARTER,
      T0 + 2 * QUARTER,
      T0 + 3 * QUARTER,
    ])
    expect(bucketStarts(T0, T0 + 7 * DAY, HOUR, utcClock)).toHaveLength(168)
    expect(bucketStarts(T0, T0 + DAY, QUARTER, utcClock)).toHaveLength(96)
  })

  it('writes the hours as room allows (board state 5)', () => {
    expect(hourLabels(66.8)).toEqual({ every: 1, long: true })
    expect(hourLabels(40)).toEqual({ every: 1, long: false })
    expect(hourLabels(30)).toEqual({ every: 2, long: false })
    expect(hourLabels(1600 / 168)).toEqual({ every: 4, long: false })
    expect(hourLabels(1)).toEqual({ every: 24, long: false })
  })

  it('minute ticks as built: counted from the hour start, never on the last minute', () => {
    const since = T0 + 13 * HOUR + 37 * MIN
    const o = { w: MIN, clock: utcClock, weekday, since, last: since + 59 * MIN, span: HOUR, pxPerHour: 1600 }
    expect(tickAt(since, o)).toEqual({ kind: 'tall', label: '13:37', day: null })
    expect(tickAt(since + 10 * MIN, o).kind).toBe('mid')
    expect(tickAt(since + 20 * MIN, o)).toEqual({ kind: 'tall', label: '13:57', day: null })
    expect(tickAt(since + 3 * MIN, o).kind).toBe('small')
    // Narrower: every fifth minute written.
    expect(tickAt(since + 5 * MIN, { ...o, span: 15 * MIN }).label).toBe('13:42')
  })

  it('quarter-hour ticks: tall on the hour, medium on the half, the day under midnight', () => {
    const o = { w: QUARTER, clock: utcClock, weekday, since: 0, last: 0, span: DAY, pxPerHour: 66.8 }
    expect(tickAt(T0, o)).toEqual({ kind: 'tall', label: '00:00', day: 'Tue' })
    expect(tickAt(T0 + 14 * HOUR, o)).toEqual({ kind: 'tall', label: '14:00', day: null })
    expect(tickAt(T0 + 14 * HOUR + 30 * MIN, o)).toEqual({ kind: 'mid', label: null, day: null })
    expect(tickAt(T0 + 14 * HOUR + 15 * MIN, o)).toEqual({ kind: 'small', label: null, day: null })
    // 40px an hour: two digits; 30px: every second hour.
    expect(tickAt(T0 + 14 * HOUR, { ...o, pxPerHour: 40 }).label).toBe('14')
    expect(tickAt(T0 + 13 * HOUR, { ...o, pxPerHour: 30 })).toEqual({ kind: 'tall', label: null, day: null })
  })

  it('hour ticks past a day: tall at midnight with the day, medium where written', () => {
    const o = { w: HOUR, clock: utcClock, weekday, since: 0, last: 0, span: 7 * DAY, pxPerHour: 1600 / 168 }
    expect(tickAt(T0 + DAY, o)).toEqual({ kind: 'tall', label: '00', day: 'Wed' })
    expect(tickAt(T0 + 12 * HOUR, o)).toEqual({ kind: 'mid', label: '12', day: null })
    expect(tickAt(T0 + 13 * HOUR, o)).toEqual({ kind: 'small', label: null, day: null })
  })

  it('fetches minutes an hour at a time and quarter hours a day at a time', () => {
    expect(stretches(MIN, T0 + 30 * MIN, T0 + 90 * MIN, utcClock)).toEqual([
      { w: MIN, since: T0, n: 60 },
      { w: MIN, since: T0 + HOUR, n: 60 },
    ])
    expect(stretches(QUARTER, T0 + 20 * HOUR, T0 + DAY + 2 * HOUR, utcClock)).toEqual([
      { w: QUARTER, since: T0, n: 96 },
      { w: QUARTER, since: T0 + DAY, n: 96 },
    ])
  })

  it('the overview is every hour of the window, capped at the search maximum', () => {
    expect(overview(T0 + 10 * MIN, T0 + DAY + 5 * MIN, utcClock)).toEqual({ w: HOUR, since: T0, n: 25 })
    const long = overview(T0, T0 + 12 * DAY, utcClock)
    expect(long.n).toBe(MAX_BARS)
    expect(long.since + long.n * HOUR).toBe(T0 + 12 * DAY)
  })

  it('zooms around the lens between ten minutes and the whole window', () => {
    const left = T0
    const right = T0 + 7 * DAY
    const v = { start: right - HOUR, span: HOUR }
    expect(clampView({ start: 0, span: MIN }, left, right)).toEqual({ start: left, span: MIN_SPAN })
    const lens = right - 30 * MIN
    const out = zoomAround(v, 24, lens, left, right)
    expect(out).toEqual({ start: right - DAY, span: DAY })
    // Away from the edges the lens keeps its place on screen.
    const mid = { start: T0 + 3 * DAY, span: HOUR }
    const at = T0 + 3 * DAY + 15 * MIN
    const wide = zoomAround(mid, 24, at, left, right)
    expect((at - wide.start) / wide.span).toBeCloseTo(0.25)
    expect(zoomAround(v, 1e6, lens, left, right)).toEqual({ start: left, span: 7 * DAY })
    expect(zoomAround(v, 1e-6, lens, left, right).span).toBe(MIN_SPAN)
  })

  it('slides the window to keep the lens on screen, a bucket inside', () => {
    const left = T0
    const right = T0 + 7 * DAY
    const v = { start: right - DAY, span: DAY }
    expect(reveal(v, right - 2 * HOUR, right - HOUR, left, right)).toEqual(v)
    const back = reveal(v, T0 + DAY, T0 + DAY + QUARTER, left, right)
    expect(back).toEqual({ start: T0 + DAY - QUARTER, span: DAY })
    expect(reveal(v, left, left + HOUR, left, right).start).toBe(left)
  })

  it('finds the nearest and the next bucket with lines', () => {
    const lines = new Set([T0 + 2 * HOUR, T0 + 9 * HOUR])
    const has = (s: number) => lines.has(s)
    expect(nearestWith(T0 + 4 * HOUR, HOUR, T0, T0 + DAY, has)).toBe(T0 + 2 * HOUR)
    expect(nearestWith(T0 + 6 * HOUR, HOUR, T0, T0 + DAY, has)).toBe(T0 + 9 * HOUR)
    expect(nearestWith(T0 + 6 * HOUR, HOUR, T0, T0 + DAY, () => false)).toBeNull()
    expect(stepWith(T0 + 9 * HOUR, -1, HOUR, T0, T0 + DAY, has)).toBe(T0 + 2 * HOUR)
    expect(stepWith(T0 + 9 * HOUR, 1, HOUR, T0, T0 + DAY, has)).toBeNull()
  })

  it('names error runs under their first tick', () => {
    const p = (i: number, error: number) => ({ start: T0 + i * QUARTER, error })
    expect(errorRuns([p(0, 0), p(1, 2), p(2, 4), p(3, 0), p(5, 1)], QUARTER)).toEqual([
      { start: T0 + QUARTER, errors: 6 },
      { start: T0 + 5 * QUARTER, errors: 1 },
    ])
  })
})
