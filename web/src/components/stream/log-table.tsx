import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  CornerDownLeftIcon,
  FilterIcon,
  GitForkIcon,
  LoaderCircleIcon,
} from 'lucide-react'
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
import { DiagramIcon } from '@/components/diagram/diagram-icon'
import { LevelBadge } from '@/components/level-badge'
import { MutedTag, previewHits, RowToolbar, useMuteCtx } from '@/components/stream/row-mute'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { FlowSummary, LogLine } from '@/gen'
import { DENSITY_ROW, readAppearance } from '@/lib/appearance'
import { STRUCTURED_ONLY } from '@/lib/diagram-stats'
import { fmtDuration } from '@/lib/flow'
import { useFlowSummaries } from '@/lib/flow-api'
import { fmtRowTime } from '@/lib/format'
import { inSpan, jumpIndex, nearestIndex, type Span } from '@/lib/histogram-jump'
import { parseJsonString } from '@/lib/json-string'
import { matchesMute } from '@/lib/mute'
import { chip, lineDuration, previewFields, type RowParts, redactedCount, rowParts } from '@/lib/row'
import { useDebounced } from '@/lib/use-debounced'
import { cn } from '@/lib/utils'

export { lineDuration }

export const ROW = 38
/**
 * soft · log table · current (03.1): time 88 · lvl 64 · request (resizable,
 * `--col-request`, default 260) · flow · result flex · id 112 · duration 112.
 */
export const COLS =
  'grid grid-cols-[88px_64px_minmax(0,var(--col-request,260px))_minmax(0,1fr)_112px_112px] items-center gap-3 px-3.5'
/** The REQUEST column's width: default, limits and where it is remembered (resize review board). */
export const REQUEST_COL = { def: 260, min: 140, max: 560, key: 'quiet.stream.col.request' } as const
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
}: {
  line: LogLine
  selected: boolean
  expanded: boolean
  actions: RowActions
  wrap: boolean
  /** In the histogram minute just jumped to: briefly tinted. */
  flash?: boolean
}) {
  const bad = line.level === 'error' || line.level === 'fatal'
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
        expanded && 'rounded-b-none bg-hover hover:bg-hover',
        mutedBy && 'text-muted-foreground [&>*:not(:last-child)]:opacity-50',
        hiding && 'opacity-35 transition-opacity duration-150',
        previewed && 'bg-warn-tint',
      )}
    >
      <span className="text-muted-foreground tabular-nums">{fmtRowTime(line.ts)}</span>
      <span>
        {/* The pill hangs 9px left so its dot lines up with the column (03.1). */}
        <LevelBadge level={line.level} className="-ml-[9px]" />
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
          className={cn('font-medium text-foreground', !wrap && 'truncate', !line.fields && 'font-normal text-ink-2')}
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
              className={cn('shrink-0 font-medium', TONE[p.tone])}
            >
              {p.outcome}
            </Pick>
          </>
        )}
        {p.extra.map((x, i) => (
          <span
            key={x}
            className={cn('shrink-0', i === 0 && p.extraTone ? TONE[p.extraTone] : 'text-muted-foreground')}
          >
            <span className="text-muted-foreground">·</span> {x}
          </span>
        ))}
        {mutedBy && <MutedTag rule={mutedBy} />}
        {hiding && <span className="shrink-0 font-mono text-[10px] text-muted-foreground">hiding</span>}
      </span>
      <Pick
        k={line.display_id?.key}
        v={line.display_id?.value}
        onFilter={actions.onFilter}
        className="font-mono text-muted-foreground text-small"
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

/** `request.headers` in the preview: how many were removed, else how many there are. */
function HeadersSummary({ headers }: { headers: Record<string, unknown> }) {
  const n = Object.keys(headers).length
  const redacted = redactedCount(headers)
  if (redacted > 0) return <span className="text-foreground">{redacted} redacted</span>
  return <span className="text-muted-foreground">{n === 0 ? 'none' : `${n} ${n === 1 ? 'header' : 'headers'}`}</span>
}

/** The inline preview under a row: a 3-column field grid and the line's actions (design 03.5). */
export function RowPreview({
  line,
  summary,
  actions,
}: {
  line: LogLine
  summary: FlowSummary | null | undefined
  actions: RowActions
}) {
  const fields = previewFields(line)
  const id = line.display_id
  return (
    <div
      data-testid="row-preview"
      // soft · expanded row: the open row and its preview share one pale well; the grid starts at the
      // Request lane, with no rules between fields.
      className="rounded-b-lg bg-hover pt-1 pr-3.5 pb-3 pl-[190px]"
    >
      {fields.length > 0 ? (
        <dl
          className="grid grid-flow-col grid-cols-3 gap-x-6 font-mono text-small"
          style={{ gridTemplateRows: `repeat(${Math.ceil(fields.length / 3)}, auto)` }}
        >
          {fields.map(([k, sent]) => {
            // A string holding JSON previews as the structure it holds.
            const json = typeof sent === 'string' ? parseJsonString(sent) : undefined
            const v = json ?? sent
            return (
              <div
                key={k}
                className="flex h-7 min-w-0 items-center gap-2"
                title={json ? `${k}: JSON sent as a string` : undefined}
              >
                <dt className="w-44 shrink-0 truncate text-syntax-key">
                  {k}
                  {json && <span className="text-muted-foreground"> json</span>}
                  {Array.isArray(v) || (v && typeof v === 'object') ? (
                    <span className="text-muted-foreground">
                      {' '}
                      [{Array.isArray(v) ? v.length : Object.keys(v).length}]
                    </span>
                  ) : null}
                </dt>
                <dd className="min-w-0 truncate">
                  {v === null ? (
                    <span className="text-syntax-literal">null</span>
                  ) : typeof v === 'number' ? (
                    <span className="text-syntax-number">{v}</span>
                  ) : typeof v === 'boolean' ? (
                    <span className="text-syntax-literal">{String(v)}</span>
                  ) : typeof v === 'string' ? (
                    <span className="text-syntax-string">{v}</span>
                  ) : k.endsWith('.headers') && v && typeof v === 'object' ? (
                    <HeadersSummary headers={v as Record<string, unknown>} />
                  ) : (
                    <span className="text-muted-foreground">{Array.isArray(v) ? `${v.length} items` : '{…}'}</span>
                  )}
                </dd>
              </div>
            )
          })}
        </dl>
      ) : (
        <pre className="whitespace-pre-wrap break-all font-mono text-small">{line.raw}</pre>
      )}
      <div className="mt-3 flex items-center gap-2">
        <Button size="xs" onClick={() => actions.onOpenFlow(line)}>
          <GitForkIcon />
          Open flow
          <CornerDownLeftIcon className="opacity-60" />
        </Button>
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex">
                <Button size="xs" variant="outline" disabled={!line.fields} onClick={() => actions.onOpenDiagram(line)}>
                  <DiagramIcon />
                  Diagram
                  <Kbd className="h-4 min-w-4 text-[10px]">D</Kbd>
                </Button>
              </span>
            }
          />
          <TooltipContent>
            {line.fields ? (
              <>
                Open this line as a diagram, wide <Kbd>D</Kbd>
              </>
            ) : (
              STRUCTURED_ONLY
            )}
          </TooltipContent>
        </Tooltip>
        <Button size="xs" variant="outline" onClick={() => actions.onCopy(line)}>
          <CopyIcon />
          Copy JSON
        </Button>
        {id && (
          <Button size="xs" variant="outline" onClick={() => actions.onFilter(chip(id.key, id.value))}>
            <FilterIcon />
            Filter {id.key}
          </Button>
        )}
        <span className="ml-2 font-mono text-[11px] text-muted-foreground">
          {summary
            ? `${summary.line_count} ${summary.line_count === 1 ? 'event' : 'events'}${summary.sources.length > 1 ? ` across ${summary.sources.join(', ')}` : ''} · `
            : ''}
          press space to collapse
        </span>
      </div>
    </div>
  )
}

const clampCol = (w: number) => Math.round(Math.min(REQUEST_COL.max, Math.max(REQUEST_COL.min, w)))

/** The REQUEST column's width, remembered in this browser. */
export function useColumnWidth(): [number, (w: number) => void] {
  const [w, setW] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(REQUEST_COL.key))
      return v ? clampCol(v) : REQUEST_COL.def
    } catch {
      return REQUEST_COL.def
    }
  })
  const set = useCallback((next: number) => {
    const c = clampCol(next)
    setW(c)
    try {
      localStorage.setItem(REQUEST_COL.key, String(c))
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
 * Drag handle on the REQUEST column's right edge (resize review board): drag,
 * ←/→ 16 px (Shift 64), double-click or Enter to fit, Home resets.
 */
function ColumnResize({
  label,
  width,
  onWidth,
  onFit,
  onDrag,
}: {
  label: string
  width: number
  onWidth: (w: number) => void
  onFit: () => void
  onDrag?: (dragging: boolean) => void
}) {
  const [drag, setDragState] = useState(false)
  const setDrag = (d: boolean) => {
    setDragState(d)
    onDrag?.(d)
  }
  const start = useRef<{ x: number; w: number } | null>(null)
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable splitter; <hr> can't take pointer or key handlers
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuenow={width}
      aria-valuemin={REQUEST_COL.min}
      aria-valuemax={REQUEST_COL.max}
      tabIndex={0}
      data-dragging={drag || undefined}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { x: e.clientX, w: width }
        setDrag(true)
      }}
      onPointerMove={(e) => {
        if (start.current) onWidth(start.current.w + e.clientX - start.current.x)
      }}
      onPointerUp={() => {
        start.current = null
        setDrag(false)
      }}
      onDoubleClick={onFit}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 16
        if (e.key === 'ArrowLeft') onWidth(width - step)
        else if (e.key === 'ArrowRight') onWidth(width + step)
        else if (e.key === 'Enter') onFit()
        else if (e.key === 'Home') onWidth(REQUEST_COL.def)
        else return
        e.preventDefault()
      }}
      className="group/resize absolute top-0 -right-2.5 z-10 flex h-7 w-2 cursor-col-resize touch-none justify-center outline-none"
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
          'pointer-events-none absolute bottom-8 left-1/2 hidden -translate-x-1/2 whitespace-nowrap border bg-popover px-2 py-1 font-mono text-[11px] text-foreground normal-case tracking-normal shadow-sm',
          'group-hover/resize:block group-focus-visible/resize:block',
          drag && 'block',
        )}
      >
        {width} px · double-click to fit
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

/** Skeleton rows while the first backlog loads (design 08.4). */
function SkeletonRows() {
  return (
    // 08.4: placeholders fill the table whatever its height (the scroller clips them).
    <div aria-hidden data-testid="skeleton-rows" className="flex h-full flex-col overflow-hidden">
      {Array.from({ length: 60 }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders
        <div key={i} className={cn(COLS, 'mb-0.5 h-(--row-h) shrink-0')}>
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-3 w-9" />
          <Skeleton className="h-3" style={{ width: `${50 + ((i * 29) % 45)}%` }} />
          <Skeleton className="h-3" style={{ width: `${30 + ((i * 17) % 50)}%` }} />
          <Skeleton className="h-3 w-20" />
          <Skeleton className="ml-auto h-3 w-10" />
        </div>
      ))}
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
  const rows = useMemo(() => (top ? [...lines].reverse() : lines), [lines, top])
  const [colWidth, setColWidth] = useColumnWidth()
  // A worker source reads JOB: most recent rows have a job name and no HTTP request.
  const jobs = useMemo(() => {
    let job = 0
    let req = 0
    for (const l of lines.slice(-200)) {
      const p = rowParts(l)
      if (p.path) req++
      else if (p.name) job++
    }
    return job > req
  }, [lines])
  const [resizing, setResizing] = useState(false)
  useEffect(() => {
    onResizing?.(resizing ? { label: jobs ? 'Job' : 'Request', width: colWidth } : null)
  }, [resizing, colWidth, jobs, onResizing])
  // Row density from Appearance (07.9): 32 / 28 / 24 px.
  const rowH = DENSITY_ROW[readAppearance().density]
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => ref.current,
    // +2: rows sit 2px apart.
    estimateSize: (i) => (rows[i]?.id === expandedId ? rowH + 122 : rowH + 2),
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
  useLayoutEffect(() => {
    if (!scrub) return
    let i = jumpIndex(rows, scrub)
    if (i < 0) i = nearestIndex(rows, scrub)
    if (i < 0) return
    quietUntil.current = Date.now() + 400
    v.scrollToIndex(i, { align: 'start' })
  }, [scrub, rows, v])

  // Keep the keyboard selection on screen.
  useEffect(() => {
    if (selectedId == null) return
    const i = rows.findIndex((l) => l.id === selectedId)
    if (i >= 0 && !follow) v.scrollToIndex(i, { align: 'auto' })
  }, [selectedId, rows, follow, v])

  // The open preview says how many events its flow has.
  const items = v.getVirtualItems()
  const expandedFlow = rows.find((l) => l.id === expandedId)?.display_id?.value
  const settled = useDebounced(expandedFlow ?? '', 150)
  const summaries = useFlowSummaries(useMemo(() => (settled ? [settled] : []), [settled]))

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
      style={{ '--col-request': `${colWidth}px` } as CSSProperties}
    >
      {/* soft · log table · current: a white sheet at radius 16 with 6px padding; the footer sits under it. */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-card p-1.5">
        <div className={cn(COLS, 'h-9 shrink-0 text-muted-foreground text-small')}>
          <span aria-hidden>Time</span>
          <span aria-hidden>Lvl</span>
          <span className="relative" aria-hidden={false}>
            <span aria-hidden>{jobs ? 'Job' : 'Request'}</span>
            <ColumnResize
              label={jobs ? 'Job' : 'Request'}
              width={colWidth}
              onWidth={setColWidth}
              onFit={() => setColWidth(fitWidth(rows))}
              onDrag={setResizing}
            />
          </span>
          <span aria-hidden>Flow · result</span>
          <span aria-hidden>Id</span>
          <span aria-hidden className="text-right">
            Duration
          </span>
        </div>
        {/* While dragging, the divider runs the full table height (03 resize review). */}
        {resizing && (
          <span
            aria-hidden
            className="pointer-events-none absolute top-0 bottom-0 z-20 w-0.5 bg-brand"
            style={{ left: colWidth + 206 }}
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
            <SkeletonRows />
          ) : lines.length === 0 ? (
            <div className="flex h-full items-center justify-center p-6">{empty}</div>
          ) : null}
          {/* biome-ignore lint/a11y/useSemanticElements: virtualised div grid, not a <tbody> */}
          <div role="rowgroup" style={{ height: v.getTotalSize(), position: 'relative' }}>
            {items.map((item) => {
              const l = rows[item.index]
              const summary = l.display_id ? summaries.get(l.display_id.value) : undefined
              return (
                <div
                  key={l.id}
                  data-index={item.index}
                  ref={v.measureElement}
                  className="absolute inset-x-0 top-0 pb-0.5"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  <LogRow
                    line={l}
                    selected={l.id === selectedId}
                    expanded={l.id === expandedId}
                    actions={actions}
                    wrap={wrap}
                    flash={flash != null && inSpan(l.ts, flash)}
                  />
                  {l.id === expandedId && <RowPreview line={l} summary={summary} actions={actions} />}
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
              {unseen > 0 ? `${unseen.toLocaleString()} new ${unseen === 1 ? 'line' : 'lines'}` : 'Jump to latest'}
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
