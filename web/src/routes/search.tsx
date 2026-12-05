import { getRouteApi } from '@tanstack/react-router'
import { ClockIcon, CornerDownLeftIcon, FileDownIcon, LoaderCircleIcon, SearchIcon, XIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ExportDialog } from '@/components/export-dialog'
import { MutedNote } from '@/components/muted-note'
import { Histogram } from '@/components/search/histogram'
import { CoverageFootnote, CoverageStatus, HistoryPanel, OutsideHistory } from '@/components/search/history-panel'
import { QueryInput } from '@/components/search/query-input'
import { ResultsSkeleton, SearchResults } from '@/components/search/results'
import { SharePill } from '@/components/search/share-pill'
import { TimeRange } from '@/components/search/time-range'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { MutedMode, SearchParams } from '@/gen'
import { useHealth, useSources } from '@/lib/api'
import { useFlowSummaries } from '@/lib/flow-api'
import { fmtClock, fmtCount, fmtWindow } from '@/lib/format'
import { anchoredBounds, anchorFor, barAt, barWidth, loadedSpan, type Span } from '@/lib/histogram-jump'
import { fmtDay, fmtDays, locationName, useHistorySearch } from '@/lib/history-search'
import { ruleText, useSearchMuted } from '@/lib/mute'
import { displayIds, fieldFilters, groupByFlow, joinQuery, splitQuery, terms } from '@/lib/query'
import { useSearchLines, useSearchOverview } from '@/lib/search-api'
import { searchBounds } from '@/lib/search-params'
import { useSimilarValues } from '@/lib/similar'
import { useHotkeys } from '@/lib/use-hotkeys'
import { cn } from '@/lib/utils'

const route = getRouteApi('/search')
const ALL = '__all__'

export function SearchPage() {
  const search = route.useSearch()
  const navigate = route.useNavigate()
  const sources = useSources().data ?? []
  const retentionMs = useHealth().data?.retention_ms ?? 24 * 3_600_000
  const inputRef = useRef<HTMLInputElement>(null)
  const [exporting, setExporting] = useState(false)

  // The input is edited freely; the URL (and the query) follow on Enter.
  const q = search.q ?? ''
  const { chips } = splitQuery(q)
  const [text, setText] = useState(() => splitQuery(q).text)
  const [shownQ, setShownQ] = useState(q)
  if (shownQ !== q) {
    setShownQ(q)
    setText(splitQuery(q).text)
  }
  const setQ = (next: string) => navigate({ search: (s) => ({ ...s, q: next || undefined, at: undefined }) })
  const submit = () => setQ(joinQuery(chips, text))
  const addChip = (c: string) => setQ(joinQuery([...chips.filter((x) => x !== c), c], text))
  const removeChip = (c: string) =>
    setQ(
      joinQuery(
        chips.filter((x) => x !== c),
        text,
      ),
    )

  // "Now" is pinned per search so the query key (and the page cursor) stay
  // stable; re-anchoring at a histogram bar (`at`) keeps it.
  const pinKey = JSON.stringify([search.range, search.from, search.to, q, search.source, search.order, search.view])
  const [pinned, setPinned] = useState(() => ({ key: pinKey, now: Date.now() }))
  let now = pinned.now
  if (pinned.key !== pinKey) {
    now = Date.now()
    setPinned({ key: pinKey, now })
  }
  const bounds = useMemo(
    () => searchBounds({ range: search.range, from: search.from, to: search.to }, now),
    [search.range, search.from, search.to, now],
  )
  const whole: SearchParams = {
    q: q || undefined,
    source: search.source,
    since: bounds.since,
    until: bounds.until,
    order: search.order,
  }
  // A histogram click outside the loaded results re-anchors them at that time.
  const anchored = anchoredBounds(bounds, search.at, search.order)
  const at = anchored === bounds ? undefined : search.at
  const params: SearchParams = { ...whole, since: anchored.since, until: anchored.until }
  const res = useSearchLines(params)
  // The whole range's total and histogram while re-anchored.
  const overview = useSearchOverview(whole, at != null)
  // Results of the previous query, shown dimmed while this one is in flight.
  const refreshing = res.isPlaceholderData
  // Nothing settled for this query yet: skeletons (also when the previous
  // query had matched nothing: its empty state is not this query's answer).
  const loading = res.isPending || (refreshing && (res.data?.pages[0]?.lines.length ?? 0) === 0)
  const pages = res.data?.pages ?? []
  const first = pages[0]
  // Retained history (Phase 5c): the part of the range past the local
  // window, searched by a background job; its matches join the results,
  // tagged with where they came from.
  const coverage = (at != null ? overview.data : first)?.history
  const history = useHistorySearch(whole, coverage)
  const historyLines = history.job?.lines
  const local = useMemo(() => pages.flatMap((p) => p.lines), [pages])
  const found = useMemo(() => {
    if (!historyLines?.length) return local
    // History is older than the local window: after it newest first, before it oldest first.
    return search.order === 'oldest' ? [...[...historyLines].reverse(), ...local] : [...local, ...historyLines]
  }, [local, historyLines, search.order])
  const locations = history.job?.locations
  const locationOf = useMemo(() => (locations ? (id: number) => locations[String(id)] : undefined), [locations])
  // Muted lines (06.3): hidden unless the source (or Settings → General)
  // includes them in search, or `muted=include|hide` overrides it for this
  // search. Included ones are shown dimmed and tagged; all are counted.
  const {
    visible: lines,
    muted,
    hidden,
    mutedIds,
    included,
    ruleOf,
    ruleCount,
    mutedSources,
  } = useSearchMuted(found, search.muted)
  const toggleMuted = () => navigate({ search: (s) => ({ ...s, muted: included ? 'hide' : 'include' }), replace: true })
  // Exports follow what this search shows.
  const exportMuted: MutedMode = search.muted ?? 'auto'
  // Group by flow: one summary per display id stitches groups across ids.
  const ids = useMemo(() => (search.view === 'flows' ? displayIds(lines) : []), [lines, search.view])
  const summaries = useFlowSummaries(ids)
  const flows = useMemo(() => groupByFlow(lines, summaries).length, [lines, summaries])
  const words = useMemo(() => terms(q), [q])
  const matchKeys = useMemo(() => fieldFilters(q), [q])
  const head = at != null ? overview.data : first
  // v1.1-24: the whole range is older than any retained history.
  const outside =
    coverage != null &&
    coverage.archived === 0 &&
    coverage.expired_before != null &&
    coverage.expired_before >= coverage.to &&
    head != null &&
    head.until <= coverage.to
  const outsideEarliest = coverage?.expired_before ?? null
  const total = ((at != null ? head?.total : first?.total) ?? local.length) + (history.job?.count ?? 0)

  // Histogram click → that time in the results (loaded already: scroll; else
  // re-anchor the page there with `at=`, which keeps it linkable).
  const [jump, setJump] = useState<{ span: Span; n: number; bar: number; key: string } | null>(null)
  const [flash, setFlash] = useState<Span | null>(null)
  const jumpKey = JSON.stringify([pinKey, search.muted])
  const curJump = jump && jump.key === jumpKey ? jump : null
  const onJump = (span: Span, bar: number) => {
    const n = (jump?.n ?? 0) + 1
    setJump({ span, n, bar, key: jumpKey })
    setFlash(span)
    const covered = loadedSpan({
      lines: found,
      since: anchored.since,
      until: anchored.until,
      order: search.order,
      hasMore: Boolean(res.hasNextPage),
    })
    const loaded = !refreshing && span.from < covered.to && span.to > covered.from
    if (!loaded) navigate({ search: (s) => ({ ...s, at: anchorFor(span, search.order) }) })
  }
  const settledJump = !loading && !refreshing
  useEffect(() => {
    if (!flash || !settledJump) return
    const t = setTimeout(() => setFlash(null), 1600)
    return () => clearTimeout(t)
  }, [flash, settledJump])
  const histogram = useMemo(() => {
    const h = head?.histogram ?? null
    const extra = history.job?.histogram
    if (!h || !extra || extra.length !== h.length) return h
    return h.map((b, i) => ({
      ...b,
      count: b.count + extra[i].count,
      debug: b.debug + extra[i].debug,
      info: b.info + extra[i].info,
      warn: b.warn + extra[i].warn,
      error: b.error + extra[i].error,
    }))
  }, [head?.histogram, history.job?.histogram])
  // Hatched on the histogram: history not searched (yet), expired, gaps, failures.
  const unsearched = useMemo(() => {
    if (!coverage) return []
    const job = history.job
    const expired =
      coverage.expired_before != null
        ? [
            {
              from: coverage.from,
              to: coverage.expired_before,
              label: `No retained history before ${fmtDay(coverage.expired_before)}`,
            },
          ]
        : []
    if (!job || job.state === 'retrieving')
      return [...expired, { from: coverage.expired_before ?? coverage.from, to: coverage.to }]
    return [
      ...expired,
      ...coverage.gaps.map((g) => ({ ...g, label: `Not retained · ${fmtDays(g.from, g.to)}` })),
      ...job.failures.map((f) => ({
        from: f.from,
        to: f.to,
        label: `${locationName(f.destination)} not searched · ${fmtDays(f.from, f.to)}`,
      })),
    ]
  }, [coverage, history.job])
  const selectedBar = histogram
    ? (curJump?.bar ?? barAt(histogram, at, barWidth(histogram, head?.since ?? 0, head?.until ?? 0)))
    : -1

  useHotkeys({ '/': () => inputRef.current?.focus() })
  useEffect(() => {
    if (!q) inputRef.current?.focus()
  }, [q])

  // Nothing matched: look for look-alike values over the whole window (05.3).
  const empty = !loading && !refreshing && !res.isError && found.length === 0
  const similar = useSimilarValues(text || splitQuery(q).text, search.source, Date.now() - retentionMs, empty)

  const rangeLabel = search.from ? 'this range' : `the last ${search.range}`
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 px-8 pt-6 pb-4 max-md:gap-3 max-md:px-4 max-md:pt-4">
      <header className="flex items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1.5">
          <h1 className="font-semibold text-xl tracking-tight">Search</h1>
          <p className="text-muted-foreground">
            {coverage
              ? 'Search recent and retained logs and traces. Missing history is shown explicitly.'
              : 'Search stored events. Sampled-out and expired events are not included.'}
          </p>
        </div>
        {/* 05.9: a search that includes muted events says so in its link. */}
        {search.muted === 'include' && <SharePill mark="muted=include" />}
      </header>

      <div className="flex items-center gap-2 max-md:flex-wrap">
        <Select
          value={search.source ?? ALL}
          onValueChange={(v) =>
            navigate({ search: (s) => ({ ...s, source: v === ALL ? undefined : String(v), at: undefined }) })
          }
        >
          <SelectTrigger
            aria-label="Source"
            className="h-9 w-[168px] rounded-[11px] bg-surface font-medium text-small hover:bg-hover max-md:flex-1"
          >
            <SelectValue>{(v: string) => (v === ALL ? 'All sources' : v)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All sources</SelectItem>
            {sources.map((s) => (
              <SelectItem key={s.name} value={s.name}>
                {s.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <QueryInput
          chips={chips}
          text={text}
          onText={setText}
          onRemoveChip={removeChip}
          onSubmit={submit}
          inputRef={inputRef}
        />
        <TimeRange
          range={search.range}
          from={search.from}
          to={search.to}
          retentionMs={retentionMs}
          onRange={(range) =>
            navigate({ search: (s) => ({ ...s, range, from: undefined, to: undefined, at: undefined }) })
          }
          onCustom={(from, to) => navigate({ search: (s) => ({ ...s, from, to, at: undefined }) })}
          q={q}
          source={search.source}
        />
        <Button className="h-8 text-small" onClick={submit}>
          Search
          <Kbd className="bg-black/12 text-primary-foreground">
            <CornerDownLeftIcon />
          </Kbd>
        </Button>
      </div>

      {coverage && !loading && (
        <HistoryPanel
          coverage={coverage}
          localWindowMs={retentionMs}
          job={history.job}
          starting={history.starting}
          error={history.error}
          onStart={history.start}
          onCancel={history.cancel}
        />
      )}

      <div className="flex items-center gap-3 max-md:flex-wrap max-md:gap-2">
        <p className="font-mono text-muted-foreground text-xs max-md:basis-full" aria-live="polite">
          <span className="font-medium font-sans text-foreground text-sm">
            {loading || refreshing
              ? 'Searching…'
              : search.view === 'flows'
                ? `${fmtCount(total)} ${total === 1 ? 'event' : 'events'}${lines.length ? ` in ${flows}${res.hasNextPage ? '+' : ''} ${flows === 1 ? 'flow' : 'flows'}` : ''}${included ? ` · ${fmtCount(total - muted)} + ${fmtCount(muted)} muted` : ''}`
                : `${fmtCount(total)} ${total === 1 ? 'line' : 'lines'}`}
          </span>
          {refreshing && (
            <LoaderCircleIcon
              data-testid="search-refreshing"
              className="ml-2 inline size-3 animate-spin align-[-1px]"
              aria-label="Updating results"
            />
          )}
          {head &&
            !refreshing &&
            ` · ${head.until - head.since > 2 * 86_400_000 ? fmtDays(head.since, head.until) : `${fmtClock(head.since)}–${fmtClock(head.until)}`} · searched ${fmtCount(head.searched)} events in ${head.took_ms}ms`}
        </p>
        {at != null && (
          <span className="flex h-[22px] items-center gap-1.5 rounded-full bg-brand-tint pr-1.5 pl-2 font-mono text-brand text-xs">
            {search.order === 'newest' ? `from ${fmtClock(at)} back` : `from ${fmtClock(at)} on`}
            <button
              type="button"
              aria-label="Show results from the whole range"
              title="Show results from the whole range"
              onClick={() => navigate({ search: (s) => ({ ...s, at: undefined }) })}
              className="text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3" />
            </button>
          </span>
        )}
        <span className="flex-1" />
        {coverage && <CoverageStatus coverage={coverage} job={history.job} localWindowMs={retentionMs} />}
        {/* 05.9: muted events stay out unless switched on here (or by the source / Settings). */}
        {muted > 0 && (
          <span className="flex items-center gap-2 text-muted-foreground text-xs">
            <Switch size="sm" checked={included} onCheckedChange={toggleMuted} aria-label="Show muted" />
            <span aria-hidden>Show muted</span>
          </span>
        )}
        {!empty && (
          <>
            <ToggleGroup
              aria-label="View"
              value={[search.view]}
              onValueChange={(v: string[]) =>
                v[0] && navigate({ search: (s) => ({ ...s, view: v[0] as 'flows' | 'lines' }), replace: true })
              }
              variant="outline"
              size="sm"
            >
              <ToggleGroupItem value="flows">Group by flow</ToggleGroupItem>
              <ToggleGroupItem value="lines">Events</ToggleGroupItem>
            </ToggleGroup>
            <Select
              value={search.order}
              onValueChange={(v) =>
                navigate({ search: (s) => ({ ...s, order: v as 'newest' | 'oldest', at: undefined }), replace: true })
              }
            >
              <SelectTrigger
                aria-label="Order"
                size="sm"
                className="w-[140px] rounded-[11px] bg-surface font-medium text-small hover:bg-hover"
              >
                <SelectValue>{(v: string) => (v === 'oldest' ? 'Oldest first' : 'Newest first')}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="newest">Newest first</SelectItem>
                <SelectItem value="oldest">Oldest first</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" onClick={() => setExporting(true)} disabled={!total || refreshing}>
              <FileDownIcon />
              Export
            </Button>
          </>
        )}
      </div>

      {head && histogram && total > 0 && (
        <div className={cn('transition-opacity', refreshing && at == null && 'opacity-55')}>
          <Histogram
            buckets={histogram}
            since={head.since}
            until={head.until}
            selected={selectedBar}
            onJump={onJump}
            unsearched={unsearched}
          />
        </div>
      )}

      {loading ? (
        <div className="min-h-0 flex-1 overflow-hidden" data-testid="search-loading">
          <ResultsSkeleton view={search.view} />
        </div>
      ) : res.isError ? (
        <p role="alert" className="rounded-lg bg-err-bg px-3.5 py-3 text-err-ink text-small">
          {res.error.message}
        </p>
      ) : outside && head ? (
        <OutsideHistory since={head.since} until={head.until} earliest={outsideEarliest} />
      ) : empty ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 pb-24">
          {/* soft · empty state (05.3): a faint dashed outline at radius 16, a white icon tile. */}
          <div className="flex w-[460px] max-w-full flex-col items-center gap-3 rounded-2xl border border-sunken border-dashed px-6 py-8 text-center">
            <span className="flex size-8 items-center justify-center rounded-lg bg-surface">
              <SearchIcon className="size-3.5 text-muted-foreground" />
            </span>
            <h2 className="font-semibold text-body">No events match in {rangeLabel}</h2>
            <p className="text-muted-foreground text-small leading-[18px]">
              Nothing in {search.source ?? 'any source'}
              {q ? <> contains “{q}”</> : ' in this range'}. Try the whole {fmtWindow(retentionMs)} window, all sources,
              or fewer words.
            </p>
            {(search.range !== '24h' || search.from || search.source) && (
              <Button
                size="sm"
                onClick={() =>
                  navigate({
                    search: (s) => ({
                      ...s,
                      range: '24h',
                      from: undefined,
                      to: undefined,
                      source: undefined,
                      at: undefined,
                    }),
                  })
                }
              >
                <ClockIcon />
                Search last {fmtWindow(retentionMs)}
              </Button>
            )}
          </div>
          {similar.data && similar.data.length > 0 && (
            <p className="flex flex-wrap items-center justify-center gap-3 text-muted-foreground text-small">
              Similar values seen:
              {similar.data.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setQ(joinQuery([...chips, c], ''))}
                  className="flex h-[22px] items-center gap-0.5 rounded-full px-1.5 font-mono text-foreground hover:bg-surface"
                >
                  <span className="text-syntax-key">{c.split(':')[0]}</span>
                  <span className="text-muted-foreground">:</span>
                  {c.split(':').slice(1).join(':')}
                  <XIcon className="ml-1 size-3 text-muted-foreground" aria-hidden />
                </button>
              ))}
            </p>
          )}
        </div>
      ) : (
        <>
          {muted > 0 && (
            <MutedNote
              count={included ? muted : hidden}
              shown={false}
              included={included}
              ruleCount={ruleCount}
              sources={mutedSources}
              onToggle={toggleMuted}
              source={search.source}
              className="-mt-2 flex items-center gap-2 font-mono text-muted-foreground text-xs"
            />
          )}
          <SearchResults
            lines={lines}
            view={search.view}
            words={words}
            matchKeys={matchKeys}
            hasMore={Boolean(res.hasNextPage) && !refreshing}
            remaining={Math.max(0, total - lines.length)}
            loadingMore={res.isFetchingNextPage}
            onMore={() => res.fetchNextPage()}
            onPick={addChip}
            summaries={summaries}
            mutedIds={mutedIds}
            mutedRule={(id) => {
              const r = ruleOf.get(id)
              return r ? ruleText(r) : undefined
            }}
            locationOf={locationOf}
            sectionNote={history.job?.state === 'retrieving' ? 'results so far' : undefined}
            refreshing={refreshing}
            jump={curJump}
            flash={flash}
          />
          <CoverageFootnote job={history.job} />
        </>
      )}

      <ExportDialog
        open={exporting}
        onOpenChange={setExporting}
        title="Export search results"
        description="Exports matching stored events. Use Export flow to include related events."
        params={params}
        muted={exportMuted}
        summary={
          <>
            <div className="flex min-h-7 items-center gap-3 py-1">
              <span className="w-24 shrink-0 font-mono text-muted-foreground text-xs">query</span>
              <span className="truncate font-mono text-xs">{q || '(everything)'}</span>
            </div>
            <div className="flex min-h-7 items-center gap-3 py-1">
              <span className="w-24 shrink-0 font-mono text-muted-foreground text-xs">sources</span>
              <span className="flex h-[18px] items-center rounded-full bg-track px-1.5 font-medium font-mono text-[11px] text-muted-foreground">
                {search.source ?? 'all sources'}
              </span>
            </div>
          </>
        }
      />
    </div>
  )
}
