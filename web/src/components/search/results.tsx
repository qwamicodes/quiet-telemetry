import { Link } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeOffIcon,
  GitForkIcon,
} from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { Skeleton } from 'skullet/react'
import { LevelBadge } from '@/components/level-badge'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import type { FlowSummary, LogLine } from '@/gen'
import { fmtDuration } from '@/lib/flow'
import { fmtCount, fmtRowTime, fmtTime } from '@/lib/format'
import { inSpan, jumpIndex, nearestIndex, type Span } from '@/lib/histogram-jump'
import { type FlowGroup, groupByFlow, highlight, notableFields } from '@/lib/query'
import { lineDuration, type RowParts, rowParts } from '@/lib/row'
import { sampleLines } from '@/lib/samples'
import { cn } from '@/lib/utils'

const HEAD = 52 // 12px gap + 40px header
const ROW = 28
const SECTION = 46 // 20px gap + 18px heading + 8px

type Item =
  | { kind: 'head'; group: FlowGroup; open: boolean }
  | { kind: 'line'; line: LogLine; last: boolean }
  | { kind: 'section'; label: string }

/** `12 NOV 2026 · GARAGE`: where a run of results came from (v1.1-19, 21). */
export function sectionLabel(ts: number, location: string | undefined, note?: string): string {
  const day = new Date(ts).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
  const where = note ?? (location == null ? 'recent' : location === 'garage-local' ? 'Garage' : location)
  return `${day} · ${where}`.toUpperCase()
}

/** A heading before each run of items from one day and location. */
function withSections(
  items: Item[],
  at: (it: Item) => { ts: number; location?: string } | null,
  note?: string,
): Item[] {
  const out: Item[] = []
  let prev: string | null = null
  for (const it of items) {
    const where = at(it)
    if (where) {
      const label = sectionLabel(where.ts, where.location, note)
      if (label !== prev) out.push({ kind: 'section', label })
      prev = label
    }
    out.push(it)
  }
  return out
}

function Marked({ text, words }: { text: string; words: string[] }) {
  return (
    <>
      {highlight(text, words).map((p, i) =>
        p.hit ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one string, never reordered
          <mark key={i} className="rounded-[4px] bg-status-warn/28 px-0.5 font-medium text-foreground">
            {p.s}
          </mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: parts of one string, never reordered
          <span key={i}>{p.s}</span>
        ),
      )}
    </>
  )
}

function FieldChip({ k, v, words, onPick }: { k: string; v: string; words: string[]; onPick: (f: string) => void }) {
  const hit = words.some((w) => v.toLowerCase().includes(w))
  return (
    <button
      type="button"
      title={`Filter ${k}:${v}`}
      onClick={(e) => {
        e.stopPropagation()
        onPick(`${k}:${/\s/.test(v) ? `"${v}"` : v}`)
      }}
      className={cn(
        'min-w-0 max-w-full truncate rounded-[4px] px-0.5 font-mono text-xs hover:bg-hover hover:text-foreground',
        hit ? 'bg-status-warn/28 font-medium text-foreground' : 'text-muted-foreground',
      )}
    >
      {k}:{v}
    </button>
  )
}

/** A field `key` read from a line (dotted paths reach into objects). */
function fieldAt(line: LogLine, key: string): unknown {
  const f = line.fields as Record<string, unknown> | undefined
  if (!f) return undefined
  if (key in f) return f[key]
  let cur: unknown = f
  for (const p of key.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[p]
  }
  return cur
}

const TONE: Record<RowParts['tone'], string> = {
  ok: 'text-status-ok',
  warn: 'text-status-warn',
  err: 'text-status-err',
  muted: 'text-muted-foreground',
}

/**
 * One result (v0.1.1-05.1, aligned lanes): time · level · summary · the field
 * the search matched · details. The summary reads like the stream's
 * FLOW · RESULT: `fetch_payouts · GET /api/v1/… → 200 · slow`,
 * `settle_dealer_payout · attempt 0 → timeout`.
 */
function LineRow({
  line,
  words,
  matchKeys,
  showSource,
  onPick,
  muted = false,
  mutedBy,
  flash = false,
  location,
  archived = false,
}: {
  /** Read from retained history (its flow opens there). */
  archived?: boolean
  /** Found in retained history: the destination it came from. */
  location?: string
  line: LogLine
  words: string[]
  /** The search's `key:value` field filters. */
  matchKeys: [string, string][]
  showSource: boolean
  onPick: (f: string) => void
  /** In the histogram bar just jumped to: briefly tinted. */
  flash?: boolean
  /** Matches its source's muted-lines rules and is shown anyway: dimmed and tagged. */
  muted?: boolean
  /** The rule that mutes it (`path:/api/v1/health`). */
  mutedBy?: string
}) {
  const p = rowParts(line)
  const attempt = p.extra.find((x) => x.startsWith('attempt '))
  const extras = p.extra.filter((x) => x !== attempt)
  const head = p.path
    ? `${p.event} · ${p.method} ${p.path}`
    : line.fields
      ? `${p.event}${attempt ? ` · ${attempt}` : ''}`
      : line.msg
  // The field the search matched, else a free-text hit among the fields.
  const matched = matchKeys
    .map(([k]) => [k, fieldAt(line, k)] as const)
    .filter(([, v]) => v !== undefined && v !== null && typeof v !== 'object')
    .map(([k, v]) => [k, String(v)] as [string, string])
  const match =
    matched[0] ??
    notableFields(line, words, 1).find(([k, v]) =>
      words.some((w) => v.toLowerCase().includes(w) || k.toLowerCase().includes(w)),
    )
  const dur = lineDuration(line)
  const meta = [
    dur != null ? `duration_ms:${dur}` : null,
    ...notableFields(line, [], 2)
      .filter(([k]) => k !== 'duration_ms' && k !== 'status' && k !== 'status_code' && k !== match?.[0])
      .filter(([k]) => !/^(attempt|err\.code|error\.code|outcome)$/.test(k))
      .map(([k, v]) => `${k}:${v}`),
  ].filter(Boolean) as string[]
  return (
    <div
      className={cn(
        'flex h-full items-center gap-3 pr-3 pl-9 font-mono text-xs transition-colors',
        muted && 'opacity-50',
        flash && 'bg-brand-tint',
      )}
      data-line-id={line.id}
      data-flash={flash || undefined}
      data-muted={muted || undefined}
    >
      <span className="w-20 shrink-0 text-muted-foreground tabular-nums">{fmtRowTime(line.ts, 'seconds')}</span>
      <span className="w-14 shrink-0">
        <LevelBadge level={line.level} className="h-5 gap-[5px] px-1.5 font-mono text-[11px]" />
      </span>
      {showSource && <span className="w-28 shrink-0 truncate text-muted-foreground text-xs">{line.source}</span>}
      <span data-lane="summary" className="w-[420px] shrink-0 truncate max-md:w-auto max-md:min-w-0 max-md:flex-1">
        <Marked text={head} words={words} />
        {p.outcome != null && line.fields && (
          <>
            <span className="text-muted-foreground"> → </span>
            <span className={TONE[p.tone]}>{p.outcome}</span>
          </>
        )}
        {extras.map((x, i) => (
          <span key={x} className={i === 0 && p.extraTone ? TONE[p.extraTone] : 'text-muted-foreground'}>
            <span className="text-muted-foreground"> · </span>
            {x}
          </span>
        ))}
      </span>
      <span data-lane="match" className="flex w-[200px] min-w-0 shrink-0 overflow-hidden max-md:hidden">
        {match && <FieldChip k={match[0]} v={match[1]} words={[match[1].toLowerCase()]} onPick={onPick} />}
      </span>
      <span data-lane="meta" className="min-w-0 flex-1 truncate text-muted-foreground text-xs max-md:hidden">
        {meta.join(' · ')}
      </span>
      {muted && mutedBy && (
        <span className="max-w-48 shrink-0 truncate text-muted-foreground text-xs max-md:hidden">rule {mutedBy}</span>
      )}
      {muted && <MutedTag />}
      {location && <LocationTag name={location} />}
      <FlowLink line={line} archived={archived} />
    </div>
  )
}

/** 05.9: an eye-off "muted" tag on muted rows and their group. */
function MutedTag() {
  return (
    <span
      title="Matches this source’s muted-lines rules"
      className="flex h-[18px] shrink-0 items-center gap-1 rounded-full bg-track px-1.5 font-medium font-mono text-[11px] text-muted-foreground"
    >
      <EyeOffIcon className="size-3" />
      muted
    </span>
  )
}

/** Found in retained history: where (v1.1-19 … 23). */
function LocationTag({ name }: { name: string }) {
  return (
    <span
      title={`From retained history in ${name}`}
      className="flex h-[18px] max-w-36 shrink-0 items-center gap-1 rounded-full bg-brand-tint px-1.5 font-medium font-mono text-[11px] text-brand"
    >
      <ArchiveIcon className="size-3 shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  )
}

/** The search being looked at, for a flow's "Back to results". */
const backHref = () => `${window.location.pathname}${window.location.search}`

/** Open a line as its flow (by its id), or alone when it carries none. */
function FlowLink({ line, archived = false }: { line: LogLine; archived?: boolean }) {
  // skullet-ignore: shown on hover only, so a skeleton draws nothing for it.
  const cls =
    'skullet-ignore shrink-0 text-muted-foreground opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 hover:text-brand'
  const past = archived ? { at: line.ts, back: backHref() } : {}
  return line.display_id ? (
    <Link
      to="/flow/$id"
      params={{ id: line.display_id.value }}
      search={{ line: line.id, ...past }}
      aria-label="Open as flow"
      className={cls}
    >
      <GitForkIcon className="size-3.5" />
    </Link>
  ) : (
    <Link to="/line/$lineId" params={{ lineId: line.id }} search={past} aria-label="Open as flow" className={cls}>
      <GitForkIcon className="size-3.5" />
    </Link>
  )
}

const OUTCOME: Record<FlowSummary['status'], string> = { ok: 'ok', warn: 'warn', error: 'failed' }

function GroupHead({
  group,
  open,
  onToggle,
  muted = false,
  location,
  at,
}: {
  location?: string
  /** From retained history: opens the flow at this time (v1.1-23). */
  at?: number
  group: FlowGroup
  open: boolean
  onToggle: () => void
  muted?: boolean
}) {
  const f = group.summary
  const worst = f
    ? f.status === 'error'
      ? 'err'
      : f.status === 'warn'
        ? 'warn'
        : 'ok'
    : group.worst === 'error' || group.worst === 'fatal'
      ? 'err'
      : group.worst === 'warn'
        ? 'warn'
        : 'ok'
  const first = group.lines[group.lines.length - 1] ?? group.lines[0]
  const title = f?.title ?? (first.fields?.flow as string | undefined) ?? first.msg
  const sources = f?.sources ?? group.sources
  const n = group.lines.length
  // 05.1: "1 request · 1.9s", "3 attempts · 9.6s", "1 job · 412ms".
  const reqs = group.lines.filter((l) => {
    const p = rowParts(l)
    return Boolean(p.path)
  }).length
  const attempts = group.lines.filter((l) => {
    const f = l.fields as Record<string, unknown> | undefined
    return Boolean(f && (f.job_id ?? f.jobId) && f.attempt != null)
  }).length
  const jobs = new Set(
    group.lines.map((l) => (l.fields as Record<string, unknown> | undefined)?.job_id).filter(Boolean),
  ).size
  const kind = [
    reqs && `${reqs} ${reqs === 1 ? 'request' : 'requests'}`,
    attempts > 1 ? `${attempts} attempts` : jobs ? `${jobs} ${jobs === 1 ? 'job' : 'jobs'}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    // soft · result group (05.1): one white card at radius 16 per flow; the header is its first 40px.
    <div
      data-closed={!open}
      className="mt-3 flex h-10 items-center gap-2.5 rounded-t-2xl bg-card px-3 data-[closed=true]:rounded-b-2xl"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? 'Collapse' : 'Expand'}
        onClick={onToggle}
        className="text-muted-foreground hover:text-foreground"
      >
        {open ? <ChevronDownIcon className="size-3.5" /> : <ChevronRightIcon className="size-3.5" />}
      </button>
      <StatusDot status={worst} />
      <span className="min-w-0 truncate font-mono font-semibold text-[13px] text-foreground">{title}</span>
      {group.id && <span className="shrink-0 font-mono text-muted-foreground text-xs">{group.id.value}</span>}
      <span className="flex h-[18px] shrink-0 items-center rounded-full bg-track px-1.5 font-medium font-mono text-[11px] text-muted-foreground">
        {sources.join(' → ')}
      </span>
      {muted && <MutedTag />}
      {location && <LocationTag name={location} />}
      <span className="flex-1" />
      <span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
        <span className="text-[11px]">
          {f ? `${OUTCOME[f.status]} · ` : ''}
          {n} {n === 1 ? 'event matches' : 'events match'}
        </span>
        {kind && <span className="ml-3">{kind}</span>}
        {f && ` · ${fmtDuration(f.duration_ms)}`}
        <span className="ml-3">{fmtTime(group.last).slice(0, 8)}</span>
      </span>
      {group.id ? (
        <Link
          to="/flow/$id"
          params={{ id: group.id.value }}
          search={at != null ? { at, back: backHref() } : {}}
          className="flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 font-medium text-foreground text-small hover:bg-hover"
        >
          Open flow <ArrowRightIcon className="size-3.5" />
        </Link>
      ) : (
        <Link
          to="/line/$lineId"
          params={{ lineId: first.id }}
          search={at != null ? { at, back: backHref() } : {}}
          className="flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 font-medium text-foreground text-small hover:bg-hover"
        >
          Open <ArrowRightIcon className="size-3.5" />
        </Link>
      )}
    </div>
  )
}

/** A result line's cell: ruled at the sides, and under the last line of a flow. */
function LineCell({ view, last, children }: { view: 'flows' | 'lines'; last: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        // Rows sit inside their flow's white card; the last one closes it.
        'group/row h-full bg-card hover:bg-hover',
        view === 'lines' && 'first:rounded-t-2xl',
        view === 'flows' && last && 'rounded-b-2xl',
      )}
    >
      {children}
    </div>
  )
}

/** Three sample flows of three lines each, for the skeleton. */
const SAMPLE_RESULTS = sampleLines(9).map((l, i) => {
  const id = { key: 'request_id', value: `req_${String(Math.floor(i / 3)).padStart(8, '0')}` }
  return { ...l, display_id: id, ids: [id] }
})
const SAMPLE_GROUPS = groupByFlow(SAMPLE_RESULTS)

/**
 * While a search has nothing settled yet (P4.3): the results list itself, from
 * sample lines and in the current view, measured into bars by skullet.
 */
export function ResultsSkeleton({ view }: { view: 'flows' | 'lines' }) {
  const none = () => {}
  const row = (line: LogLine, last: boolean) => (
    <li key={line.id} style={{ height: ROW }} className="list-none">
      <LineCell view={view} last={last}>
        <LineRow line={line} words={[]} matchKeys={[]} showSource={view === 'lines'} onPick={none} />
      </LineCell>
    </li>
  )
  return (
    <Skeleton loading>
      <ul>
        {view === 'lines'
          ? SAMPLE_RESULTS.map((l) => row(l, false))
          : SAMPLE_GROUPS.flatMap((g) => [
              <li key={g.key} style={{ height: HEAD }} className="list-none">
                <GroupHead group={g} open onToggle={none} />
              </li>,
              ...g.lines.map((l, i) => row(l, i === g.lines.length - 1)),
            ])}
      </ul>
    </Skeleton>
  )
}

/**
 * Virtualized search results: grouped by the id each line shows (one card per
 * flow) or a flat list. Asks for the next page as the end comes into view.
 */
export function SearchResults({
  lines,
  view,
  words,
  matchKeys = [],
  hasMore,
  remaining,
  loadingMore,
  onMore,
  onPick,
  summaries,
  mutedIds,
  mutedRule,
  locationOf,
  sectionNote,
  refreshing = false,
  jump = null,
  flash = null,
}: {
  /** Replaces the location in day headings (`RESULTS SO FAR` while history is still searched, v1.1-20). */
  sectionNote?: string
  /**
   * Histogram jump: scroll so the first result in `span` sits at the top. A
   * new `n` asks again; it waits for results that aren't placeholders.
   */
  jump?: { span: Span; n: number } | null
  /** Results in this span are tinted (the bar just jumped to). */
  flash?: Span | null
  /** These are the previous search's results; the new search is in flight. Dimmed. */
  refreshing?: boolean
  summaries?: Map<string, FlowSummary | null>
  /** Muted lines being shown (included in search): dimmed and tagged. */
  mutedIds?: ReadonlySet<number>
  /** The rule text behind each muted line. */
  mutedRule?: (lineId: number) => string | undefined
  /** Lines found in retained history: their destination. */
  locationOf?: (lineId: number) => string | undefined
  lines: LogLine[]
  view: 'flows' | 'lines'
  words: string[]
  /** The search's `key:value` field filters: each row shows the one it matched. */
  matchKeys?: [string, string][]
  hasMore: boolean
  /** Matching events not loaded yet, for the paging button (05.9). */
  remaining?: number
  loadingMore: boolean
  onMore: () => void
  onPick: (filter: string) => void
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const groups = useMemo(() => groupByFlow(lines, summaries), [lines, summaries])
  // With retained history in the results: headings by day and location,
  // instead of a location tag on every row (v1.1-19).
  const sections = useMemo(() => locationOf != null && lines.some((l) => locationOf(l.id)), [lines, locationOf])
  const items: Item[] = useMemo(() => {
    const flat: Item[] =
      view === 'lines'
        ? lines.map((line) => ({ kind: 'line', line, last: false }))
        : groups.flatMap((g) => {
            const open = !closed.has(g.key)
            const head: Item = { kind: 'head', group: g, open }
            if (!open) return [head]
            return [head, ...g.lines.map((line, i): Item => ({ kind: 'line', line, last: i === g.lines.length - 1 }))]
          })
    if (!sections || !locationOf) return flat
    return withSections(
      flat,
      (it) => {
        if (it.kind === 'head')
          return { ts: it.group.last, location: it.group.lines.map((l) => locationOf(l.id)).find(Boolean) }
        if (it.kind === 'line' && view === 'lines') return { ts: it.line.ts, location: locationOf(it.line.id) }
        return null
      },
      sectionNote,
    )
  }, [view, lines, groups, closed, sections, locationOf, sectionNote])

  const ref = useRef<HTMLDivElement>(null)
  const v = useVirtualizer({
    count: items.length,
    getScrollElement: () => ref.current,
    estimateSize: (i) => {
      const k = items[i].kind
      return k === 'head' ? HEAD : k === 'section' ? SECTION : ROW
    },
    overscan: 12,
    getItemKey: (i) => {
      const it = items[i]
      return it.kind === 'head' ? `h:${it.group.key}` : it.kind === 'section' ? `s:${i}:${it.label}` : `l:${it.line.id}`
    },
  })
  const virtual = v.getVirtualItems()

  const jumped = useRef(0)
  useEffect(() => {
    if (!jump || jumped.current === jump.n || refreshing || !items.length) return
    const at = items.map((it) => ({ ts: it.kind === 'line' ? it.line.ts : Number.NaN }))
    let i = jumpIndex(at, jump.span)
    if (i < 0) i = nearestIndex(at, jump.span)
    if (i < 0) return
    // A line that opens its group: show the group's header (and heading) with it.
    if (i > 0 && items[i - 1].kind === 'head') i--
    if (i > 0 && items[i - 1].kind === 'section') i--
    jumped.current = jump.n
    v.scrollToIndex(i, { align: 'start' })
  }, [jump, items, refreshing, v])

  const toggle = (key: string) =>
    setClosed((s) => {
      const n = new Set(s)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })

  return (
    <div
      ref={ref}
      aria-busy={refreshing || undefined}
      className={cn('relative min-h-0 flex-1 overflow-y-auto transition-opacity', refreshing && 'opacity-55')}
    >
      <ul aria-label="Search results" style={{ height: v.getTotalSize(), position: 'relative' }}>
        {virtual.map((row) => {
          const it = items[row.index]
          return (
            <li
              key={row.key}
              style={{ transform: `translateY(${row.start}px)`, height: row.size }}
              className="absolute inset-x-0 top-0 list-none"
            >
              {it.kind === 'section' ? (
                <h3 className="flex h-full items-end pb-2 font-mono font-normal text-[11px] text-muted-foreground leading-[18px] tracking-[0.06em]">
                  {it.label}
                </h3>
              ) : it.kind === 'head' ? (
                <GroupHead
                  group={it.group}
                  open={it.open}
                  onToggle={() => toggle(it.group.key)}
                  muted={it.group.lines.some((l) => mutedIds?.has(l.id))}
                  location={sections ? undefined : it.group.lines.map((l) => locationOf?.(l.id)).find(Boolean)}
                  at={it.group.lines.some((l) => locationOf?.(l.id)) ? it.group.last : undefined}
                />
              ) : (
                <LineCell view={view} last={it.last}>
                  <LineRow
                    line={it.line}
                    words={words}
                    matchKeys={matchKeys}
                    showSource={view === 'lines'}
                    onPick={onPick}
                    muted={mutedIds?.has(it.line.id) ?? false}
                    mutedBy={mutedRule?.(it.line.id)}
                    flash={flash != null && inSpan(it.line.ts, flash)}
                    location={sections ? undefined : locationOf?.(it.line.id)}
                    archived={locationOf?.(it.line.id) != null}
                  />
                </LineCell>
              )}
            </li>
          )
        })}
      </ul>
      {/* 05.9: the next page loads when asked, so the list (and the histogram jump) stays put. */}
      {hasMore && (
        <div className="flex justify-center py-3">
          <Button variant="ghost" size="xs" onClick={onMore} disabled={loadingMore}>
            {loadingMore
              ? 'Loading…'
              : view === 'flows'
                ? 'Show more flows'
                : remaining
                  ? `Show ${fmtCount(remaining)} more ${remaining === 1 ? 'event' : 'events'}`
                  : 'Show more events'}
            {!loadingMore && <ArrowDownIcon />}
          </Button>
        </div>
      )}
    </div>
  )
}
