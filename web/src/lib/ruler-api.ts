import { queryOptions, useQueries } from '@tanstack/react-query'
import type { Bucket } from '@/gen'
import { fetchJson } from '@/lib/api'
import { clockOf } from '@/lib/format'
import { HOUR, overview, type Stretch, stretches } from '@/lib/ruler-scale'
import { searchResponse } from '@/lib/schemas'
import { toQuery } from '@/lib/search-api'

/** What the ruler has on screen past the snapshot's last hour: buckets `w` wide over `[from, to)`. */
export interface RulerWant {
  w: number
  from: number
  to: number
}

/** The ruler's buckets from history: looked up by width and start. */
export interface RulerHistory {
  get: (w: number, start: number) => Bucket | undefined
  /** Start of the first hour with lines in the window; `null` until known or when there are none. */
  first: number | null
  /** Some of what's on screen is still loading. */
  pending: boolean
}

const stretchQuery = (source: string, q: string | undefined, s: Stretch) =>
  queryOptions({
    queryKey: ['ruler', source, q ?? '', s.w, s.since, s.n],
    queryFn: ({ signal }) =>
      fetchJson(
        `/api/search?${toQuery({ source, q: q || undefined, since: s.since, until: s.since + s.n * s.w, limit: 1, buckets: s.n })}`,
        searchResponse,
        { signal },
      ),
    staleTime: 60_000,
    // The stretch that reaches now keeps filling.
    refetchInterval: s.since + s.n * s.w > Date.now() ? 60_000 : false,
  })

/**
 * The ruler past the last hour (DS "Time ruler · 24 hours"): every hour of the
 * searchable window in one search, plus the minutes or quarter hours on screen
 * a stretch at a time, all from the search histogram with the stream's source
 * and query. Levels are not sent: the ruler counts the levels that are on, as
 * it does for the snapshot, so turning a chip on or off needs no new search.
 * Nothing is fetched while `want` is `null` (the ruler shows only the last hour).
 */
export function useRulerHistory(o: {
  source: string | null
  q: string | undefined
  reach: number
  edge: number
  want: RulerWant | null
}): RulerHistory {
  const { source, q, reach, edge, want } = o
  const list: Stretch[] =
    source && want
      ? [overview(reach, edge, clockOf), ...(want.w < HOUR ? stretches(want.w, want.from, want.to, clockOf) : [])]
      : []
  const results = useQueries({ queries: source ? list.map((s) => stretchQuery(source, q, s)) : [] })
  // A few hundred buckets at most: cheap enough to index on every render.
  const map = new Map<string, Bucket>()
  list.forEach((s, i) => {
    for (const b of results[i]?.data?.histogram ?? []) map.set(`${s.w}:${b.start}`, b)
  })
  const first = results[0]?.data?.histogram?.find((b) => b.count > 0)?.start ?? null
  return { get: (w, start) => map.get(`${w}:${start}`), first, pending: results.some((r) => r.isPending) }
}
