import { getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { ClockIcon, FilterIcon, XIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { TOGGLE_PAUSE } from '@/components/command-palette'
import { ExportDialog } from '@/components/export-dialog'
import { MobileStream } from '@/components/mobile/mobile-stream'
import { useIsMobile } from '@/components/mobile/use-mobile'
import { ErrorRateBanner, GapBanner, SourceLostBanner } from '@/components/stream/connection-banner'
import { FilterBar, FilterChip } from '@/components/stream/filter-bar'
import { LogTable, type RowActions } from '@/components/stream/log-table'
import { MuteContext, type MuteCtx, MuteMenu, previewHits, useRowMute } from '@/components/stream/row-mute'
import { StreamFooter } from '@/components/stream/stream-footer'
import { StreamHistogram, withLive } from '@/components/stream/stream-histogram'
import { liveState, TopBar } from '@/components/stream/top-bar'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import type { LevelTally, LogLine } from '@/gen'
import { useHealth, useSources } from '@/lib/api'
import { readAppearance } from '@/lib/appearance'
import { useConnection } from '@/lib/connection'
import { fmtClock, fmtCount, fmtTime, fmtWindow } from '@/lib/format'
import { bufferCovers, fetchHistory, historyQuery, mergeHistory, type Span } from '@/lib/histogram-jump'
import { chipOf, isOn, type LevelChip, levelsFromParam, levelsToParam, toggleChip } from '@/lib/levels'
import { ruleText, useMuted } from '@/lib/mute'
import { joinQuery, splitQuery } from '@/lib/query'
import { rowParts } from '@/lib/row'
import { type RulerWant, useRulerHistory } from '@/lib/ruler-api'
import { useSessionLost } from '@/lib/session'
import { useSettings } from '@/lib/settings-api'
import { useStreamStats } from '@/lib/stream-api'
import { toast } from '@/lib/toast'
import { useDebounced } from '@/lib/use-debounced'
import { useHotkeys } from '@/lib/use-hotkeys'
import { useRates } from '@/lib/use-rates'
import { useStream } from '@/lib/use-stream'
import { useSeenOnVisit } from '@/lib/whats-new'
import { Welcome } from '@/routes/connect'

const route = getRouteApi('/')
const FIVE_MIN = 5 * 60_000

async function copyText(text: string, title: string, description?: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(title, description ? { description } : undefined)
  } catch {
    toast.error('Clipboard is not available here')
  }
}

/** The id key most rows show: what this source's flows are stitched by. */
function stitchedBy(lines: LogLine[]): string | null | undefined {
  if (!lines.length) return undefined
  const n = new Map<string, number>()
  for (const l of lines.slice(-500)) if (l.display_id) n.set(l.display_id.key, (n.get(l.display_id.key) ?? 0) + 1)
  let best: string | null = null
  let max = 0
  for (const [k, c] of n) if (c > max) [best, max] = [k, c]
  return best
}

/** Errors in the last 5 minutes against the window's usual share (design 03.4). */
function errorSpike(lines: LogLine[], stats: LevelTally | null, total: number) {
  const now = Date.now()
  const recent = lines.filter((l) => now - l.ts < FIVE_MIN)
  const errors = recent.filter((l) => l.level === 'error' || l.level === 'fatal')
  if (recent.length < 20 || errors.length < 10) return null
  const share = (errors.length / recent.length) * 100
  const usual = stats && total ? (stats.error / total) * 100 : 0
  if (share < 20 || share < usual * 3) return null
  const by = new Map<string, number>()
  for (const l of errors) {
    const p = rowParts(l)
    const label = [p.name ?? (p.path ? `${p.method} ${p.path}` : ''), p.event, p.outcome].filter(Boolean).join(' ')
    by.set(label, (by.get(label) ?? 0) + 1)
  }
  let top: { label: string; count: number } | null = null
  for (const [label, count] of by) if (!top || count > top.count) top = { label, count }
  return { share, usual, top }
}

export function StreamPage() {
  useSeenOnVisit('stream')
  const search = route.useSearch()
  const navigate = route.useNavigate()
  const go = useNavigate()
  const { data: sources } = useSources()
  const health = useHealth().data
  const rates = useRates(sources)
  const source = search.source ?? null
  const settings = useSettings().data
  const conn = useConnection()
  // A source's default level (a minimum) applies until the URL says otherwise (`all` = every level).
  const sourceDefault = settings?.sources[source ?? '']?.default_level ?? null
  const levels = useMemo(() => levelsFromParam(search.level, sourceDefault), [search.level, sourceDefault])
  const levelsCsv = levels.join(',')
  const setLevels = (next: LevelChip[]) =>
    navigate({ search: (s) => ({ ...s, level: levelsToParam(next, sourceDefault) }), replace: true })
  const [direction, setDirection] = useStreamDirection(settings?.general.stream_direction)
  const [wrap, setWrap] = useState(() => readAppearance().wrap)
  const mobile = useIsMobile()

  // Pick the first source when none is in the URL.
  useEffect(() => {
    if (!source && sources?.length) navigate({ search: (s) => ({ ...s, source: sources[0].name }), replace: true })
  }, [source, sources, navigate])

  // Chips are `key:value` filters; free text is typed and follows 250ms later.
  const { chips } = splitQuery(search.q ?? '')
  const [text, setText] = useState(() => splitQuery(search.q ?? '').text)
  const debounced = useDebounced(text, 250)
  const setQ = useCallback(
    (nextChips: string[], nextText: string) =>
      navigate({ search: (s) => ({ ...s, q: joinQuery(nextChips, nextText) || undefined }), replace: true }),
    [navigate],
  )
  useEffect(() => {
    const cur = splitQuery(search.q ?? '')
    if (cur.text !== debounced.trim()) setQ(cur.chips, debounced)
  }, [debounced, search.q, setQ])
  const addChip = (c: string) => {
    const key = c.replace(/^-/, '').split(':')[0]
    // One chip per key and sign: clicking another status replaces the old one.
    setQ(
      [...chips.filter((x) => x.replace(/^-/, '').split(':')[0] !== key || x.startsWith('-') !== c.startsWith('-')), c],
      text,
    )
  }
  const removeChip = (c: string) =>
    setQ(
      chips.filter((x) => x !== c),
      text,
    )
  const clearFilters = () => {
    setText('')
    navigate({ search: (s) => ({ ...s, q: undefined, level: levelsToParam([], sourceDefault) }), replace: true })
  }

  const {
    lines: received,
    settled,
    stale,
    state,
    dropped,
    retryNow,
    everConnected,
  } = useStream({ source, levels: levelsCsv, q: search.q })
  // Until the backlog for the current source + filters is in, the table is
  // loading: previous rows stay (dimmed) or skeletons show, never "no lines".
  const pending = Boolean(source) && !settled
  // Histogram jump: lines fetched from history for a minute the buffer no
  // longer (or never) held, shown above it until the stream returns to live.
  const [history, setHistory] = useState<{ key: string; lines: LogLine[]; truncated: boolean } | null>(null)
  const [jump, setJump] = useState<{ span: Span; n: number; ready: boolean } | null>(null)
  const [flash, setFlash] = useState<Span | null>(null)
  const filterKey = JSON.stringify([source, levelsCsv, search.q ?? ''])
  const historyLines = history && history.key === filterKey ? history.lines : null
  const all = useMemo(() => (historyLines ? mergeHistory(historyLines, received) : received), [historyLines, received])
  // Muted lines (06.3): hidden unless "show"; the count stays visible.
  const [showMuted, setShowMuted] = useState(false)
  const { visible: lines, muted } = useMuted(all, showMuted)
  // Row hover → Mute (03.15–03.23).
  const rowMute = useRowMute()
  const muteCtx = useMemo<MuteCtx>(
    () => ({
      owner: rowMute.owner,
      canGlobal: rowMute.canGlobal,
      stateOf: rowMute.stateOf,
      hiding: rowMute.hiding,
      previewing: rowMute.previewing,
      onMute: rowMute.onMute,
      onMenu: rowMute.onMenu,
    }),
    [
      rowMute.owner,
      rowMute.canGlobal,
      rowMute.stateOf,
      rowMute.hiding,
      rowMute.previewing,
      rowMute.onMute,
      rowMute.onMenu,
    ],
  )
  const settingsData = useSettings().data
  const ruleCounts = useMemo(() => {
    const own = source ? settingsData?.sources[source] : undefined
    const off = new Set((own?.muted_global_off ?? []).map((o) => o.id))
    return {
      source: (own?.muted ?? []).filter((r) => r.enabled).length,
      global: (settingsData?.muted_global ?? []).filter((r) => r.enabled && !off.has(r.id)).length,
    }
  }, [settingsData, source])
  const stats = useStreamStats(source, search.q)
  const [follow, setFollow] = useState(true)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [rowHover, setRowHover] = useState(false)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [unseen, setUnseen] = useState(0)
  const [scrolledUp, setScrolledUp] = useState(0)
  const [showOld, setShowOld] = useState(false)
  const filterRef = useRef<HTMLInputElement>(null)
  const [exporting, setExporting] = useState(false)

  // A new source starts fresh: nothing selected, following the live edge.
  const [shownSource, setShownSource] = useState(source)
  if (shownSource !== source) {
    setShownSource(source)
    setSelectedId(null)
    setExpandedId(null)
    setFollow(true)
    setShowOld(false)
    setHistory(null)
    setJump(null)
  }

  // "Pause stream" in ⌘K.
  useEffect(() => {
    const t = () => setFollow((f) => !f)
    window.addEventListener(TOGGLE_PAUSE, t)
    return () => window.removeEventListener(TOGGLE_PAUSE, t)
  }, [])

  // A short "back online" note after a drop, nothing on first connect.
  const wasDown = useRef(false)
  const unseenAtDrop = useRef(0)
  useEffect(() => {
    if (state === 'reconnecting') wasDown.current = true
    if (state === 'live' && wasDown.current) {
      wasDown.current = false
      toast.info(`${source ?? 'The stream'} reconnected`, {
        description: unseenAtDrop.current
          ? `${unseenAtDrop.current} buffered lines replayed in order.`
          : 'Lines that arrived meanwhile were replayed in order.',
      })
    }
  }, [state, source])
  useEffect(() => {
    unseenAtDrop.current = unseen
  }, [unseen])

  const selectedIndex = selectedId == null ? -1 : lines.findIndex((l) => l.id === selectedId)
  const selected = selectedIndex >= 0 ? lines[selectedIndex] : null
  const move = (by: number) => {
    if (!lines.length) return
    const from = selectedIndex >= 0 ? selectedIndex : by > 0 ? -1 : lines.length
    const next = Math.min(lines.length - 1, Math.max(0, from + by))
    setFollow(false)
    setSelectedId(lines[next].id)
    if (expandedId != null) setExpandedId(lines[next].id)
  }

  // Any line opens as a flow: by its id when it has one, else by itself (one node).
  const openFlow = useCallback(
    (l: LogLine) =>
      l.display_id
        ? go({ to: '/flow/$id', params: { id: l.display_id.value }, search: { line: l.id } })
        : go({ to: '/line/$lineId', params: { lineId: l.id } }),
    [go],
  )
  // Stream preview → Diagram (04.14): the line's card, wide, on its Diagram tab.
  const openDiagram = useCallback(
    (l: LogLine) => {
      if (!l.fields) return
      if (l.display_id)
        go({ to: '/flow/$id', params: { id: l.display_id.value }, search: { line: l.id, card: 'diagram' } })
      else go({ to: '/line/$lineId', params: { lineId: l.id }, search: { card: 'diagram' } })
    },
    [go],
  )

  const actionsRef = useRef<RowActions | null>(null)
  actionsRef.current = {
    onSelect: (l) => {
      setFollow(false)
      setSelectedId(l.id)
      setExpandedId((e) => (e === l.id ? null : l.id))
    },
    onOpenFlow: openFlow,
    onOpenDiagram: openDiagram,
    onCopy: (l) =>
      copyText(
        l.fields ? JSON.stringify(l.fields, null, 2) : JSON.stringify({ raw: l.raw }),
        'Line copied as JSON',
        `${l.fields ? `${Object.keys(l.fields).length} fields · ` : ''}1 line`,
      ),
    onFilter: addChip,
  }
  // Stable identity so memoized rows don't re-render on every frame.
  const actions = useMemo<RowActions>(
    () => ({
      onSelect: (l) => actionsRef.current?.onSelect(l),
      onOpenFlow: (l) => actionsRef.current?.onOpenFlow(l),
      onOpenDiagram: (l) => actionsRef.current?.onOpenDiagram(l),
      onCopy: (l) => actionsRef.current?.onCopy(l),
      onFilter: (c) => actionsRef.current?.onFilter(c),
    }),
    [],
  )

  // Counts: the server's 24h window, plus what streamed in after that snapshot.
  const snap = stats.data
  // Counts kept from the previous filters while the new ones load (placeholder
  // data) must not read as "0 of N match" for the new filters.
  const countsFresh = !stats.isPlaceholderData && !pending
  const liveAfter = useMemo(() => (snap ? lines.filter((l) => l.ts > snap.until) : []), [lines, snap])
  const tally: LevelTally | null = useMemo(() => {
    if (!snap) return null
    const t = { ...snap.levels }
    // Lines that streamed in after the snapshot aren't checked against `q` here,
    // so with a query they stay out of both the tally and the total.
    for (const l of search.q ? [] : liveAfter) {
      const c = chipOf(l.level)
      if (c) t[c]++
      else t.none++
    }
    return t
  }, [snap, liveAfter, search.q])
  const total = (snap?.total ?? 0) + (search.q ? 0 : liveAfter.length)
  const matched = tally
    ? Math.min(
        total,
        (['debug', 'info', 'warn', 'error'] as const).reduce((n, c) => n + (isOn(levels, c) ? tally[c] : 0), 0) +
          (levels.length === 0 ? tally.none : 0),
      )
    : null
  const buckets = useMemo(
    () => (snap ? withLive(snap.histogram, snap.hist_since, snap.hist_width, snap.until, liveAfter) : []),
    [snap, liveAfter],
  )
  // The ruler past the last hour: the searchable window, fetched as it's zoomed or panned there.
  const [rulerWant, setRulerWant] = useState<RulerWant | null>(null)
  const rulerHistory = useRulerHistory({
    source,
    q: search.q,
    reach: snap?.since ?? 0,
    edge: snap ? snap.hist_since + snap.histogram.length * snap.hist_width : 0,
    want: snap ? rulerWant : null,
  })

  // 01.5: the session ended; the stream holds what it has until sign-in.
  const expired = useSessionLost()
  const [resizingCol, setResizingCol] = useState<{ label: string; width: number } | null>(null)
  // 03.6: "correlated by …" stays when a filter leaves no rows.
  const stitchedRef = useRef<{ source: string | null; key: string | null | undefined }>({ source, key: undefined })
  if (stitchedRef.current.source !== source) stitchedRef.current = { source, key: undefined }
  if (lines.length) stitchedRef.current.key = stitchedBy(lines)
  const lastStitched = stitchedRef.current.key
  const [heldAt, setHeldAt] = useState<number | null>(null)
  if (expired && heldAt == null) setHeldAt(Date.now())
  if (!expired && heldAt != null) setHeldAt(null)
  const live = expired ? 'paused' : liveState(state, !follow, everConnected)
  const filtered = levels.length > 0 || Boolean(search.q)
  const windowLabel = fmtWindow(health?.retention_ms ?? 86_400_000)
  const info = sources?.find((s) => s.name === source)
  const rate = source ? (rates[source] ?? null) : null
  const matchRate = useMemo(() => {
    if (!filtered) return null
    const recent = lines.filter((l) => Date.now() - l.ts < 30_000).length
    return recent / 30
  }, [filtered, lines])

  // Docker source whose log stream dropped while the server is fine (03.7).
  const sourceLost =
    info?.kind === 'docker' && (health?.docker.state === 'connecting' || health?.docker.state === 'unavailable')
  const offline = live === 'offline' || sourceLost
  // Healthy but nothing for 5 minutes (08.5).
  const newest = lines.length ? lines[lines.length - 1].ts : (info?.last_ts ?? null)
  const quiet = live === 'live' && settled && !filtered && !showOld && newest != null && Date.now() - newest > FIVE_MIN
  const spike = !filtered && live !== 'offline' ? errorSpike(lines, tally, total) : null
  const shown = quiet ? [] : lines

  useHotkeys({
    '/': () => filterRef.current?.focus(),
    j: () => move(direction === 'top' ? -1 : 1),
    k: () => move(direction === 'top' ? 1 : -1),
    space: () => {
      // A selected row opens/closes its preview; otherwise space pauses.
      if (selected) setExpandedId((e) => (e === selected.id ? null : selected.id))
      else if (state === 'live') setFollow((f) => !f)
    },
    g: (e) => {
      if (e.shiftKey || e.key === 'G') {
        setFollow(true)
        setSelectedId(null)
        setExpandedId(null)
      }
    },
    // Esc closes an open row and leaves focus on it; a second Esc clears the selection (03.5).
    escape: () => {
      if (expandedId != null) setExpandedId(null)
      else setSelectedId(null)
    },
    // Enter opens the row under the cursor; Enter again opens its flow (03.5).
    enter: () => {
      if (!selected) return
      if (expandedId !== selected.id) setExpandedId(selected.id)
      else openFlow(selected)
    },
    // M mute (default option, this source) · ⇧M the menu · C copy (03.19).
    m: (e) => {
      if (!selected) return
      if (!e.shiftKey) return rowMute.onMute(selected)
      const anchor =
        document.querySelector(`[data-line-id="${selected.id}"] [data-mute-caret]`) ??
        document.querySelector(`[data-line-id="${selected.id}"]`)
      if (anchor) rowMute.onMenu(selected, anchor)
    },
    c: () => selected && actions.onCopy(selected),
    ...(rowMute.canUndo ? { 'mod+z': () => rowMute.undo() } : {}),
    d: () => selected && openDiagram(selected),
    e: () => setLevels(['error']),
    x: clearFilters,
    '1': () => setLevels(toggleChip(levels, 'debug')),
    '2': () => setLevels(toggleChip(levels, 'info')),
    '3': () => setLevels(toggleChip(levels, 'warn')),
    '4': () => setLevels(toggleChip(levels, 'error')),
  })

  const filterWords = [
    levels.length > 0 && levels.join(', '),
    ...chips.map((c) => c.replace(/^(-?[^:]+):>=/, '$1 ≥').replace(/^(-?[^:]+):<=/, '$1 ≤')),
    splitQuery(search.q ?? '').text && `“${splitQuery(search.q ?? '').text}”`,
  ].filter(Boolean)
  const footer = (() => {
    if (rowMute.previewing) {
      const pv = rowMute.previewing
      const onScreen = lines.filter((l) => previewHits(pv, l)).length
      return `preview · ${pv.total != null ? `${fmtCount(pv.total)} lines in 24h match ` : ''}${ruleText(pv.rule)}${pv.source ? ` on ${pv.source}` : ' on every source'} · ${fmtCount(onScreen)} on screen highlighted`
    }
    if (resizingCol) return `resizing ${resizingCol.label} · ${resizingCol.width} px · release to save column width`
    if (expired) return `paused · session expired · ${fmtCount(lines.length)} lines kept on screen`
    if (conn.down)
      return `disconnected · showing ${fmtCount(lines.length)} lines received before ${conn.since ? fmtTime(conn.since).slice(0, 8) : 'the drop'}`
    if (live === 'connecting') return 'loading recent lines · then streaming live'
    if (pending) return filtered ? 'loading matching lines · then streaming live' : 'loading recent lines'
    if (offline) return `offline · showing the last ${fmtCount(lines.length)} lines`
    if (jump && !jump.ready) return `paused · loading ${fmtClock(jump.span.from)} from history…`
    if (live === 'paused' && jump)
      return `paused · at ${fmtClock(jump.span.from)}${history?.truncated ? ` · first ${fmtCount(history.lines.length)} lines from then, more before the live buffer` : ''} · ${fmtCount(unseen)} new lines buffered`
    if (live === 'paused')
      return `paused · ${scrolledUp ? `scrolled ${fmtCount(scrolledUp)} ${scrolledUp === 1 ? 'line' : 'lines'} up · ` : ''}${fmtCount(unseen)} new lines buffered`
    if (filtered && countsFresh && matched === 0) return `filtered · 0 of ${fmtCount(total)} lines · still listening`
    if (filtered) return `filtered · ${filterWords.join(' · ')}`
    if (quiet) return `listening · 0 lines in 5 min`
    if (spike) {
      const errs = lines.filter((l) => (l.level === 'error' || l.level === 'fatal') && Date.now() - l.ts < 15 * 60_000)
      return `streaming · ${fmtCount(errs.length)} errors in the last 15 min`
    }
    return `streaming · newest at ${direction} · ${fmtCount(total)} ${total === 1 ? 'event' : 'events'} · last ${windowLabel}`
  })()

  const onUnseen = useCallback((u: number, up: number) => {
    setUnseen(u)
    setScrolledUp(up)
  }, [])

  // Back to live (pill, G, the top bar, scrolling to the edge) drops the
  // jump: history rows, the marked bar and the tint.
  useEffect(() => {
    if (!follow) return
    // A jump still loading must not land after this.
    jumpSeq.current++
    jumpAbort.current?.abort()
    setHistory(null)
    setJump(null)
    setFlash(null)
    setViewMin(null)
  }, [follow])
  // Filters changed: history fetched for the old ones no longer applies.
  const [jumpFilters, setJumpFilters] = useState(filterKey)
  if (jumpFilters !== filterKey) {
    setJumpFilters(filterKey)
    setJump(null)
    setFlash(null)
  }
  // Ruler ↔ table: dragging the lens scrolls the table; scrolling the paused table moves the lens.
  const [scrub, setScrub] = useState<Span | null>(null)
  const [viewMin, setViewMin] = useState<number | null>(null)
  const onScrub = (span: Span | null) => {
    if (span) setFollow(false)
    // The lens is driven by the drag now; the table reports again once it lands.
    setViewMin(null)
    setScrub(span)
  }
  const onViewTs = (ts: number) => {
    const since = snap?.hist_since
    const w = snap?.hist_width ?? 60_000
    const m = since != null ? since + Math.floor((ts - since) / w) * w : Math.floor(ts / w) * w
    setViewMin((prev) => (prev === m ? prev : m))
  }
  const jumpSeq = useRef(0)
  const jumpAbort = useRef<AbortController | null>(null)
  useEffect(() => () => jumpAbort.current?.abort(), [])
  /** Histogram bar → that minute: pause, load it if needed, scroll, tint. */
  const jumpTo = (span: Span) => {
    if (!source) return
    const n = ++jumpSeq.current
    // A new jump owns the lens until the table is scrolled again.
    setViewMin(null)
    setFollow(false)
    setSelectedId(null)
    setExpandedId(null)
    jumpAbort.current?.abort()
    const have = historyLines ? mergeHistory(historyLines, received) : received
    if (bufferCovers(have, span)) {
      setJump({ span, n, ready: true })
      return
    }
    setJump({ span, n, ready: false })
    const ctl = new AbortController()
    jumpAbort.current = ctl
    // Up to the oldest line held, so history and buffer meet without a gap
    // when the minute is close; the server's page cap bounds the rest.
    const oldest = have.length ? Math.min(...have.slice(0, 50).map((l) => l.ts)) : Date.now()
    const key = filterKey
    fetchHistory(
      historyQuery({ source, levels: levelsCsv, q: search.q, span, until: Math.min(oldest, Date.now()) }),
      ctl.signal,
    )
      .then((res) => {
        if (jumpSeq.current !== n) return
        setHistory({ key, lines: res.lines, truncated: res.next_cursor != null })
        setJump({ span, n, ready: true })
      })
      .catch((e: unknown) => {
        if (ctl.signal.aborted || jumpSeq.current !== n) return
        setJump(null)
        toast.error(`Couldn't load ${fmtClock(span.from)}`, {
          description: e instanceof Error ? e.message : undefined,
        })
      })
  }
  // Tint the minute's rows for a moment once they are on screen.
  const readyJump = jump?.ready ? jump : null
  useEffect(() => {
    if (!readyJump) return
    setFlash(readyJump.span)
    const t = setTimeout(() => setFlash(null), 1600)
    return () => clearTimeout(t)
  }, [readyJump])

  // First run: nothing has sent a line yet.
  if (sources?.length === 0 && !source) return <Welcome />
  const sourceName = info?.display_name ?? source ?? ''
  // Phone (10.1): the compact header and two-line cards; tapping opens the flow.
  if (mobile)
    return (
      <MobileStream
        name={source ?? ''}
        sources={sources ?? []}
        onSource={(name) => navigate({ search: (s) => ({ ...s, source: name }) })}
        state={sourceLost && live === 'live' ? 'offline' : live}
        rate={conn.down ? null : rate}
        levels={levels}
        filters={chips.length + (text.trim() ? 1 : 0)}
        buckets={buckets}
        lines={shown}
        follow={follow}
        onFollow={setFollow}
        direction={direction}
        onOpen={openFlow}
        empty={
          <span className="text-muted-foreground">
            {quiet
              ? `${sourceName} has been quiet for 5 minutes.`
              : filtered
                ? 'No lines match these filters.'
                : 'No lines yet. New lines appear here as they arrive.'}
          </span>
        }
      />
    )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TopBar
        source={info}
        name={source}
        state={sourceLost && live === 'live' ? 'offline' : live}
        rate={conn.down ? null : rate}
        matchRate={matchRate}
        buffered={unseen}
        heldAt={heldAt}
        stitchedBy={lastStitched}
        offlineReason={conn.down ? 'server unreachable' : 'reconnecting'}
        onTogglePause={() => setFollow((f) => !f)}
        onPickerOpen={setPickerOpen}
        onExport={source ? () => setExporting(true) : undefined}
      />
      {/* 03.7: full width under the top bar. */}
      {sourceLost && source && (
        <SourceLostBanner source={sourceName} lastTs={newest} docker={health?.docker} onRetry={retryNow} />
      )}
      <FilterBar
        chips={chips}
        text={text}
        onText={setText}
        onRemoveChip={removeChip}
        onSubmitChip={addChip}
        levels={levels}
        onToggleLevel={(l) => setLevels(toggleChip(levels, l))}
        counts={tally}
        inputRef={filterRef}
        direction={direction}
        onDirection={setDirection}
        wrap={wrap}
        onWrap={setWrap}
      />
      {dropped > 0 && <GapBanner dropped={dropped} />}
      <StreamHistogram
        buckets={buckets}
        since={snap?.hist_since ?? Date.now() - 3_600_000}
        width={snap?.hist_width ?? 60_000}
        levels={levels}
        loading={!snap}
        dim={offline || conn.down}
        paused={live === 'paused'}
        lastLine={newest}
        selected={jump?.span.from ?? null}
        onJump={source ? jumpTo : undefined}
        onLive={() => setFollow(true)}
        onScrub={source ? onScrub : undefined}
        viewing={follow ? null : viewMin}
        reach={snap?.since}
        history={source ? rulerHistory : undefined}
        onWant={setRulerWant}
      />
      <MuteMenu api={rowMute} />
      <div className="flex min-h-0 flex-1 gap-3 px-3">
        <MuteContext.Provider value={muteCtx}>
          <LogTable
            lines={shown}
            onResizing={setResizingCol}
            selectedId={selectedId}
            expandedId={expandedId}
            follow={follow}
            onFollow={setFollow}
            onRowHover={setRowHover}
            direction={direction}
            wrap={wrap}
            loading={live === 'connecting' || pending}
            refreshing={stale}
            // 03.7: a lost source keeps its rows readable; only an unreachable server dims them.
            dim={conn.down}
            actions={actions}
            onUnseen={onUnseen}
            jump={readyJump}
            scrub={scrub}
            onViewTs={onViewTs}
            flash={flash}
            banner={
              filtered && countsFresh && matched != null && matched > 0 ? (
                // log table · current, filtered state (03.3): a brand-tint bar at radius 10 above the rows.
                <div className="mb-0.5 flex h-9 shrink-0 items-center gap-2 rounded-row bg-brand-tint pr-2 pl-3.5 text-ui">
                  <span className="shrink-0 font-semibold text-foreground">
                    {fmtCount(matched)} of {fmtCount(total)} lines match
                  </span>
                  <span className="flex-1 truncate text-muted-foreground">· still streaming, matches appear live</span>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="flex h-[26px] shrink-0 items-center gap-1.5 rounded-full bg-surface px-2.5 font-medium text-foreground text-small outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/35 [&_svg]:size-[11px]"
                  >
                    <XIcon />
                    Clear filters
                  </button>
                </div>
              ) : spike ? (
                // 03.4: the error spike sits inside the sheet, under the column titles.
                <ErrorRateBanner
                  share={spike.share}
                  usual={spike.usual}
                  top={spike.top}
                  onErrorsOnly={() => setLevels(['error'])}
                  onGroup={() =>
                    go({
                      to: '/search',
                      search: { q: 'level:error', source: source ?? undefined, range: '15m', view: 'flows' },
                    })
                  }
                />
              ) : undefined
            }
            footer={
              <StreamFooter
                state={
                  conn.down || offline
                    ? 'offline'
                    : pending && live === 'live'
                      ? 'connecting'
                      : live === 'live' && filtered
                        ? 'filtered'
                        : quiet
                          ? 'quiet'
                          : live === 'live' && spike
                            ? 'errors'
                            : live
                }
                text={footer}
                hint={
                  pickerOpen ? (
                    'one source at a time'
                  ) : rowHover || selectedId != null ? (
                    <>
                      hover or J/K a row: <Kbd className="ml-1">M</Kbd> mute · <Kbd>C</Kbd> copy · <Kbd>↵</Kbd> open
                      flow
                    </>
                  ) : undefined
                }
                muted={
                  (muted > 0 || rowMute.canUndo) && source
                    ? {
                        rules: ruleCounts.source + ruleCounts.global,
                        count: muted,
                        shown: showMuted,
                        onToggle: () => setShowMuted((v) => !v),
                        undo: rowMute.canUndo,
                      }
                    : undefined
                }
              />
            }
            empty={
              !source ? (
                <span className="text-muted-foreground">Waiting for the first source…</span>
              ) : quiet ? (
                <QuietState
                  name={sourceName}
                  source={source ?? ''}
                  last={newest}
                  onShow={() => setShowOld(true)}
                  count={lines.length}
                />
              ) : filtered ? (
                <NoMatches
                  source={sourceName}
                  chips={chips}
                  levels={levels}
                  text={splitQuery(search.q ?? '').text}
                  window={windowLabel}
                  onClear={clearFilters}
                  onRemove={removeChip}
                />
              ) : (
                <span className="flex flex-col items-center gap-2 text-muted-foreground">
                  No lines yet. New lines appear here as they arrive.
                  <Link to="/guide" className="text-brand text-xs hover:underline">
                    New here? How quiet works and the agent prompt →
                  </Link>
                </span>
              )
            }
          />
        </MuteContext.Provider>
      </div>
      {source && exporting && (
        <ExportDialog
          open={exporting}
          onOpenChange={setExporting}
          title="Export events"
          description="Export stored events for this source, these filters and this time range."
          params={{
            source,
            levels: levelsCsv || undefined,
            q: search.q,
            since: lines[0]?.ts ?? Date.now() - 15 * 60_000,
            until: Date.now(),
          }}
          rangeNote="from the stream view"
          summary={
            <>
              <div className="flex min-h-7 items-center gap-3 py-1">
                <span className="w-24 shrink-0 font-mono text-muted-foreground text-xs">source</span>
                <span className="flex h-[18px] items-center rounded-full bg-track px-1.5 font-medium font-mono text-[11px] text-muted-foreground">
                  {sourceName}
                </span>
                <span className="font-mono text-muted-foreground text-xs">{info?.kind}</span>
              </div>
              <div className="flex min-h-7 flex-wrap items-center gap-1.5 py-1">
                <span className="w-24 shrink-0 font-mono text-muted-foreground text-xs">filters</span>
                {chips.map((c) => (
                  <FilterChip key={c} chip={c} />
                ))}
                {splitQuery(search.q ?? '').text && (
                  <span className="font-mono text-xs">“{splitQuery(search.q ?? '').text}”</span>
                )}
                <span className="font-mono text-muted-foreground text-xs">
                  {levels.length ? `level ${levels.join(', ')}` : chips.length ? '' : 'none · every level'}
                </span>
              </div>
            </>
          }
        />
      )}
    </div>
  )
}

/** Nothing matches the filters (design 03.6). */
function NoMatches({
  source,
  chips,
  levels,
  text,
  window,
  onClear,
  onRemove,
}: {
  source: string
  chips: string[]
  levels: LevelChip[]
  text: string
  window: string
  onClear: () => void
  onRemove: (c: string) => void
}) {
  const what = [
    ...chips.map((c) => c.replace(/^(-?[^:]+):/, '$1:')),
    text && `“${text}”`,
    levels.length && `level ${levels.join(' or ')}`,
  ]
    .filter(Boolean)
    .join(' and ')
  return (
    <div className="flex w-full max-w-lg flex-col items-center gap-4">
      <div className="flex w-full flex-col items-center gap-3 p-8 text-center">
        <span className="flex size-9 items-center justify-center rounded-lg bg-canvas dark:bg-sunken">
          <FilterIcon className="size-4 text-muted-foreground" />
        </span>
        <h2 className="font-semibold">No lines match</h2>
        <p className="text-muted-foreground">
          Nothing in {source} has {what || 'these filters'} in the last {window}. New matches will appear here live.
        </p>
        <Button size="sm" onClick={onClear}>
          <XIcon />
          Clear filters
        </Button>
      </div>
      {chips.length > 0 && (
        <p className="flex flex-wrap items-center justify-center gap-1.5 font-mono text-muted-foreground text-xs">
          Try:
          {chips.map((c) => (
            <span key={c} className="flex items-center">
              <FilterChip chip={c} onRemove={() => onRemove(c)} />
            </span>
          ))}
          <span className="whitespace-nowrap">or</span>
          <Link
            to="/search"
            search={{ q: [text, ...chips].filter(Boolean).join(' ') || undefined }}
            className="text-brand hover:underline"
          >
            search all sources
          </Link>
        </p>
      )}
    </div>
  )
}

/** Connected and healthy, just nothing new (design 08.5). */
function QuietState({
  name,
  source,
  last,
  count,
  onShow,
}: {
  name: string
  source: string
  last: number | null
  count: number
  onShow: () => void
}) {
  return (
    <div className="flex w-full flex-col items-center gap-4 p-6 pb-6 text-center">
      {/* soft · 08.5: a canvas card with a white icon tile; the listening line sits under it. */}
      <div className="flex w-[440px] max-w-full flex-col items-center gap-2.5 rounded-2xl bg-canvas px-7 py-8">
        <span className="flex size-9 items-center justify-center rounded-xl bg-surface">
          <ClockIcon className="size-4 text-muted-foreground" />
        </span>
        <h2 className="font-semibold text-[15px] leading-5">{name} is quiet</h2>
        <p className="text-[13px] text-muted-foreground leading-[19px]">
          No lines in the last 5 min. The connection is healthy, so new lines will stream in the moment they are
          written.
        </p>
      </div>
      <p className="flex flex-wrap items-center justify-center gap-2 text-[13px] text-muted-foreground">
        <span className="size-1.5 shrink-0 rounded-full bg-status-ok shadow-[0_0_0_3px_color-mix(in_oklab,var(--status-ok)_22%,transparent)]" />
        <span>
          still listening{last ? ` · last line ${fmtTime(last).slice(0, 8)}` : ''}
          {count > 0 && (
            <>
              {' '}
              <button type="button" onClick={onShow} className="font-medium text-brand hover:underline">
                · show the last {fmtCount(count)} {count === 1 ? 'line' : 'lines'}
              </button>
            </>
          )}
        </span>
      </p>
      <Link to="/guide" search={{ tab: 'verify', source }} className="text-brand text-xs hover:underline">
        Check {name}'s logs against the canonical line →
      </Link>
    </div>
  )
}

const DIRECTION_KEY = 'quiet.stream-direction'

/** The instance default (Settings → General), unless this browser flipped it. */
function useStreamDirection(instance: 'bottom' | 'top' | undefined) {
  const [mine, setMine] = useState<'bottom' | 'top' | null>(() => {
    try {
      const v = localStorage.getItem(DIRECTION_KEY)
      return v === 'top' || v === 'bottom' ? v : null
    } catch {
      return null
    }
  })
  const set = (d: 'bottom' | 'top') => {
    setMine(d)
    try {
      localStorage.setItem(DIRECTION_KEY, d)
    } catch {}
  }
  return [mine ?? instance ?? 'bottom', set] as const
}
