import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDownIcon, ArrowUpIcon, LoaderCircleIcon } from 'lucide-react'
import {
  type CSSProperties,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Skeleton } from 'skullet/react'
import { LevelBadge } from '@/components/level-badge'
import { MutedTag, previewHits, RowToolbar, useMuteCtx } from '@/components/stream/row-mute'
import { RowStory } from '@/components/stream/row-story'
import { Kbd } from '@/components/ui/kbd'
import type { LogLine } from '@/gen'
import { DENSITY_ROW, readAppearance } from '@/lib/appearance'
import { fmtDuration } from '@/lib/flow'
import { fmtCount, fmtRowTime } from '@/lib/format'
import { inSpan, jumpIndex, nearestIndex, type Span } from '@/lib/histogram-jump'
import { matchesMute } from '@/lib/mute'
import { chip, lineDuration, type RowParts, rowParts } from '@/lib/row'
import { sampleLines } from '@/lib/samples'
import { repeatKey } from '@/lib/story'
import { cn } from '@/lib/utils'

export { lineDuration }

export const ROW = 38
/**
 * soft · log table · current (03.1): time 88 · lvl 64 · request 260 · flow ·
 * result flex · id 112 · duration 112. Every fixed column is resizable
 * (`--col-*`); flow · result takes what is left.
 */
export const COLS =
  'grid grid-cols-[var(--col-time,88px)_var(--col-level,64px)_minmax(0,var(--col-request,260px))_minmax(0,1fr)_var(--col-id,112px)_var(--col-duration,112px)] items-center gap-3 px-3.5'

/** Every fixed column can be dragged; FLOW · RESULT takes what is left. */
export type ColKey = 'time' | 'level' | 'request' | 'id' | 'duration'
interface ColSpec {
  def: number
  min: number
  max: number
  key: string
}
/** Defaults, limits and where each width is remembered (resize review board). */
export const COL_SPEC: Record<ColKey, ColSpec> = {
  time: { def: 88, min: 64, max: 200, key: 'quiet.stream.col.time' },
  level: { def: 64, min: 44, max: 120, key: 'quiet.stream.col.level' },
  request: { def: 260, min: 140, max: 560, key: 'quiet.stream.col.request' },
  id: { def: 112, min: 64, max: 360, key: 'quiet.stream.col.id' },
  duration: { def: 112, min: 64, max: 220, key: 'quiet.stream.col.duration' },
}
export const REQUEST_COL = COL_SPEC.request
const COL_KEYS = Object.keys(COL_SPEC) as ColKey[]
const TONE: Record<RowParts['tone'], string> = {
  ok: 'text-ok-ink',
  warn: 'text-warn-ink',
  err: 'text-err-ink',
  muted: 'text-muted-foreground',
}
/** Slow lines draw a duration bar: full at 3 s (03.1). */
const BAR_FULL_MS = 3000

export interface RowActions {
  onSelect: (l: LogLine) => void
  onOpenFlow: (l: LogLine) => void
  /** The line's card on its Diagram tab, wide (04.14, `D`). */
  onOpenDiagram: (l: LogLine) => void
  onCopy: (l: LogLine) => void
  /** Add a `key:value` chip to the stream filter. */
  onFilter: (chip: string) => void
}

/** A value you can click to filter by it (the design's "click any value in a row"). */
function Pick({
  k,
  v,
  onFilter,
  className,
  children,
}: {
  k: string | undefined
  v: unknown
  onFilter: (c: string) => void
  className?: string
  children: ReactNode
}) {
  if (!k) return <span className={className}>{children}</span>
  return (
    <button
      type="button"
      tabIndex={-1}
      title={`Filter ${chip(k, v)}`}
      onClick={(e) => {
        e.stopPropagation()
        onFilter(chip(k, v))
      }}
      className={cn('cursor-pointer truncate text-left hover:underline hover:decoration-dotted', className)}
    >
      {children}
    </button>
  )
}

/** `/api/v1/health?probe=1`: the query string reads muted after the path (03.15). */
export function PathText({ path }: { path: string }) {
  const q = path.indexOf('?')
  if (q < 0) return <>{path}</>
  return (
    <>
      {path.slice(0, q)}
      <span className="text-muted-foreground">{path.slice(q)}</span>
    </>
  )
}

const LogRow = memo(function LogRow({
  line,
  selected,
  expanded,
  actions,
  wrap,
  flash = false,
  repeats = 1,
}: {
  line: LogLine
  selected: boolean
  expanded: boolean
  actions: RowActions
  wrap: boolean
  /** In the histogram minute just jumped to: briefly tinted. */
  flash?: boolean
  /** Identical lines folded into this row (DS expanded row · keyboard & behaviour). */
  repeats?: number
}) {
  const bad = line.level === 'error' || line.level === 'fatal'
  /** Debug and trace rows step back (03.2): muted event and status, faint id. */
  const low = line.level === 'debug' || line.level === 'trace'
  const dur = lineDuration(line)
  const p = useMemo(() => rowParts(line), [line])
  const f = line.fields ?? {}
  const slow = dur != null && dur >= 1000
  // Muted lines show only with Show muted: dimmed and tagged (03.18); rows a
  // new rule matches fade while it is saved (03.17).
  const mute = useMuteCtx()
  const mutedBy = mute?.stateOf(line).mutedBy
  const hiding = mute?.hiding != null && !mutedBy && matchesMute(line, mute.hiding)
  const previewed = !mutedBy && !hiding && previewHits(mute?.previewing, line)
  return (
    // biome-ignore lint/a11y/useSemanticElements: virtualised div grid; a <tr> cannot be absolutely positioned
    <div
      data-line-id={line.id}
      aria-selected={selected}
      data-flash={flash || undefined}
      data-muted={mutedBy ? true : undefined}
      data-hiding={hiding || undefined}
      data-previewed={previewed || undefined}
      role="row"
      tabIndex={-1}
      onClick={() => actions.onSelect(line)}
      onKeyDown={undefined}
      className={cn(
        COLS,
        // Rows are 38px at radius 10, 2px apart, set apart by tone: no rules, no rails.
        'group/row relative w-full cursor-default rounded-row text-ui outline-none hover:bg-row-hover',
        wrap ? 'min-h-(--row-h) py-1.5' : 'h-(--row-h)',
        bad && 'bg-row-error hover:bg-row-error',
        selected && 'bg-row-selected hover:bg-row-selected',
        flash && !selected && 'bg-brand-tint',
        expanded && !bad && !selected && 'bg-hover hover:bg-hover',
        mutedBy && 'text-muted-foreground [&>*:not(:last-child)]:opacity-50',
        hiding && 'opacity-35 transition-opacity duration-150',
        previewed && 'bg-warn-tint',
      )}
    >
      <span className="flex items-center gap-1.5 text-muted-foreground tabular-nums">
        {fmtRowTime(line.ts)}
        {repeats > 1 && (
          <span
            title={`${repeats} identical lines in a row`}
            className="rounded-full bg-track px-1.5 font-mono text-[11px] text-ink-2 leading-4"
          >
            +{repeats - 1}
          </span>
        )}
      </span>
      <span>
        <LevelBadge level={line.level} row />
      </span>
      <span className={cn('flex min-w-0 gap-1.5 font-mono text-ink-2', !wrap && 'truncate')}>
        {p.path ? (
          <>
            <span className="shrink-0 text-muted-foreground">{p.method}</span>
            <Pick k="path" v={f.path ?? p.path} onFilter={actions.onFilter} className="min-w-0">
              <PathText path={p.path} />
            </Pick>
          </>
        ) : p.name ? (
          <Pick k={'queue' in f ? 'queue' : undefined} v={p.name} onFilter={actions.onFilter} className="min-w-0">
            {p.name}
          </Pick>
        ) : (
          <span className="text-muted-foreground/50">—</span>
        )}
      </span>
      <span className={cn('flex min-w-0 items-baseline gap-2 font-mono', wrap ? 'flex-wrap break-all' : 'truncate')}>
        <span
          className={cn(
            'font-medium text-foreground',
            // The flow name stays readable; the extras after it clip first.
            !wrap && 'max-w-[50%] shrink-0 truncate',
            !line.fields && 'font-normal text-ink-2',
            low && 'font-normal text-muted-foreground',
          )}
        >
          {p.event}
        </span>
        {p.outcome != null && (
          <>
            <span className="shrink-0 font-sans text-faint">→</span>
            <Pick
              k={p.outcomeKey}
              v={p.outcomeKey ? f[p.outcomeKey] : p.outcome}
              onFilter={actions.onFilter}
              className={cn('shrink-0 font-medium', low ? 'text-muted-foreground' : TONE[p.tone])}
            >
              {p.outcome}
            </Pick>
          </>
        )}
        {p.extra.length > 0 && (
          <span className={cn('flex min-w-0 items-baseline gap-2', !wrap && 'truncate')}>
            {p.extra.map((x, i) => (
              <span
                key={x}
                className={cn('shrink-0', i === 0 && p.extraTone ? TONE[p.extraTone] : 'text-muted-foreground')}
              >
                <span className="text-muted-foreground">·</span> {x}
              </span>
            ))}
          </span>
        )}
        {mutedBy && <MutedTag rule={mutedBy} />}
        {hiding && <span className="shrink-0 font-mono text-[10px] text-muted-foreground">hiding</span>}
      </span>
      <Pick
        k={line.display_id?.key}
        v={line.display_id?.value}
        onFilter={actions.onFilter}
        className={cn('font-mono text-small', low ? 'text-faint' : 'text-muted-foreground')}
      >
        {line.display_id?.value ?? ''}
      </Pick>
      <span className="flex items-center justify-end gap-2.5">
        {slow && dur != null && (
          <span aria-hidden className="h-1 w-11 shrink-0 rounded-full bg-track">
            <span
              className={cn('block h-1 rounded-full', bad ? 'bg-err' : 'bg-warn')}
              style={{ width: `${Math.min(1, dur / BAR_FULL_MS) * 100}%` }}
            />
          </span>
        )}
        <span
          className={cn(
            'w-13 shrink-0 text-right tabular-nums',
            bad
              ? 'font-medium text-err-ink'
              : line.level === 'warn' || slow
                ? 'font-medium text-warn-ink'
                : 'text-muted-foreground',
          )}
        >
          {dur == null ? '' : fmtDuration(dur)}
        </span>
      </span>
      {/* Hover / focus: Mute · Copy line · Open flow (03.15; replaces 03.5's cluster). */}
      <RowToolbar
        line={line}
        selected={selected}
        onCopy={() => actions.onCopy(line)}
        onOpenFlow={() => actions.onOpenFlow(line)}
      />
    </div>
  )
})

const clampCol = (w: number, c: ColSpec = REQUEST_COL) => Math.round(Math.min(c.max, Math.max(c.min, w)))

/** Every column's width, remembered in this browser. */
export function useColumnWidths(): [Record<ColKey, number>, (k: ColKey, w: number) => void] {
  const [w, setW] = useState<Record<ColKey, number>>(() => {
    const out = {} as Record<ColKey, number>
    for (const k of COL_KEYS) {
      const spec = COL_SPEC[k]
      try {
        const v = Number(localStorage.getItem(spec.key))
        out[k] = v ? clampCol(v, spec) : spec.def
      } catch {
        out[k] = spec.def
      }
    }
    return out
  })
  const set = useCallback((k: ColKey, next: number) => {
    const c = clampCol(next, COL_SPEC[k])
    setW((prev) => (prev[k] === c ? prev : { ...prev, [k]: c }))
    try {
      localStorage.setItem(COL_SPEC[k].key, String(c))
    } catch {
      // private mode: the width just isn't remembered
    }
  }, [])
  return [w, set]
}

/** Double-click to fit: the widest `METHOD /path` (or job name) among the rows, in 13px Geist Mono. */
export function fitWidth(rows: LogLine[]): number {
  let chars = 0
  for (const l of rows.slice(-500)) {
    const p = rowParts(l)
    const n = p.path ? `${p.method ?? ''}  ${p.path}`.length : (p.name ?? '').length
    if (n > chars) chars = n
  }
  return chars ? clampCol(chars * 7.9 + 12) : REQUEST_COL.def
}

/**
 * Drag handle on a column edge (resize review board): drag, ←/→ 16 px
 * (Shift 64), double-click or Enter to fit (or reset), Home resets. Columns
 * right of FLOW · RESULT carry it on their left edge, so dragging left widens them.
 */
function ColumnResize({
  label,
  spec,
  width,
  onWidth,
  onFit,
  onDrag,
  side = 'right',
}: {
  label: string
  spec: ColSpec
  width: number
  onWidth: (w: number) => void
  onFit?: () => void
  onDrag?: (el: HTMLElement | null) => void
  side?: 'left' | 'right'
}) {
  const dir = side === 'left' ? -1 : 1
  const fitOrReset = onFit ?? (() => onWidth(spec.def))
  const [drag, setDragState] = useState(false)
  const setDrag = (d: boolean, el: HTMLElement | null) => {
    setDragState(d)
    onDrag?.(d ? el : null)
  }
  const start = useRef<{ x: number; w: number } | null>(null)
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter; <hr> can't take pointer or key handlers
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuenow={width}
      aria-valuemin={spec.min}
      aria-valuemax={spec.max}
      tabIndex={0}
      data-dragging={drag || undefined}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { x: e.clientX, w: width }
        setDrag(true, e.currentTarget)
      }}
      onPointerMove={(e) => {
        if (start.current) onWidth(start.current.w + dir * (e.clientX - start.current.x))
      }}
      onPointerUp={() => {
        start.current = null
        setDrag(false, null)
      }}
      onDoubleClick={fitOrReset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 16
        if (e.key === 'ArrowLeft') onWidth(width - dir * step)
        else if (e.key === 'ArrowRight') onWidth(width + dir * step)
        else if (e.key === 'Enter') fitOrReset()
        else if (e.key === 'Home') onWidth(spec.def)
        else return
        e.preventDefault()
      }}
      className={cn(
        'group/resize absolute top-0 z-10 flex h-full w-2 cursor-col-resize touch-none justify-center outline-none',
        // Centred in the 12px gap between columns.
        side === 'right' ? '-right-2.5' : '-left-2.5',
      )}
    >
      <span
        className={cn(
          'h-full w-px bg-transparent group-hover/resize:bg-brand group-focus-visible/resize:bg-brand',
          drag && 'w-0.5 bg-brand',
        )}
      />
      <span
        role="tooltip"
        className={cn(
          'pointer-events-none absolute top-full left-1/2 mt-1 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-foreground px-2.5 py-1 font-mono text-[11px] text-background normal-case tracking-normal shadow-float',
          'group-hover/resize:block group-focus-visible/resize:block',
          drag && 'block',
        )}
      >
        {width} px · double-click to {onFit ? 'fit' : 'reset'}
      </span>
    </span>
  )
}

/** Over the dimmed rows of the previous filters while the new ones load. */
function Refreshing() {
  return (
    <span
      role="status"
      data-testid="table-refreshing"
      className="absolute top-11 right-3 z-10 flex h-control-xs items-center gap-1.5 rounded-full bg-popover px-2.5 text-muted-foreground text-small shadow-float"
    >
      <LoaderCircleIcon className="size-3 animate-spin" aria-hidden />
      Updating…
    </span>
  )
}

const SAMPLE_ROWS = sampleLines(40)
const NO_ACTIONS: RowActions = {
  onSelect: () => {},
  onOpenFlow: () => {},
  onOpenDiagram: () => {},
  onCopy: () => {},
  onFilter: () => {},
}

/**
 * Skeleton rows while the first backlog loads (design 08.4): real rows from
 * sample lines, in the same lanes, measured into bars by skullet. Not
 * virtualised; enough to fill a tall table, the scroller clips the rest.
 */
function SkeletonRows({ wrap }: { wrap: boolean }) {
  return (
    <div data-testid="skeleton-rows" className="h-full overflow-hidden">
      <Skeleton loading>
        {SAMPLE_ROWS.map((l) => (
          <div key={l.id} className="pb-0.5">
            <LogRow line={l} selected={false} expanded={false} actions={NO_ACTIONS} wrap={wrap} />
          </div>
        ))}
      </Skeleton>
    </div>
  )
}

/**
 * Newest at the bottom like a terminal tail (default), or at the top. Follows
 * the live edge until you scroll away from it (or pause); then a pill counts
 * what arrived since. Clicking a row (or `space` on the selected one) opens
 * its preview in place.
 */
export function LogTable({
  lines,
  selectedId,
  expandedId,
  follow,
  onFollow,
  onRowHover,
  empty,
  loading,
  refreshing = false,
  dim,
  wrap = false,
  direction = 'bottom',
  actions,
  onUnseen,
  jump = null,
  scrub = null,
  onViewTs,
  flash = null,
  banner,
  footer,
  onResizing,
}: {
  /** A row under the column titles (filtered: "98 of 1,284 lines match · Clear filters", 03.3). */
  banner?: ReactNode
  /** The status line at the bottom of the table card (03.x). */
  footer?: ReactNode
  /** The column being resized and its width, for the footer; `null` when done. */
  onResizing?: (r: { label: string; width: number } | null) => void
  /** Oldest first, as the stream keeps them. */
  lines: LogLine[]
  selectedId: number | null
  expandedId: number | null
  follow: boolean
  onFollow: (f: boolean) => void
  /** A row is under the pointer (the footer shows the row keys, 03.15). */
  onRowHover?: (hovering: boolean) => void
  /** Shown instead of rows when there are none. */
  empty: ReactNode
  /** No rows for the current filters yet: skeletons instead of `empty`. */
  loading?: boolean
  /** The rows belong to the previous filters; the new ones are loading. Dimmed, with a spinner. */
  refreshing?: boolean
  /** Rows faded (offline: what you see is not live). */
  dim?: boolean
  wrap?: boolean
  direction?: 'bottom' | 'top'
  actions: RowActions
  /** How many lines arrived since you stopped following, and how far up you are. */
  onUnseen?: (unseen: number, scrolledUp: number) => void
  /**
   * Histogram jump: put the first row of `span` (in display order) at the top.
   * A new `n` asks again; it waits until a row of the span is here.
   */
  jump?: { span: Span; n: number } | null
  /** Dragging the time ruler: keep this minute's first row at the top, live (rows already here). */
  scrub?: Span | null
  /** Paused and scrolled: the time of the top row in view, for the ruler's lens. */
  onViewTs?: (ts: number) => void
  /** Rows in this span are tinted (the minute just jumped to). */
  flash?: Span | null
}) {
  const ref = useRef<HTMLDivElement>(null)
  const lastSeen = useRef(0)
  const top = direction === 'top'
  // Identical repeats in a row fold into the first with a count (DS expanded row · keyboard & behaviour).
  const { rows, repeats } = useMemo(() => {
    const out: LogLine[] = []
    const counts = new Map<number, number>()
    let lastKey = ''
    for (const l of top ? [...lines].reverse() : lines) {
      const k = repeatKey(l)
      const head = out[out.length - 1]
      if (head && k === lastKey) counts.set(head.id, (counts.get(head.id) ?? 1) + 1)
      else {
        out.push(l)
        lastKey = k
      }
    }
    return { rows: out, repeats: counts }
  }, [lines, top])
  const [widths, setWidth] = useColumnWidths()
  // A worker source reads JOB, an API REQUEST, and a source with both (an API
  // that also runs its queue) REQUEST · JOB.
  const kindLabel = useMemo(() => {
    let job = 0
    let req = 0
    for (const l of lines.slice(-200)) {
      const p = rowParts(l)
      if (p.path) req++
      else if (p.name) job++
    }
    if (job > 0 && req > 0) return 'Request · job'
    return job > req ? 'Job' : 'Request'
  }, [lines])
  /** The column being dragged and its handle, for the full-height guide and the footer. */
  const [resizing, setResizing] = useState<{ key: ColKey; label: string; el: HTMLElement } | null>(null)
  const dragFor = (key: ColKey, label: string) => (el: HTMLElement | null) =>
    setResizing(el ? { key, label, el } : null)
  const resizingWidth = resizing ? widths[resizing.key] : null
  useEffect(() => {
    onResizing?.(resizing && resizingWidth != null ? { label: resizing.label, width: resizingWidth } : null)
  }, [resizing, resizingWidth, onResizing])
  const sheetRef = useRef<HTMLDivElement>(null)
  const [guideX, setGuideX] = useState<number | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure as the dragged width changes
  useLayoutEffect(() => {
    if (!resizing || !sheetRef.current) return setGuideX(null)
    const h = resizing.el.getBoundingClientRect()
    setGuideX(h.left + h.width / 2 - sheetRef.current.getBoundingClientRect().left)
  }, [resizing, resizingWidth])
  // Row density from Appearance (07.9): 32 / 28 / 24 px.
  const rowH = DENSITY_ROW[readAppearance().density]
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => ref.current,
    // +2: rows sit 2px apart.
    estimateSize: (i) => (rows[i]?.id === expandedId ? rowH + 420 : rowH + 2),
    overscan: 20,
    getItemKey: (i) => rows[i].id,
  })

  useLayoutEffect(() => {
    if (follow && rows.length) {
      if (top) v.scrollToIndex(0, { align: 'start' })
      else v.scrollToIndex(rows.length - 1, { align: 'end' })
    }
    if (follow) lastSeen.current = lines.length ? lines[lines.length - 1].id : 0
  }, [rows, lines, follow, top, v])

  // Histogram jump (once per request): the minute's first row at the top. The
  // scroll it causes must not read as "back at the live edge".
  const jumped = useRef(0)
  const quietUntil = useRef(0)
  useLayoutEffect(() => {
    if (!jump || jumped.current === jump.n || follow) return
    let i = jumpIndex(rows, jump.span)
    if (i < 0) i = nearestIndex(rows, jump.span)
    if (i < 0) return
    jumped.current = jump.n
    quietUntil.current = Date.now() + 400
    v.scrollToIndex(i, { align: 'start' })
  }, [jump, rows, follow, v])

  // Ruler drag: follow the lens minute by minute. Instant, it's direct manipulation.
  // Only when the lens moves: new lines arriving must not pull the table back to its minute.
  const scrubbed = useRef<Span | null>(null)
  useLayoutEffect(() => {
    if (!scrub) {
      scrubbed.current = null
      return
    }
    if (scrubbed.current && scrubbed.current.from === scrub.from && scrubbed.current.to === scrub.to) return
    let i = jumpIndex(rows, scrub)
    if (i < 0) i = nearestIndex(rows, scrub)
    if (i < 0) return
    scrubbed.current = scrub
    quietUntil.current = Date.now() + 400
    v.scrollToIndex(i, { align: 'start' })
  }, [scrub, rows, v])

  // Keep the keyboard selection on screen, once per move. Not on every new line: an open row
  // with all its fields is taller than the table, never fully in view, and would pull the
  // scroll back to itself each time a line arrives.
  const scrolledTo = useRef<number | null>(null)
  useEffect(() => {
    if (selectedId == null || follow) {
      scrolledTo.current = null
      return
    }
    if (scrolledTo.current === selectedId) return
    const i = rows.findIndex((l) => l.id === selectedId)
    if (i < 0) return
    scrolledTo.current = selectedId
    v.scrollToIndex(i, { align: 'auto' })
  }, [selectedId, rows, follow, v])

  const items = v.getVirtualItems()

  const unseen = useMemo(() => (follow ? 0 : lines.filter((l) => l.id > lastSeen.current).length), [lines, follow])
  const scrolledUp = useMemo(() => {
    if (follow || !items.length) return 0
    const edge = top ? items[0].index : rows.length - 1 - items[items.length - 1].index
    return Math.max(0, edge)
  }, [follow, items, rows.length, top])
  useEffect(() => onUnseen?.(unseen, scrolledUp), [unseen, scrolledUp, onUnseen])

  // Only the user resumes live by scrolling to the edge. Rows leaving the
  // list (a new mute rule, the ring dropping old lines) can land the view on
  // the edge too; that must not unpause (03.19: "Pause and scroll position
  // are untouched by mute").
  const userScrolled = useRef(0)
  const rowHover = useRef(onRowHover)
  rowHover.current = onRowHover
  // Listeners on the scroller itself (not JSX props: it is a plain scroll
  // container, not a control). User input marks a deliberate scroll; pointer
  // movement over rows drives the footer's row keys (03.15).
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let hovering = false
    const hover = (on: boolean) => {
      if (hovering === on) return
      hovering = on
      rowHover.current?.(on)
    }
    const mark = () => {
      userScrolled.current = Date.now()
    }
    const over = (e: Event) => hover((e.target as HTMLElement).closest('[data-line-id]') != null)
    const leave = () => hover(false)
    const user = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const
    for (const t of user) el.addEventListener(t, mark, { passive: true })
    el.addEventListener('mouseover', over)
    el.addEventListener('mouseleave', leave)
    return () => {
      for (const t of user) el.removeEventListener(t, mark)
      el.removeEventListener('mouseover', over)
      el.removeEventListener('mouseleave', leave)
    }
  }, [])
  const onScroll = () => {
    const el = ref.current
    if (!el) return
    // Paused: tell the ruler which minute the top row is in, so its lens follows the table.
    if (!follow && onViewTs) {
      // From the measurements, not the rendered range: that is a frame behind on a long scroll.
      const it = v.getVirtualItemForOffset(el.scrollTop)
      const row = it ? rows[it.index] : undefined
      if (row) onViewTs(row.ts)
    }
    if (Date.now() < quietUntil.current) return
    const atEdge = top ? el.scrollTop < ROW * 2 : el.scrollHeight - el.scrollTop - el.clientHeight < ROW * 2
    if (atEdge === follow) return
    if (atEdge && Date.now() - userScrolled.current > 1000) return
    onFollow(atEdge)
  }

  return (
    <section
      aria-label="Log lines"
      aria-busy={loading || refreshing || undefined}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      style={
        {
          '--col-time': `${widths.time}px`,
          '--col-level': `${widths.level}px`,
          '--col-request': `${widths.request}px`,
          '--col-id': `${widths.id}px`,
          '--col-duration': `${widths.duration}px`,
        } as CSSProperties
      }
    >
      {/* soft · log table · current: a white sheet at radius 16 with 6px padding; the footer sits under it. */}
      <div ref={sheetRef} className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-card p-1.5">
        <div className={cn(COLS, 'h-9 shrink-0 text-muted-foreground text-small')}>
          <span className="relative flex h-full items-center">
            <span aria-hidden>Time</span>
            <ColumnResize
              label="Time"
              spec={COL_SPEC.time}
              width={widths.time}
              onWidth={(w) => setWidth('time', w)}
              onDrag={dragFor('time', 'Time')}
            />
          </span>
          <span className="relative flex h-full items-center">
            <span aria-hidden>Lvl</span>
            <ColumnResize
              label="Lvl"
              spec={COL_SPEC.level}
              width={widths.level}
              onWidth={(w) => setWidth('level', w)}
              onDrag={dragFor('level', 'Lvl')}
            />
          </span>
          <span className="relative flex h-full items-center">
            <span aria-hidden>{kindLabel}</span>
            <ColumnResize
              label={kindLabel}
              spec={COL_SPEC.request}
              width={widths.request}
              onWidth={(w) => setWidth('request', w)}
              onFit={() => setWidth('request', fitWidth(rows))}
              onDrag={dragFor('request', kindLabel)}
            />
          </span>
          <span aria-hidden>Flow · result</span>
          <span className="relative flex h-full items-center">
            <span aria-hidden>Id</span>
            <ColumnResize
              side="left"
              label="Id"
              spec={COL_SPEC.id}
              width={widths.id}
              onWidth={(w) => setWidth('id', w)}
              onDrag={dragFor('id', 'Id')}
            />
          </span>
          <span className="relative flex h-full items-center justify-end">
            <span aria-hidden>Duration</span>
            <ColumnResize
              side="left"
              label="Duration"
              spec={COL_SPEC.duration}
              width={widths.duration}
              onWidth={(w) => setWidth('duration', w)}
              onDrag={dragFor('duration', 'Duration')}
            />
          </span>
        </div>
        {/* While dragging, the divider runs the full table height (03 resize review). */}
        {guideX != null && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-0 bottom-0 z-20 w-0.5 -translate-x-1/2 bg-brand"
            style={{ left: guideX }}
          />
        )}
        {banner}
        {refreshing && lines.length > 0 && <Refreshing />}
        <div
          ref={ref}
          onScroll={onScroll}
          className={cn(
            'relative min-h-0 flex-1 overflow-y-auto transition-opacity',
            (dim || refreshing) && 'opacity-55',
          )}
        >
          {(loading || refreshing) && lines.length === 0 ? (
            <SkeletonRows wrap={wrap} />
          ) : lines.length === 0 ? (
            <div className="flex h-full items-center justify-center p-6">{empty}</div>
          ) : null}
          {/* biome-ignore lint/a11y/useSemanticElements: virtualised div grid, not a <tbody> */}
          <div role="rowgroup" style={{ height: v.getTotalSize(), position: 'relative' }}>
            {items.map((item) => {
              const l = rows[item.index]
              return (
                <div
                  key={l.id}
                  data-index={item.index}
                  ref={v.measureElement}
                  className="absolute inset-x-0 top-0 pb-0.5"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  {/* 03.5: the open row and its story share one pale well at radius 11. */}
                  <div className={cn(l.id === expandedId && 'rounded-lg bg-hover')}>
                    <LogRow
                      line={l}
                      selected={l.id === selectedId}
                      expanded={l.id === expandedId}
                      actions={actions}
                      wrap={wrap}
                      flash={flash != null && inSpan(l.ts, flash)}
                      repeats={repeats.get(l.id)}
                    />
                    {l.id === expandedId && <RowStory line={l} actions={actions} />}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
        {!follow && lines.length > 0 && (
          <>
            <div
              aria-hidden
              className={cn(
                'pointer-events-none absolute inset-x-1.5 h-16 from-card to-transparent',
                top ? 'top-[42px] bg-gradient-to-b' : 'bottom-1.5 bg-gradient-to-t',
              )}
            />
            <button
              type="button"
              onClick={() => onFollow(true)}
              className={cn(
                'absolute left-1/2 flex h-control-sm -translate-x-1/2 items-center gap-2 rounded-full bg-foreground pr-1 pl-3 font-medium text-background text-small shadow-float hover:bg-foreground/85',
                top ? 'top-12' : 'bottom-4',
              )}
            >
              {unseen > 0 ? `${fmtCount(unseen)} new ${unseen === 1 ? 'line' : 'lines'}` : 'Jump to latest'}
              {top ? <ArrowUpIcon className="size-3.5" /> : <ArrowDownIcon className="size-3.5" />}
              <Kbd>G</Kbd>
            </button>
          </>
        )}
      </div>
      {footer}
    </section>
  )
}
