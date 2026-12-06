import { z } from 'zod'
import { normalizeLevelParam } from '@/lib/levels'

/**
 * URL search params for every route, as zod schemas (Standard Schema, so
 * TanStack Router takes them as `validateSearch` directly). Every field
 * `.catch()`es: a hand-edited or stale URL falls back to the default instead
 * of throwing, and the page still opens.
 */
const text = z.string().trim().min(1).optional().catch(undefined)
/**
 * The stream's level chips: a comma list (`level=warn,error`), or `all` to
 * override a source's default level. Kept as a string so the URL stays
 * readable; `levelsFromParam` turns it into chips.
 */
const streamLevel = z.string().transform(normalizeLevelParam).optional().catch(undefined)

/** `/` — the live stream of one source. */
export const streamSearch = z.object({
  source: text,
  level: streamLevel,
  q: text,
})
export type StreamSearch = z.infer<typeof streamSearch>

/** `/flow/$id` and `/line/$lineId` — `line` is the step whose field card is open. */
export const flowSearch = z.object({
  line: z.coerce.number().int().positive().optional().catch(undefined),
  /** Opened from a retained-history result: when it happened, so the flow is read from there (v1.1-23). */
  at: z.coerce.number().int().positive().optional().catch(undefined),
  /** The search it was opened from (`/search?…`), for "Back to results". */
  back: z
    .string()
    .refine((s) => s.startsWith('/search'))
    .optional()
    .catch(undefined),
  /** `card=diagram`: open the selected line's card on its Diagram tab, wide (Stream preview → Diagram, `D`). */
  card: z.enum(['diagram']).optional().catch(undefined),
})
export type FlowSearch = z.infer<typeof flowSearch>

/** Settings → Flow id order: `?add=wideEvents.checkout_session_id` (Diagram → "Use as a flow id…") stages a key. */
export const flowIdOrderSearch = z.object({
  add: z.string().trim().min(1).max(64).optional().catch(undefined),
})

/**
 * Path params. A broken link (empty or absurd id, a line id that isn't a
 * number) fails here and the route shows its "broken flow link" page instead
 * of asking the server.
 */
export const flowParams = z.object({ id: z.string().trim().min(1).max(256) })
export const lineParams = z.object({ lineId: z.coerce.number().int().positive() })

/** Time ranges the picker offers; `from`/`to` (unix ms) override them. */
export const RANGES = ['15m', '1h', '6h', '24h', '3d', '7d', '30d'] as const
export type Range = (typeof RANGES)[number]
export const RANGE_MS: Record<Range, number> = {
  '15m': 15 * 60_000,
  '1h': 3_600_000,
  '6h': 6 * 3_600_000,
  '24h': 24 * 3_600_000,
  '3d': 3 * 24 * 3_600_000,
  '7d': 7 * 24 * 3_600_000,
  /** Reaches into retained history (v1.1-22). */
  '30d': 30 * 24 * 3_600_000,
}

const ms = z.coerce.number().int().positive().optional().catch(undefined)

/** `/search` — free text + `key:value` filters, across sources, over a time range. */
export const searchSearch = z.object({
  q: z.string().optional().catch(undefined),
  source: text,
  range: z.enum(RANGES).default('6h').catch('6h'),
  from: ms,
  to: ms,
  view: z.enum(['flows', 'lines']).default('flows').catch('flows'),
  order: z.enum(['newest', 'oldest']).default('newest').catch('newest'),
  /**
   * Muted lines (06.3), a one-off override of "Include muted lines in
   * search": `include` shows them dimmed, `hide` leaves them out. Unset
   * follows the setting (per source, else Settings → General, else hidden).
   */
  muted: z.enum(['include', 'hide']).optional().catch(undefined),
  /**
   * Histogram click: results re-anchored at this instant (unix ms). Newest
   * first lists lines at or before it, oldest first at or after it; the
   * histogram and the total still cover the whole range. Ignored when outside
   * the range.
   */
  at: ms,
})
export type SearchSearch = z.infer<typeof searchSearch>

/** The time bounds a search covers right now, unix ms. */
export function searchBounds(s: Pick<SearchSearch, 'range' | 'from' | 'to'>, now = Date.now()) {
  if (s.from) return { since: s.from, until: s.to ?? now }
  return { since: now - RANGE_MS[s.range], until: now }
}

/** `/sources/$name`: a source name as the server accepts it (1–128 chars, no control chars). */
export const sourceParams = z.object({
  name: z
    .string()
    .min(1)
    .max(128)
    // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
    .refine((v) => !/[\u0000-\u001f\u007f]/.test(v)),
})

/** `/sources?group=compose:apps&kind=stack`: the Sources page filtered to one group (⌘K Groups). */
export const sourcesSearch = z.object({
  group: z.string().max(300).optional().catch(undefined),
  kind: z.enum(['all', 'custom', 'standalone', 'stack']).optional().catch(undefined),
})
export type SourcesSearch = z.infer<typeof sourcesSearch>

/** `/sources/$name?tab=` */
export const sourceSearch = z.object({
  tab: z
    .enum(['overview', 'jobs', 'errors', 'fields', 'rejected', 'malformed', 'settings', 'redaction', 'setup'])
    .optional()
    .catch(undefined),
  /** The edit sheet (06.3 / 06.13), open on this tab. */
  edit: z.enum(['general', 'ids', 'muted']).optional().catch(undefined),
  /** Overview metrics window (01.x); 1h when absent. */
  window: z.enum(['6h', '24h', '7d', '1h']).optional().catch(undefined),
  /** A zoom (01.5): an exact range in unix ms, set by dragging across a chart. */
  from: z.coerce.number().int().positive().optional().catch(undefined),
  to: z.coerce.number().int().positive().optional().catch(undefined),
  /** The Errors tab (03): the group whose panel is open, and Open or Muted. */
  group: z.string().max(32).optional().catch(undefined),
  list: z.enum(['muted']).optional().catch(undefined),
})

/** `/guide?tab=&source=` (boards v0.1.2-11.x). */
export const GUIDE_TABS = ['overview', 'setup', 'line', 'ids', 'verify'] as const
export type GuideTab = (typeof GUIDE_TABS)[number]
/** v0.1.1 tab names, so old links and bookmarks still land on the right tab. */
const LEGACY_TAB = { agent: 'setup', canonical: 'line', check: 'verify' } as const satisfies Record<string, GuideTab>
export const guideTab = z
  .enum([...GUIDE_TABS, 'agent', 'canonical', 'check'])
  .transform((t): GuideTab => (t in LEGACY_TAB ? LEGACY_TAB[t as keyof typeof LEGACY_TAB] : (t as GuideTab)))
/** Settings → Storage (v1.1-01…29): the tab, and a sub-view inside it. */
export const storageTab = z.enum(['overview', 'connectors', 'policy'])
export const storageScreen = z.enum(['local', 'add', 'connect', 'details', 'edit'])
export const storageSearch = z.object({
  tab: storageTab.optional().catch(undefined),
  screen: storageScreen.optional().catch(undefined),
  /** The connector kind being connected (`screen=connect`). */
  kind: z.enum(['garage', 'r2', 's3', 's3_compatible']).optional().catch(undefined),
  /** The connector shown or edited (`screen=details|edit`). */
  id: z.coerce.number().int().positive().optional().catch(undefined),
})
export type StorageSearch = z.infer<typeof storageSearch>

export const guideSearch = z.object({
  tab: guideTab.optional().catch(undefined),
  source: z.string().max(300).optional().catch(undefined),
})
export type GuideSearch = z.infer<typeof guideSearch>
