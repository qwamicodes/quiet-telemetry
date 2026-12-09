import { useNavigate } from '@tanstack/react-router'
import {
  BracesIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  FilterIcon,
  GitForkIcon,
  InfoIcon,
  ListIcon,
  LockIcon,
  MaximizeIcon,
  MinimizeIcon,
  WrapTextIcon,
  XIcon,
} from 'lucide-react'
import { lazy, type ReactNode, useMemo, useState } from 'react'
import { SkeletonSuspense } from 'skullet/react'
import { DiagramIcon } from '@/components/diagram/diagram-icon'
import { LevelBadge } from '@/components/level-badge'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { LogLine } from '@/gen'
import { useSources } from '@/lib/api'
import { kindLabel } from '@/lib/connect'
import { copy, copyText } from '@/lib/copy'
import { lineStats, STRUCTURED_ONLY, statsLabel } from '@/lib/diagram-stats'
import { bytes, fmtTime } from '@/lib/format'
import { expandJsonStrings, parsedRoot, textQuery } from '@/lib/json-string'
import { REDACTED, redactedCount, redactedFlag, rowParts } from '@/lib/row'
import { useHotkeys } from '@/lib/use-hotkeys'
import { cn } from '@/lib/utils'

export { copyText }

type Tab = 'fields' | 'json' | 'raw' | 'diagram'
/** The Diagram tab's size: off (another tab), wide over the flow column, or full screen. */
export type DiagramMode = 'off' | 'wide' | 'full'

/** The Diagram tab is its own chunk: it loads the first time a line is opened as a diagram. */
const DiagramView = lazy(() => import('@/components/diagram/diagram-view'))

/** Captured bodies stay one value (`{ order_id: 1182 }`), not dotted rows. */
const WHOLE = /^(request|response)\.body$/

/** Flatten nested objects to dotted keys (3 levels), keeping arrays, bodies and deeper objects as JSON. */
export function flatten(obj: Record<string, unknown>, prefix = '', depth = 0, out: [string, unknown][] = []) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 2 && !WHOLE.test(key))
      flatten(v as Record<string, unknown>, key, depth + 1, out)
    else out.push([key, v])
  }
  return out
}

/**
 * Card sections (v0.1.1-04.x), in order; a field goes to the first whose test
 * matches, else Context (flow and business fields). Context is a group in the
 * card, not a JSON wrapper.
 */
const SECTIONS: [string, (k: string) => boolean][] = [
  [
    'identity',
    (k) =>
      /^(request_id|requestId|req_id|job_id|jobId|trace_id|traceId|span_id|spanId|correlation_id|session_id|device_id)$/.test(
        k,
      ),
  ],
  ['request', (k) => /^(method|path|route|url|query|bytes)$/.test(k) || k.startsWith('request.')],
  ['response', (k) => /^(status|status_code|statusCode)$/.test(k) || k.startsWith('response.')],
  [
    'job',
    (k) =>
      /^(queue|queue_wait_ms|attempt|retry_attempt|attemptsMade|delivery_count|backoff_ms|retries_left|outcome|operation|phase|step)$/.test(
        k,
      ) || k.startsWith('retry.'),
  ],
  ['error', (k) => /^(err|error)(\.|$)/.test(k)],
  ['client', (k) => /^(ip|ip_address|client_ip|user_agent|userAgent|x-forwarded-for)$/.test(k)],
  ['sampling', (k) => /^(should_sample|sample_reason|sampled)$/.test(k)],
  [
    'event',
    (k) =>
      /^(service|source|hostname|host|pid|instance_id|commit_sha|version|env|duration_ms|time|timestamp|ts|@timestamp|level|msg|message)$/.test(
        k,
      ),
  ],
]
const ORDER = ['identity', 'request', 'response', 'job', 'error', 'context', 'client', 'sampling', 'event']

/**
 * Field-card sections. In Request / Response, `body_capture` becomes the body
 * row's value (Disabled) or a marker on it (Truncated); a missing body with
 * no marker isn't shown, since it is unknown, not empty.
 */
export function sections(fields: Record<string, unknown>): { name: string; rows: [string, unknown][] }[] {
  const by = new Map<string, [string, unknown][]>()
  for (const row of flatten(fields)) {
    if (/^(request|response)\.body_capture$/.test(row[0])) continue
    const name = SECTIONS.find(([, test]) => test(row[0]))?.[0] ?? 'context'
    by.set(name, [...(by.get(name) ?? []), row])
  }
  for (const side of ['request', 'response'] as const) {
    const capture = (fields[side] as Record<string, unknown> | undefined)?.body_capture
    if (capture === 'disabled' && !by.get(side)?.some(([k]) => k === `${side}.body`))
      by.set(side, [...(by.get(side) ?? []), [`${side}.body`, BODY_DISABLED]])
  }
  return ORDER.filter((n) => by.has(n)).map((name) => ({ name, rows: by.get(name) ?? [] }))
}

/** The body row's value when capture was switched off. */
export const BODY_DISABLED = Symbol('body disabled')

/** A row's label in its section: `request.headers.authorization` reads `authorization` under `headers`. */
export function rowLabel(section: string, key: string): { label: string; group?: string } {
  const prefix = `${section}.`
  const k = (section === 'request' || section === 'response') && key.startsWith(prefix) ? key.slice(prefix.length) : key
  const m = /^(headers|params|query)\.(.+)$/.exec(k)
  return m ? { label: m[2], group: m[1] } : { label: k }
}

function kind(v: unknown): string {
  if (v === BODY_DISABLED) return '–'
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'arr'
  if (typeof v === 'number') return 'num'
  if (typeof v === 'boolean') return 'bool'
  if (typeof v === 'object') return 'obj'
  return 'str'
}

function Value({ v }: { v: unknown }) {
  if (v === BODY_DISABLED) return <span className="text-muted-foreground">Disabled</span>
  if (v === REDACTED)
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <LockIcon className="size-3" aria-hidden />
        Redacted
      </span>
    )
  if (v === null) return <span className="text-syntax-literal">null</span>
  if (typeof v === 'number') return <span className="text-syntax-number">{v}</span>
  if (typeof v === 'boolean') return <span className="text-syntax-literal">{String(v)}</span>
  if (typeof v === 'string') return <span className="text-syntax-string">{v}</span>
  return <span className="text-muted-foreground">{JSON.stringify(v)}</span>
}

/** A Fields-tab value: underlined on hover, click (or Enter/Space) copies the full value. */
function ValueCopy({ k, v }: { k: string; v: unknown }) {
  if (v === BODY_DISABLED) return <Value v={v} />
  return (
    <button
      type="button"
      title="Copy value"
      aria-label="Copy value"
      onClick={(e) => {
        e.stopPropagation()
        copy(copyText(v), k)
      }}
      className="relative z-10 max-w-full cursor-pointer break-all text-left decoration-dotted underline-offset-2 outline-none hover:underline focus-visible:underline"
    >
      <Value v={v} />
    </button>
  )
}

/** Marks a value that was parsed out of a JSON string (and from which field). */
function ParsedBadge({ root }: { root: string }) {
  const tip = `Parsed from the JSON string in ${root}`
  return (
    <span
      data-testid="parsed-badge"
      role="img"
      aria-label={tip}
      title={tip}
      className="relative z-10 mr-1 inline-flex translate-y-[2px] text-muted-foreground"
    >
      <BracesIcon className="size-3" />
    </span>
  )
}

/** "N string values parsed as JSON · Show as sent" (only when a value parsed). */
function ParsedBar({ count, asSent, onToggle }: { count: number; asSent: boolean; onToggle: () => void }) {
  return (
    <div data-testid="parsed-bar" className="flex items-center gap-2 px-4 pb-2 text-muted-foreground text-small">
      <BracesIcon className="size-3 shrink-0" />
      <span className="flex-1 truncate">
        {asSent
          ? `${count} ${count === 1 ? 'string holds' : 'strings hold'} JSON · shown as sent`
          : `${count} string ${count === 1 ? 'value' : 'values'} parsed as JSON`}
      </span>
      <Button variant="ghost" size="xs" aria-pressed={asSent} onClick={onToggle}>
        {asSent ? 'Parse JSON' : 'Show as sent'}
      </Button>
    </div>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick} />}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** One JSON line, coloured: keys periwinkle, strings, numbers amber, literals green. */
function JsonLine({ text }: { text: string }) {
  const parts: ReactNode[] = []
  const re = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g
  let last = 0
  let i = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    if (m[1] && m[2]) {
      parts.push(
        <span key={i++} className="text-syntax-key">
          {m[1]}
        </span>,
        m[2],
      )
    } else if (m[1]) {
      parts.push(
        <span key={i++} className="text-syntax-string">
          {m[1]}
        </span>,
      )
    } else if (m[3]) {
      parts.push(
        <span key={i++} className="text-syntax-number">
          {m[3]}
        </span>,
      )
    } else {
      parts.push(
        <span key={i++} className="text-syntax-literal">
          {m[4]}
        </span>,
      )
    }
    last = m.index + m[0].length
  }
  parts.push(text.slice(last))
  return <>{parts}</>
}

export function JsonView({ json }: { json: string }) {
  const lines = json.split('\n')
  return (
    // soft · code block (04.6): a 12px mono document on the grey well, radius 11, no gutter.
    <pre data-testid="json-view" className="rounded-lg bg-hover p-3 font-mono text-small leading-[18px]">
      {lines.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines of one document
        <div key={i} className="whitespace-pre-wrap break-all">
          <JsonLine text={l} />
        </div>
      ))}
    </pre>
  )
}

function save(text: string, file: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = file
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** `· level 50 → error` when the line's level came from a number. */
/** A heading that is never a JSON blob: method + path, else the flow or job name. */
export function headline(text: string | undefined, line: LogLine): string {
  const t = (text ?? '').trim()
  if (t && !t.startsWith('{') && !t.startsWith('[')) return t
  const p = rowParts(line)
  if (p.path) return `${p.method ? `${p.method} ` : ''}${p.path}`
  return p.name ?? (p.event && !p.event.trim().startsWith('{') ? p.event : 'event')
}

const HTTP_LINE = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)/
/**
 * What quiet could read from a plain-text line (04.13): level, time, and an
 * access-log status and path when the text has them.
 */
export function plainRead(line: LogLine): [string, string][] {
  const rows: [string, string][] = []
  if (line.level) rows.push(['level', line.level])
  rows.push(['time', new Date(line.ts).toISOString()])
  const http = HTTP_LINE.exec(line.raw)
  const rest = http ? line.raw.slice(http.index + http[0].length) : line.raw
  const status = /(?:^|[\s"])([1-5]\d{2})(?=[\s"]|$)/.exec(rest)?.[1]
  if (status) rows.push(['status', status])
  if (http) {
    rows.push(['method', http[1]])
    rows.push(['path', http[2].split('?')[0]])
  }
  return rows
}

/** 11.6 E: the opened line carries none of the flow ids, so it can't join a flow. */
function NoIds() {
  const navigate = useNavigate()
  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2 rounded-lg bg-brand-tint px-3 py-2.5">
        <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-brand" />
        <div className="flex flex-col gap-0.5">
          <span className="font-medium text-ui">No request_id or job_id on this line</span>
          <span className="text-muted-foreground text-small">
            so it can't join a flow. Add ids at the edge and it will.
          </span>
        </div>
      </div>
      <button
        type="button"
        onClick={() => navigate({ to: '/guide', search: { tab: 'ids' } })}
        className="flex w-fit items-center gap-1 text-brand text-small hover:underline"
      >
        How ids work <ChevronRightIcon className="size-3" />
      </button>
    </div>
  )
}

function levelNote(l: LogLine): string {
  const v = l.fields?.level ?? l.fields?.severity ?? l.fields?.lvl
  return l.level && v != null && String(v) !== l.level ? ` · level ${String(v)} → ${l.level}` : ''
}

/** A tab that is off on plain-text lines keeps its place, with a tooltip saying why (04.12). */
function GatedTab({ value, enabled, children }: { value: Tab; enabled: boolean; children: ReactNode }) {
  if (enabled) return <TabsTrigger value={value}>{children}</TabsTrigger>
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex h-full" />}>
        <TabsTrigger value={value} disabled>
          {children}
        </TabsTrigger>
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-1">
        <span>{STRUCTURED_ONLY}</span>
        <span className="font-mono text-[11px] opacity-70">This one is plain text. Raw shows it as sent.</span>
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * One line: Fields (by section), JSON, Raw and Diagram. A flow shows it for
 * the selected step node (and a one-node flow inline). Diagram grows the card
 * over the flow column (`diagram: 'wide'`) or the whole window (`'full'`);
 * the owner lays that out from `onDiagramChange`.
 */
export function FieldCard({
  line,
  position,
  onClose,
  onPrev,
  onNext,
  onOpenFlow,
  onOpenInStream,
  hotkeys,
  subtitle,
  title,
  className,
  diagram: diagramProp,
  onDiagramChange,
}: {
  /** Replaces the line's message as the heading (a flow shows the step name). */
  title?: string
  line: LogLine
  position?: { index: number; total: number }
  onClose?: () => void
  onPrev?: () => void
  onNext?: () => void
  /** Shown as "Open flow" when the line belongs to one. */
  onOpenFlow?: () => void
  /** A third action: the line in the stream (one-node flows, design 04.4). */
  onOpenInStream?: () => void
  /** Listen for C / F (design 08.2): only the card that owns the page. */
  hotkeys?: boolean
  /** Replaces the source in the header (`attempt 2`, `row 28`). */
  subtitle?: string
  className?: string
  /** Controlled Diagram mode (the flow keeps it across steps); uncontrolled when omitted. */
  diagram?: DiagramMode
  onDiagramChange?: (m: DiagramMode) => void
}) {
  const navigate = useNavigate()
  const sources = useSources().data
  const [tab, setTab] = useState<Exclude<Tab, 'diagram'>>(line.fields ? 'fields' : 'raw')
  const [ownDiagram, setOwnDiagram] = useState<DiagramMode>('off')
  const structured = Boolean(line.fields)
  const diagram: DiagramMode = structured ? (diagramProp ?? ownDiagram) : 'off'
  const setDiagram = (m: DiagramMode) => {
    setOwnDiagram(m)
    onDiagramChange?.(m)
  }
  const [wrap, setWrap] = useState(true)
  const [picked, setPicked] = useState<string | null>(null)
  // String values holding JSON show as structure unless the user asks for them as sent.
  const [asSent, setAsSent] = useState(false)
  const expanded = useMemo(() => (line.fields ? expandJsonStrings(line.fields) : null), [line.fields])
  const parsedCount = expanded?.parsed.size ?? 0
  const fields = expanded && !asSent ? expanded.fields : line.fields
  const parsed = useMemo(() => (expanded && !asSent ? expanded.parsed : new Map<string, string>()), [expanded, asSent])
  const active: Tab = diagram !== 'off' ? 'diagram' : !line.fields && tab === 'json' ? 'raw' : tab
  const json = useMemo(() => (fields ? JSON.stringify(fields, null, 2) : ''), [fields])
  const bad = line.level === 'error' || line.level === 'fatal'
  const groups = useMemo(() => (fields ? sections(fields) : []), [fields])
  const count = groups.reduce((n, g) => n + g.rows.length, 0)
  // Values removed before storage: counted in the fields, or the pipeline's
  // `redacted:N` flag (a plain-text line has no fields to count).
  const redacted = useMemo(() => Math.max(redactedCount(fields), redactedFlag(line.flags)), [fields, line.flags])
  const flags = (line.flags ?? []).filter((f) => !f.startsWith('redacted:'))
  const truncatedBody = (['request', 'response'] as const).some(
    (side) => (fields?.[side] as Record<string, unknown> | undefined)?.body_capture === 'truncated',
  )
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set())
  const toggleGroup = (k: string) =>
    setExpandedGroups((s) => {
      const n = new Set(s)
      if (n.has(k)) n.delete(k)
      else n.add(k)
      return n
    })
  const pickedValue = picked != null ? groups.flatMap((g) => g.rows).find(([k]) => k === picked)?.[1] : undefined
  const pickedRoot = picked != null ? parsedRoot(picked, parsed) : undefined
  const stats = useMemo(() => (fields ? lineStats(fields, line.raw) : null), [fields, line.raw])
  const diagramLine = useMemo(() => ({ ...line, fields: fields ?? {} }), [line, fields])
  const full = diagram === 'full'

  // A new line resets the picked field.
  const [shownId, setShownId] = useState(line.id)
  if (shownId !== line.id) {
    setShownId(line.id)
    setPicked(null)
  }

  const copyJson = () => copy(fields ? json : JSON.stringify({ raw: line.raw }), 'line as JSON')
  useHotkeys(
    hotkeys && diagram === 'off'
      ? {
          c: copyJson,
          f: () => filter(),
        }
      : {},
  )

  const filter = () => {
    if (picked == null) return
    const v = copyText(pickedValue)
    // Search can't look inside a JSON string field, so a value parsed out of
    // one searches the line's text for it instead.
    const q = pickedRoot ? textQuery(pickedValue) : `${picked}:${/\s/.test(v) ? `"${v}"` : v}`
    navigate({ to: '/search', search: { q } })
  }

  const tabs = (
    // soft · field card: the boxed tab switch, padding 2, 24px tabs at radius 9.
    <TabsList className="gap-0.5 p-0.5 **:data-[slot=tabs-trigger]:h-6 **:data-[slot=tabs-trigger]:px-2.5 **:data-[slot=tabs-trigger]:text-small">
      <TabsTrigger value="fields">Fields</TabsTrigger>
      <GatedTab value="json" enabled={structured}>
        JSON
      </GatedTab>
      <TabsTrigger value="raw">Raw</TabsTrigger>
      <GatedTab value="diagram" enabled={structured}>
        <DiagramIcon className="size-3" />
        Diagram
      </GatedTab>
    </TabsList>
  )
  const fullButton = (
    <Button variant="ghost" size="sm" onClick={() => setDiagram(full ? 'wide' : 'full')}>
      {full ? <MinimizeIcon /> : <MaximizeIcon />}
      {full ? 'Exit full screen' : 'Full screen'}
      {full && <Kbd className="ml-1">Esc</Kbd>}
    </Button>
  )

  return (
    <section
      aria-label="Line details"
      data-diagram={diagram}
      className={cn(
        // soft · field card · inspector: 400 wide, radius 16, white, with a left-cast shadow.
        'flex min-h-0 w-100 shrink-0 flex-col overflow-hidden rounded-xl bg-card shadow-[-16px_0_40px_rgb(0_0_0/12%)]',
        className,
        full && 'fixed inset-0 z-40 w-auto max-w-none rounded-none shadow-none',
      )}
    >
      <Tabs
        value={active}
        onValueChange={(v) => {
          if (v === 'diagram') setDiagram(full ? 'full' : 'wide')
          else {
            setDiagram('off')
            setTab(v as Exclude<Tab, 'diagram'>)
          }
        }}
        className="min-h-0 flex-1 gap-0"
      >
        {full ? (
          <header className="flex h-12 shrink-0 items-center gap-3 border-line border-b px-4">
            <StatusDot status={bad ? 'err' : line.level === 'warn' ? 'warn' : 'ok'} />
            <h2 className="truncate font-mono font-semibold text-ui">{headline(title ?? line.msg, line)}</h2>
            <LevelBadge level={line.level} />
            <span className="shrink-0 font-mono text-muted-foreground text-small">
              {fmtTime(line.ts)} · {subtitle ?? line.source}
            </span>
            <span className="flex-1" />
            {tabs}
            {parsedCount > 0 && (
              <Button variant="ghost" size="sm" aria-pressed={asSent} onClick={() => setAsSent((a) => !a)}>
                <BracesIcon />
                {asSent ? 'Parse JSON strings' : 'JSON strings as sent'}
              </Button>
            )}
            <span className="mx-1 h-5 w-px bg-line" />
            {fullButton}
            {onClose && (
              <IconButton label="Close (esc)" onClick={onClose}>
                <XIcon />
              </IconButton>
            )}
          </header>
        ) : (
          <>
            <header className="flex flex-col gap-1.5 border-line border-b pt-3 pr-2 pb-3 pl-4 max-md:border-b-0 max-md:py-1.5">
              <div className="flex items-start gap-2">
                <StatusDot status={bad ? 'err' : line.level === 'warn' ? 'warn' : 'ok'} className="mt-1.5" />
                <h2 className="line-clamp-2 flex-1 break-all font-mono font-semibold text-ui leading-[18px]">
                  {headline(title ?? line.msg, line)}
                </h2>
                {onOpenFlow && (
                  <IconButton label="Open flow (enter)" onClick={onOpenFlow}>
                    <GitForkIcon />
                  </IconButton>
                )}
                {/* A phone has Copy as JSON in the sheet's footer (10.2); the wide diagram keeps just the icon (04.8). */}
                {diagram === 'wide' ? (
                  <IconButton label="Copy event JSON" onClick={copyJson}>
                    <CopyIcon />
                  </IconButton>
                ) : (
                  <Button variant="ghost" size="xs" onClick={copyJson} className="max-md:hidden">
                    <CopyIcon />
                    Copy event JSON
                  </Button>
                )}
                {onClose && (
                  <IconButton label="Close (esc)" onClick={onClose}>
                    <XIcon />
                  </IconButton>
                )}
              </div>
              <div className="flex items-center gap-2 font-mono text-muted-foreground text-small">
                <LevelBadge level={line.level} />
                <span title={new Date(line.ts).toISOString()}>{fmtTime(line.ts)}</span>
                <span className="truncate">· {subtitle ?? line.source}</span>
                <span className="flex-1" />
                {position && (
                  <>
                    <span className="tabular-nums">
                      {position.index + 1} / {position.total}
                    </span>
                    {onPrev && (
                      <IconButton label="Previous (k)" onClick={onPrev}>
                        <ChevronLeftIcon />
                      </IconButton>
                    )}
                    {onNext && (
                      <IconButton label="Next (j)" onClick={onNext}>
                        <ChevronRightIcon />
                      </IconButton>
                    )}
                  </>
                )}
              </div>
              {flags.length > 0 && <div className="font-mono text-[11px] text-warn-ink">{flags.join(' · ')}</div>}
              {line.fields && line.ids.length === 0 && <NoIds />}
            </header>
            <div
              className={cn(
                'flex items-center justify-between gap-3 px-4 pt-3 pb-1',
                active === 'diagram' && 'border-line border-b pb-3',
              )}
            >
              {tabs}
              {active === 'diagram' && stats ? (
                <span className="flex items-center gap-3">
                  <span data-testid="diagram-stats" className="font-mono text-muted-foreground text-small">
                    {statsLabel(stats)}
                  </span>
                  {fullButton}
                </span>
              ) : (
                <span data-testid="tab-aside" className="font-mono text-muted-foreground text-small">
                  {/* 04.6 / 04.7 / 04.15 / 04.16: what the open tab holds. */}
                  {active === 'raw' || !line.fields
                    ? `${bytes(line.raw).toLocaleString()} B`
                    : active === 'json'
                      ? `${Object.keys(fields ?? {}).length} keys`
                      : truncatedBody
                        ? 'truncated'
                        : redacted
                          ? `${redacted} redacted`
                          : `${count} fields`}
                </span>
              )}
            </div>
            {parsedCount > 0 && active !== 'raw' && (
              <ParsedBar count={parsedCount} asSent={asSent} onToggle={() => setAsSent((a) => !a)} />
            )}
          </>
        )}
        <TabsContent value="fields" className="min-h-0 overflow-y-auto px-3 pt-1 pb-4">
          {!line.fields && (
            <section aria-label="Read from the text">
              <h3 className="flex h-8 items-center px-1.5 font-mono text-[11px] text-muted-foreground">
                Read from the text
              </h3>
              <dl className="font-mono text-small">
                {plainRead(line).map(([k, v]) => (
                  <div key={k} className="flex h-7 items-center gap-3 px-1.5">
                    <dt className="w-32 shrink-0 font-sans text-muted-foreground">{k}</dt>
                    <dd className="min-w-0 truncate">{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          {groups.map((g) => {
            // headers / params / query collapse under one row in Request and Response.
            const rows: ReactNode[] = []
            let open: string | null = null
            g.rows.forEach(([k, v], i) => {
              const { label, group } = rowLabel(g.name, k)
              const groupKey = group ? `${g.name}.${group}` : null
              if (groupKey && groupKey !== open) {
                open = groupKey
                const members = g.rows.filter(([x]) => x.startsWith(`${groupKey}.`))
                const red = members.filter(([, x]) => x === REDACTED).length
                const isOpen = expandedGroups.has(groupKey)
                rows.push(
                  <button
                    key={groupKey}
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleGroup(groupKey)}
                    className="grid min-h-7 w-full grid-cols-[120px_minmax(0,1fr)_28px] items-center gap-3 rounded-md px-1 py-[5px] text-left text-[13px] leading-[18px] hover:bg-hover"
                  >
                    <span className="flex items-center gap-1 truncate font-sans text-muted-foreground">
                      {isOpen ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
                      {group}
                    </span>
                    <span className="text-muted-foreground">
                      {`${members.length} ${members.length === 1 ? 'field' : 'fields'}${
                        !isOpen && red ? ` · ${red} redacted` : ''
                      }`}
                    </span>
                    <span className="text-right text-[11px] text-muted-foreground opacity-70">obj</span>
                  </button>,
                )
              }
              if (!groupKey) open = null
              if (groupKey && !expandedGroups.has(groupKey)) return
              const root = parsedRoot(k, parsed)
              const side = k === 'request.body' ? 'request' : k === 'response.body' ? 'response' : null
              const truncated =
                side != null &&
                v !== BODY_DISABLED &&
                (fields?.[side] as Record<string, unknown> | undefined)?.body_capture === 'truncated'
              rows.push(
                <div
                  key={k}
                  data-row={i}
                  className={cn(
                    'relative grid min-h-7 w-full grid-cols-[120px_minmax(0,1fr)_28px] items-center gap-3 rounded-md px-1 py-[5px] text-left text-[13px] leading-[18px] hover:bg-hover',
                    picked === k && 'bg-row-selected hover:bg-row-selected',
                  )}
                >
                  {/* The whole row picks the field (for "Filter by value"); the value copies. */}
                  <button
                    type="button"
                    aria-label={k}
                    aria-pressed={picked === k}
                    title={k}
                    onClick={() => setPicked(picked === k ? null : k)}
                    className="absolute inset-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/35 focus-visible:ring-inset"
                  />
                  <span className={cn('truncate font-sans text-muted-foreground', groupKey && 'pl-3')}>{label}</span>
                  <span className="break-all">
                    {root && <ParsedBadge root={root} />}
                    {truncated ? (
                      <span className="text-muted-foreground" title="Shortened to fit its capture limit">
                        Truncated
                      </span>
                    ) : (
                      <ValueCopy k={k} v={v} />
                    )}
                  </span>
                  <span className="text-right text-[11px] text-muted-foreground opacity-70">{kind(v)}</span>
                </div>,
              )
              // 04.16: the received preview, then the capture marker and what it means.
              if (truncated)
                rows.push(
                  <div key={`${k}:preview`} className="flex flex-col gap-2 px-1.5 py-2">
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-code p-3 text-[11px]">
                      {typeof v === 'string' ? v : JSON.stringify(v, null, 2)}
                    </pre>
                    <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_32px] gap-3">
                      <span className="font-sans text-muted-foreground">body_capture</span>
                      <span className="text-muted-foreground">truncated</span>
                      <span className="text-right text-[11px] text-muted-foreground">str</span>
                    </div>
                    <p className="font-sans text-[11px] text-muted-foreground leading-relaxed">
                      8 KB capture limit. Only this sanitized preview was received; the full body is unavailable.
                    </p>
                  </div>,
                )
            })
            return (
              <div key={g.name} className="font-mono text-small">
                {/* soft · field group: sans 11/500 heading, count in mono, sitting on the rows below. */}
                <div className="flex h-[26px] items-end justify-between px-1 pb-1 text-[11px] text-muted-foreground leading-[14px]">
                  <span className="font-medium font-sans capitalize">{g.name}</span>
                  <span>{g.rows.length}</span>
                </div>
                <fieldset aria-label={g.name} className="m-0 min-w-0 border-0 p-0">
                  {rows}
                </fieldset>
              </div>
            )
          })}
          {redacted > 0 && (
            <p data-testid="redaction-note" className="px-1.5 pt-3 text-[11px] text-muted-foreground leading-relaxed">
              Credentials removed before storage. Copy contains [REDACTED]; original values are unavailable.
            </p>
          )}
        </TabsContent>
        <TabsContent value="json" className="min-h-0 overflow-auto px-4 pb-4">
          <JsonView json={json} />
        </TabsContent>
        <TabsContent value="raw" className="min-h-0 overflow-auto px-4 pb-4">
          <pre
            data-testid="raw-view"
            className={cn(
              'rounded-lg bg-hover p-3 font-mono text-small leading-5',
              wrap ? 'whitespace-pre-wrap break-all' : 'overflow-x-auto whitespace-pre',
            )}
          >
            {line.raw}
          </pre>
          <dl className="mt-3 font-mono text-[13px] leading-[18px]">
            {(
              [
                [
                  'received',
                  `${fmtTime(line.received)} · ${line.received - line.ts >= 0 ? '+' : ''}${line.received - line.ts}ms`,
                ],
                ['via', `${kindLabel(sources?.find((x) => x.name === line.source)?.kind ?? 'http')} · ${line.source}`],
                ['size', `${bytes(line.raw).toLocaleString()} bytes`],
                [
                  'parsed',
                  line.fields
                    ? `json · ${Object.keys(line.fields).length} keys${levelNote(line)}`
                    : 'text · kept as a raw line',
                ],
                ...line.ids.map((i) => [i.key, i.value]),
              ] as [string, string][]
            ).map(([k, v]) => (
              // 04.7: brand mono keys, muted values; the parse result reads in ok ink.
              <div key={k + v} className="grid min-h-7 grid-cols-[120px_1fr] items-start gap-3 px-1 py-[5px]">
                <dt className="text-syntax-key">{k}</dt>
                <dd
                  className={cn('break-all', k === 'parsed' && line.fields ? 'text-ok-ink' : 'text-muted-foreground')}
                >
                  {v}
                </dd>
              </div>
            ))}
          </dl>
          <p data-testid="raw-note" className="px-1 pt-3 text-muted-foreground text-small leading-[18px]">
            Sanitized received record. Copy uses these same values; removed secrets cannot be revealed.
          </p>
        </TabsContent>
        <TabsContent value="diagram" className="flex min-h-0 flex-col">
          {fields && active === 'diagram' && (
            // The diagram's code may still be loading: skullet measures two sample nodes the first
            // time, then remembers the real diagram's shape for later visits.
            // skullet wraps the content in a reveal box and a block pane; `skullet-fill` keeps both
            // flex columns, or the diagram's flex-1 canvas collapses to 0px tall and nothing is drawn.
            <SkeletonSuspense
              id="field-card-diagram"
              label="Loading diagram"
              skeleton={<DiagramSample />}
              className="skullet-fill"
            >
              <DiagramView
                line={diagramLine}
                parsed={parsed}
                full={full}
                onFullChange={(f) => setDiagram(f ? 'full' : 'wide')}
                onExit={() => setDiagram('off')}
              />
            </SkeletonSuspense>
          )}
        </TabsContent>
      </Tabs>
      {active !== 'diagram' && (
        <footer
          className={cn(
            'grid gap-2 border-line border-t px-4 py-3',
            onOpenInStream && active === 'fields' ? 'grid-cols-3' : 'grid-cols-2',
          )}
        >
          {active === 'json' ? (
            <>
              <Button variant="secondary" onClick={copyJson}>
                <CopyIcon />
                Copy as JSON
              </Button>
              <Button variant="secondary" onClick={() => save(json, `quiet-line-${line.id}.json`)}>
                <DownloadIcon />
                Download .json
              </Button>
            </>
          ) : active === 'raw' ? (
            <>
              <Button variant="secondary" onClick={() => copy(line.raw, 'sanitized line')}>
                <CopyIcon />
                Copy sanitized line
              </Button>
              <Button variant="secondary" aria-pressed={wrap} onClick={() => setWrap((w) => !w)}>
                <WrapTextIcon />
                {wrap ? 'Wrap' : 'No wrap'}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="secondary"
                disabled={
                  picked == null || (pickedRoot != null && pickedValue !== null && typeof pickedValue === 'object')
                }
                title={
                  pickedRoot
                    ? `Search can't look inside the JSON string in ${pickedRoot}; this searches the line text for the value`
                    : undefined
                }
                onClick={filter}
              >
                <FilterIcon />
                {picked ? (pickedRoot ? `Search for ${picked}` : `Filter by ${picked}`) : 'Filter by value'}
              </Button>
              <Button variant="secondary" onClick={copyJson}>
                <CopyIcon />
                Copy as JSON
              </Button>
              {onOpenInStream && (
                <Button variant="secondary" onClick={onOpenInStream}>
                  <ListIcon />
                  Open in stream
                </Button>
              )}
            </>
          )}
        </footer>
      )}
    </section>
  )
}

/** What the diagram's skeleton is measured from before it has ever been shown: two nodes. */
function DiagramSample() {
  const node = (title: string, rows: [string, string][], width: number, left = 0) => (
    <section className="rounded-xl border border-line bg-card font-mono text-xs" style={{ width, marginLeft: left }}>
      <header className="flex h-7 items-center justify-between rounded-t-[11px] bg-hover px-2.5">
        <span>{title}</span>
        <span>{rows.length} keys</span>
      </header>
      {rows.map(([k, v]) => (
        <div key={k} className="flex h-6 items-center gap-2 px-2.5">
          <span>{k}</span>
          <span>{v}</span>
        </div>
      ))}
    </section>
  )
  return (
    <div className="flex flex-1 flex-col gap-3 p-6" data-testid="diagram-loading">
      {node(
        'line',
        [
          ['request_id', 'req_8f2a91c4'],
          ['status_code', '200'],
          ['duration_ms', '41'],
          ['msg', 'request'],
        ],
        384,
      )}
      {node(
        'request',
        [
          ['method', 'GET'],
          ['route', '/api/v1/orders'],
        ],
        288,
        420,
      )}
    </div>
  )
}
