import { ChevronDownIcon, ChevronRightIcon, CopyIcon, CornerDownLeftIcon, FilterIcon, SearchIcon } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { LogLine } from '@/gen'
import { copy, copyText } from '@/lib/copy'
import { STRUCTURED_ONLY } from '@/lib/diagram-stats'
import { fmtDuration } from '@/lib/flow'
import { useFlow } from '@/lib/flow-api'
import { chip, rowParts } from '@/lib/row'
import {
  copyable,
  type Entity,
  type FieldGroup,
  type Http,
  inline,
  isRedacted,
  type Job,
  money,
  redactedIn,
  type Story,
  type StoryError,
  storyOf,
  valueTone,
} from '@/lib/story'
import { cn } from '@/lib/utils'

export interface StoryActions {
  onOpenFlow: (l: LogLine) => void
  onOpenDiagram: (l: LogLine) => void
  onCopy: (l: LogLine) => void
  onFilter: (chip: string) => void
}

/** `3.4 s`, `142 ms`: the open row writes durations with a space (03.5). */
const dur = (ms: number) =>
  ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1).replace(/\.0$/, '')} s` : fmtDuration(ms)

const TONE_PILL = {
  ok: 'bg-ok-bg text-ok-ink',
  warn: 'bg-warn-bg text-warn-ink',
  err: 'bg-err-bg text-err-ink',
  muted: 'bg-track text-muted-foreground',
} as const

const VALUE_TONE = {
  number: 'text-syntax-number',
  ok: 'text-ok-ink',
  err: 'text-err-ink',
  literal: 'text-syntax-literal',
  plain: 'text-foreground',
} as const

/**
 * A value that copies (ids, codes, paths, flow names): a dotted underline; on hover it goes solid
 * and a copy icon appears after it; a click on the icon copies the exact value (DS "Copy a value").
 */
export function CopyValue({ value, className, label }: { value: string; className?: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <span className={cn('group/copy inline-flex min-w-0 items-center gap-1', className)}>
      <span className="truncate underline decoration-faint decoration-dotted underline-offset-[3px] group-hover/copy:decoration-ink-2 group-hover/copy:decoration-solid">
        {label ?? value}
      </span>
      <button
        type="button"
        aria-label={`Copy ${value}`}
        onClick={(e) => {
          e.stopPropagation()
          void copy(value, value.length > 24 ? 'value' : value)
          setDone(true)
          setTimeout(() => setDone(false), 2000)
        }}
        className={cn(
          'shrink-0 rounded-xs text-muted-foreground opacity-0 outline-none hover:text-foreground focus-visible:opacity-100 group-hover/copy:opacity-100',
          done && 'rounded-full bg-ok-bg px-1.5 text-[10px] text-ok-ink opacity-100',
        )}
      >
        {done ? 'Copied' : <CopyIcon className="size-3" />}
      </button>
    </span>
  )
}

/** One field as a chip: `key value`; a click filters on it (03.5 "click a value to filter"). */
function Chip({
  k,
  v,
  path,
  onFilter,
  tone = 'surface',
}: {
  k: string
  v: unknown
  path: string
  onFilter: (c: string) => void
  /** On the pale well the chips are white; inside a white card they are pale. */
  tone?: 'surface' | 'well'
}) {
  const nested = v !== null && typeof v === 'object'
  const shown = nested
    ? Array.isArray(v)
      ? `[${v.length}]`
      : `{${Object.keys(v as object).length}}`
    : isRedacted(v)
      ? '[REDACTED]'
      : String(v)
  return (
    <button
      type="button"
      title={nested ? `${path}: ${inline(v)}` : `Filter ${path}:${shown}`}
      onClick={(e) => {
        e.stopPropagation()
        if (!nested) onFilter(chip(path, v))
      }}
      className={cn(
        'inline-flex h-6 max-w-full items-center gap-[5px] rounded-xs px-2 font-mono text-small outline-none focus-visible:ring-2 focus-visible:ring-ring/35',
        tone === 'surface'
          ? 'bg-surface hover:bg-canvas dark:bg-card dark:hover:bg-sunken'
          : 'bg-hover hover:bg-canvas',
      )}
    >
      <span className="shrink-0 text-muted-foreground">{k}</span>
      {copyable(k, v) ? (
        <CopyValue value={String(v)} className={VALUE_TONE[valueTone(k, v)]} />
      ) : (
        <span
          className={cn('truncate', nested || isRedacted(v) ? 'text-muted-foreground' : VALUE_TONE[valueTone(k, v)])}
        >
          {shown}
        </span>
      )}
    </button>
  )
}

/** An entity row: its name, then its fields as chips, money spelled out at the end. */
function EntityRow({ e, onFilter, tone }: { e: Entity; onFilter: (c: string) => void; tone?: 'surface' | 'well' }) {
  const m = money(e.values)
  return (
    <div className="flex items-start gap-3 py-[3px]">
      <span className="w-16 shrink-0 truncate pt-1 font-medium text-ui" title={e.name}>
        {e.name}
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        {e.values.map(([k, v]) => (
          <Chip key={k} k={k} v={v} path={`${e.name}.${k}`} onFilter={onFilter} tone={tone} />
        ))}
        {m && <span className="pl-0.5 text-muted-foreground text-small">= {m}</span>}
      </span>
    </div>
  )
}

/** The error the line carries: name and message, its code, details and cause (03.5, state B/D). */
function ErrorCard({ error, onFilter }: { error: StoryError; onFilter: (c: string) => void }) {
  const details =
    error.details && typeof error.details === 'object' && !Array.isArray(error.details)
      ? Object.entries(error.details as Record<string, unknown>)
      : []
  return (
    <div className="flex flex-col gap-1.5 rounded-md bg-row-error px-3 py-2.5">
      <div className="flex flex-wrap items-baseline gap-x-2.5">
        {error.name && (
          <span className="font-mono font-semibold text-err-ink text-ui leading-[18px]">{error.name}</span>
        )}
        {error.message && <span className="text-ink-2 text-ui leading-[18px]">{error.message}</span>}
      </div>
      {(error.code || details.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {error.code && <Chip k="code" v={error.code} path="error.code" onFilter={onFilter} />}
          {details.map(([k, v]) => (
            <Chip key={k} k={k} v={v} path={`error.details.${k}`} onFilter={onFilter} />
          ))}
        </div>
      )}
      {error.cause && (
        <div className="flex items-baseline gap-2 pt-0.5 text-small">
          <span className="w-10 shrink-0 text-muted-foreground">cause</span>
          {error.cause.name && <span className="font-medium font-mono text-err-ink">{error.cause.name}</span>}
          {error.cause.message && <span className="text-ink-2">{error.cause.message}</span>}
        </div>
      )}
    </div>
  )
}

/** "What it recorded": the entities, then the last one with the error under it when the line failed. */
function Recorded({ story, onFilter }: { story: Story; onFilter: (c: string) => void }) {
  const { recorded, failedAt, error } = story
  return (
    <section aria-label="What it recorded" className="flex min-w-0 flex-1 flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline gap-x-2 pb-1">
        <h3 className="font-semibold text-ui">What it recorded</h3>
        <span className="text-muted-foreground text-small">
          in the order the line holds it · click a value to filter · underlined values copy
        </span>
      </div>
      {recorded.length === 0 && !failedAt && !error && (
        <p className="pl-[13px] text-muted-foreground text-small">
          Nothing beyond the request itself. <code className="font-mono">log.add</code> puts business entities here.
        </p>
      )}
      {recorded.map((e) => (
        <div key={e.name} className="pl-[13px]">
          <EntityRow e={e} onFilter={onFilter} />
        </div>
      ))}
      {(failedAt || error) && (
        <div className="flex flex-col gap-2 rounded-lg bg-surface px-3 pt-2.5 pb-3 shadow-[inset_0_0_0_1px_var(--soft-err-bg)] dark:bg-card">
          <div className="flex items-center gap-1.5 font-medium text-err-ink text-small">
            <span className="size-1.5 rounded-full bg-err" />
            {failedAt ? 'Last step recorded before it failed' : 'What went wrong'}
          </div>
          {failedAt && <EntityRow e={failedAt} onFilter={onFilter} tone="well" />}
          {error && <ErrorCard error={error} onFilter={onFilter} />}
        </div>
      )}
    </section>
  )
}

/** Header list for an opened request or response: redacted values stay listed, tinted. */
function Headers({ headers }: { headers: Record<string, unknown> }) {
  return (
    <dl className="grid grid-cols-[minmax(0,140px)_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-small">
      {Object.entries(headers).map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="truncate text-muted-foreground">{k}</dt>
          <dd className="min-w-0 truncate">
            {isRedacted(v) ? (
              <span className="rounded-xs bg-track px-1.5 text-muted-foreground">[REDACTED]</span>
            ) : (
              String(v)
            )}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function Body({ body, label }: { body: unknown; label: string }) {
  if (body === undefined) return <p className="font-mono text-muted-foreground text-small">body not captured</p>
  const text = typeof body === 'string' ? body : JSON.stringify(body, null, 2)
  const bytes = new TextEncoder().encode(text).length
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-small">
          Body <span className="font-normal text-muted-foreground">application/json · {bytes} bytes</span>
        </span>
        <Button
          size="xs"
          variant="secondary"
          onClick={(e) => {
            e.stopPropagation()
            void copy(text, `${label} body`)
          }}
        >
          <CopyIcon /> Copy body
        </Button>
      </div>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-hover px-3 py-2 font-mono text-small leading-5">
        {text}
      </pre>
    </div>
  )
}

/** The folded request / response card in "In and out" (03.5). */
function IoCard({
  title,
  aside,
  children,
  onOpen,
}: {
  title: ReactNode
  aside: string
  children: ReactNode
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onOpen()
      }}
      className="flex w-full flex-col gap-1.5 rounded-md bg-surface px-3 py-2.5 text-left outline-none hover:bg-card focus-visible:ring-2 focus-visible:ring-ring/35 dark:bg-card"
    >
      <span className="flex w-full items-center gap-2">
        <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
        <span className="font-medium text-ui">{title}</span>
        <span className="ml-auto text-muted-foreground text-small">{aside}</span>
      </span>
      <span className="flex flex-col gap-1 pl-5 font-mono text-small text-ink-2">{children}</span>
    </button>
  )
}

const headerAside = (h: Record<string, unknown> | null) => {
  if (!h) return 'no headers'
  const n = Object.keys(h).length
  const r = redactedIn(h)
  return `${n} ${n === 1 ? 'header' : 'headers'}${r ? ` · ${r} redacted` : ''}`
}

/** "In and out", folded: request and response in two short cards. */
function InOutFolded({ http, onOpen }: { http: Http; onOpen: () => void }) {
  const route = [http.method, http.path].filter(Boolean).join(' ')
  const params = http.params && Object.keys(http.params as object).length ? `params ${inline(http.params)}` : null
  const query = http.query && Object.keys(http.query as object).length ? `query ${inline(http.query)}` : null
  return (
    <>
      <IoCard title="Request" aside={headerAside(http.reqHeaders)} onOpen={onOpen}>
        {route && (
          <span className="flex min-w-0 gap-1.5">
            <span>{http.method}</span>
            {http.path && <CopyValue value={http.path} />}
          </span>
        )}
        {params && <span className="truncate text-muted-foreground">{params}</span>}
        {query && <span className="truncate text-muted-foreground">{query}</span>}
        <span className="truncate text-muted-foreground">
          {http.reqBody === undefined ? 'no body' : `body ${inline(http.reqBody)}`}
        </span>
      </IoCard>
      <IoCard
        title={
          <>
            Response{' '}
            {http.status != null && (
              <span className={cn('font-mono', http.status >= 400 ? 'text-err-ink' : 'text-ok-ink')}>
                {http.status}
              </span>
            )}
          </>
        }
        aside=""
        onOpen={onOpen}
      >
        <span className="text-muted-foreground">{headerAside(http.resHeaders)}</span>
        <span className="truncate text-muted-foreground">
          {http.resBody === undefined ? 'body not captured' : `body ${inline(http.resBody)}`}
        </span>
      </IoCard>
    </>
  )
}

/** "In and out", opened: both cards at full width so headers and bodies stay readable (DS opened parts 2). */
function InOutOpen({ http, duration, onClose }: { http: Http; duration?: number; onClose: () => void }) {
  const route = [http.method, http.route ?? http.path].filter(Boolean).join(' ')
  return (
    <section aria-label="In and out" className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2">
        <h3 className="font-semibold text-ui">In and out</h3>
        <span className="text-muted-foreground text-small">both open · Esc folds them back into the side column</span>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-3 rounded-md bg-surface p-3 dark:bg-card">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onClose()
            }}
            className="flex items-center gap-2 text-left outline-none"
          >
            <ChevronDownIcon className="size-3 text-muted-foreground" />
            <span className="font-medium text-ui">Request</span>
            <span className="ml-auto text-muted-foreground text-small">{headerAside(http.reqHeaders)}</span>
          </button>
          <div className="flex flex-col gap-0.5 font-mono text-small">
            <span className="flex gap-1.5">
              {http.method} {http.path && <CopyValue value={http.path} />}
            </span>
            <span className="text-muted-foreground">
              {route ? `route ${http.route ?? http.path}` : ''}
              {!http.params && !http.query ? ' · no params, no query' : ''}
              {http.params ? ` · params ${inline(http.params)}` : ''}
              {http.query ? ` · query ${inline(http.query)}` : ''}
            </span>
            {http.ip && <span className="text-muted-foreground">ip {http.ip}</span>}
          </div>
          {http.reqHeaders && (
            <div className="flex flex-col gap-1.5">
              <span className="font-semibold text-small">
                Headers <span className="font-normal text-muted-foreground">{Object.keys(http.reqHeaders).length}</span>
              </span>
              <Headers headers={http.reqHeaders} />
            </div>
          )}
          <Body body={http.reqBody} label="request" />
        </div>
        <div className="flex flex-col gap-3 self-start rounded-md bg-surface p-3 dark:bg-card">
          <div className="flex items-center gap-2">
            <ChevronDownIcon className="size-3 text-muted-foreground" />
            <span className="font-medium text-ui">Response</span>
            <span className="ml-auto text-muted-foreground text-small">{headerAside(http.resHeaders)}</span>
          </div>
          {http.status != null && (
            <span className="flex items-center gap-2 text-small">
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 font-medium font-mono',
                  http.status >= 400 ? TONE_PILL.err : TONE_PILL.ok,
                )}
              >
                {http.status}
              </span>
              {duration != null && <span className="text-muted-foreground">answered in {dur(duration)}</span>}
            </span>
          )}
          {http.resHeaders && (
            <div className="flex flex-col gap-1.5">
              <span className="font-semibold text-small">
                Headers <span className="font-normal text-muted-foreground">{Object.keys(http.resHeaders).length}</span>
              </span>
              <Headers headers={http.resHeaders} />
            </div>
          )}
          <Body body={http.resBody} label="response" />
        </div>
      </div>
    </section>
  )
}

/** "The job": the queue card, folded to two lines or opened to its fields (DS opened parts 3). */
function QueueCard({ job, open, onToggle }: { job: Job; open: boolean; onToggle: () => void }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-md bg-surface px-3 py-2.5 dark:bg-card">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onToggle()
        }}
        aria-expanded={open}
        className="flex items-center gap-2 text-left outline-none"
      >
        {open ? (
          <ChevronDownIcon className="size-3 text-muted-foreground" />
        ) : (
          <ChevronRightIcon className="size-3 text-muted-foreground" />
        )}
        <span className="font-medium text-ui">Queue</span>
        <span className="ml-auto text-muted-foreground text-small">no request or response</span>
      </button>
      {open ? (
        <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-y-1 pl-5 font-mono text-small">
          {job.queue && (
            <>
              <dt className="text-muted-foreground">queue</dt>
              <dd>{job.queue}</dd>
            </>
          )}
          {job.jobId && (
            <>
              <dt className="text-muted-foreground">job_id</dt>
              <dd>
                <CopyValue value={job.jobId} />
              </dd>
            </>
          )}
          {job.attempt != null && (
            <>
              <dt className="text-muted-foreground">attempt</dt>
              <dd>
                <span className="text-syntax-number">{job.attempt}</span>
                {job.total != null && <span className="text-muted-foreground"> of {job.total}</span>}
              </dd>
            </>
          )}
          {job.waitMs != null && (
            <>
              <dt className="text-muted-foreground">queue_wait_ms</dt>
              <dd className="text-syntax-number">{job.waitMs}</dd>
            </>
          )}
          {job.retriesLeft != null && (
            <>
              <dt className="text-muted-foreground">retry</dt>
              <dd className="text-muted-foreground">1 field</dd>
              <dt className="pl-3 text-muted-foreground">retries_left</dt>
              <dd className="text-syntax-number">{job.retriesLeft}</dd>
            </>
          )}
          {job.final && (
            <>
              <dt className="text-muted-foreground">final</dt>
              <dd className="text-syntax-literal">true</dd>
            </>
          )}
        </dl>
      ) : (
        <>
          <span className="flex gap-1 pl-5 font-mono text-ink-2 text-small">
            {[job.queue, job.jobId && 'job_id'].filter(Boolean).join(' · ')}
            {job.jobId && <CopyValue value={job.jobId} />}
          </span>
          <span className="pl-5 font-mono text-[11.5px] text-ink-2 leading-4">
            {job.attempt != null && (
              <>
                <span className="text-muted-foreground">attempt </span>
                <span className="text-syntax-number">{job.attempt}</span>
                {'  '}
              </>
            )}
            {job.waitMs != null && (
              <>
                <span className="text-muted-foreground">queue_wait_ms </span>
                <span className="text-syntax-number">{job.waitMs}</span>
              </>
            )}
            {job.retriesLeft != null && (
              <>
                <br />
                <span className="text-muted-foreground">retry </span>
                {'{ retries_left: '}
                <span className="text-syntax-number">{job.retriesLeft}</span>
                {' }'}
              </>
            )}
            {job.final && job.retriesLeft == null && <span className="text-muted-foreground"> · final</span>}
          </span>
        </>
      )}
    </div>
  )
}

type Tone = 'ok' | 'warn' | 'err' | 'pending'
const DOT: Record<Tone, string> = {
  ok: 'bg-ok',
  warn: 'bg-warn',
  err: 'bg-err',
  pending: 'border border-faint border-dashed',
}

/** "Connected": the other lines that share this line's id, from the flow (03.5). */
function Connected({ line, story, onOpenFlow }: { line: LogLine; story: Story; onOpenFlow: () => void }) {
  const id = line.display_id
  const flow = useFlow({ line: line.id })
  const data = flow.data?.found ? flow.data : null
  const rows = useMemo(() => {
    if (!data) return []
    const me = story.job
    const out: { key: string; dot: Tone; name: ReactNode; detail: string; self: boolean }[] = []
    // Read as the story happened: the request first, then each attempt in order.
    const order = (l: LogLine) => {
      const s = storyOf(l)
      return [l.ts, s?.http ? 0 : 1, s?.job?.attempt ?? 0] as const
    }
    const sorted = [...data.flow.lines].sort((a, b) => {
      const [x, y] = [order(a), order(b)]
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
    })
    for (const l of sorted) {
      const s = storyOf(l)
      const p = rowParts(l)
      const self = l.id === line.id
      const bad = l.level === 'error' || l.level === 'fatal' || p.tone === 'err'
      const dot: Tone = bad ? 'err' : l.level === 'warn' ? 'warn' : 'ok'
      const sameJob = me && s?.job && (s.job.jobId ? s.job.jobId === me.jobId : s.flow === story.flow)
      if (sameJob && s?.job?.attempt != null) {
        const total = s.job.total ?? me?.total
        const left = s.job.retriesLeft
        out.push({
          key: String(l.id),
          dot,
          name: `Attempt ${s.job.attempt}${total ? ` of ${total}` : ''}`,
          detail: self
            ? `this line${left != null ? ` · retries left ${left}` : ''}`
            : `${bad ? 'failed' : 'ok'}${left != null ? ` · retries left ${left}` : ''}`,
          self,
        })
      } else {
        const kind = s?.http ? 'request' : s?.job ? 'job' : 'line'
        const outcome = s?.http?.status ?? (s?.job ? (bad ? 'failed' : 'ok') : p.outcome)
        const enq = me && kind === 'request' && !self ? ' · enqueued it' : ''
        const att = s?.job?.attempt != null ? ` · attempt ${s.job.attempt}` : ''
        out.push({
          key: String(l.id),
          dot,
          name: p.event ? <CopyValue value={p.event} /> : (p.name ?? l.msg),
          detail: self ? 'this line' : `${kind}${att}${outcome != null ? ` · ${outcome}` : ''}${enq}`,
          self,
        })
      }
    }
    // A job that will try again: its next attempt is still to come.
    const j = me
    const later = data.flow.lines.some((l: LogLine) => {
      const a = storyOf(l)?.job?.attempt
      return a != null && j?.attempt != null && a > j.attempt
    })
    if (j && !j.final && j.retriesLeft && j.attempt != null && !later)
      out.push({
        key: 'next',
        dot: 'pending',
        name: `Attempt ${j.attempt + 1} not written yet`,
        detail: '',
        self: false,
      })
    return out
  }, [data, line.id, story])
  const others = rows.filter((r) => !r.self && r.key !== 'next').length

  return (
    <section
      aria-label="Connected"
      className="flex flex-col gap-2 rounded-md bg-surface px-3 py-2.5 text-small dark:bg-card"
    >
      <div className="flex items-baseline justify-between">
        <h3 className="font-medium text-ui">Connected</h3>
        {id && <CopyValue value={id.value} className="font-mono text-[11px] text-muted-foreground" />}
      </div>
      {!id ? (
        <p className="text-muted-foreground">No request_id or job_id on this line, so it stands alone.</p>
      ) : flow.isPending ? (
        <p className="text-muted-foreground">Looking for lines that share {id.value}…</p>
      ) : others === 0 && !rows.some((r) => r.key === 'next') ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <span className="size-1.5 rounded-full bg-faint" /> No other lines carry {id.value}
        </p>
      ) : (
        rows.map((r) => (
          <div
            key={r.key}
            className={cn(
              'flex min-w-0 items-center gap-2',
              r.self && '-mx-1.5 rounded-xs bg-row-error px-1.5 py-[3px] text-err-ink',
              r.self && r.dot !== 'err' && 'bg-row-selected text-foreground',
            )}
          >
            <span className={cn('size-1.5 shrink-0 rounded-full', DOT[r.dot])} />
            <span className={cn('min-w-0 truncate font-mono', r.self && 'font-semibold font-sans')}>{r.name}</span>
            {r.detail && (
              <span className={cn('truncate', r.self ? 'text-inherit' : 'text-muted-foreground')}>{r.detail}</span>
            )}
          </div>
        ))
      )}
      <div className="flex items-center justify-between pt-0.5">
        <span className="text-muted-foreground">
          {data ? `${data.flow.line_count} ${data.flow.line_count === 1 ? 'line' : 'lines'} in this flow` : ''}
        </span>
        {id && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onOpenFlow()
            }}
            className="font-medium text-brand hover:underline"
          >
            Open flow →
          </button>
        )}
      </div>
    </section>
  )
}

/** One field in "All N fields", nested objects as indented rows (DS opened parts 1). */
function FieldRow({
  k,
  v,
  path,
  depth,
  fold,
  q,
  onFilter,
}: {
  k: string
  v: unknown
  path: string
  depth: number
  fold: boolean
  q: string
  onFilter: (c: string) => void
}) {
  const [open, setOpen] = useState(!fold)
  useEffect(() => setOpen(!fold), [fold])
  const [full, setFull] = useState(false)
  const nested = v !== null && typeof v === 'object' && !Array.isArray(v)
  const entries = nested ? Object.entries(v as Record<string, unknown>) : []
  const text = Array.isArray(v) ? JSON.stringify(v) : isRedacted(v) ? '[REDACTED]' : String(v)
  const long = !nested && text.length > 40
  const tone = valueTone(k, v)
  return (
    <>
      <div
        className="group/field flex min-h-7 items-center gap-3 rounded-xs pr-1 font-mono text-small hover:bg-hover"
        style={{ paddingLeft: depth * 16 + 4 }}
      >
        <span className="w-32 shrink-0 truncate text-muted-foreground">
          {k}
          {nested && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setOpen((o) => !o)
              }}
              className="ml-1 align-middle"
              aria-label={open ? `Fold ${k}` : `Open ${k}`}
            >
              <ChevronDownIcon className={cn('inline size-3 transition-transform', !open && '-rotate-90')} />
            </button>
          )}
        </span>
        <span className="min-w-0 flex-1">
          {nested ? (
            <span className="text-muted-foreground">
              {entries.length} {entries.length === 1 ? 'field' : 'fields'}
            </span>
          ) : copyable(k, v) ? (
            <CopyValue value={text} label={long && !full ? `${text.slice(0, 40)}…` : text} />
          ) : (
            <span className={cn('break-all', isRedacted(v) ? 'text-muted-foreground' : VALUE_TONE[tone])}>
              {long && !full ? `${text.slice(0, 40)}…` : text}
            </span>
          )}
          {long && !full && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setFull(true)
              }}
              className="ml-2 font-sans text-brand hover:underline"
            >
              Show full
            </button>
          )}
        </span>
        {!nested && (
          <span className="flex shrink-0 gap-0.5 opacity-0 group-hover/field:opacity-100">
            <button
              type="button"
              aria-label={`Filter ${path}`}
              onClick={(e) => {
                e.stopPropagation()
                onFilter(chip(path, v))
              }}
              className="rounded-xs p-1 text-muted-foreground hover:bg-canvas hover:text-foreground"
            >
              <FilterIcon className="size-3" />
            </button>
            <button
              type="button"
              aria-label={`Copy ${path}`}
              onClick={(e) => {
                e.stopPropagation()
                void copy(copyText(v), path)
              }}
              className="rounded-xs p-1 text-muted-foreground hover:bg-canvas hover:text-foreground"
            >
              <CopyIcon className="size-3" />
            </button>
          </span>
        )}
      </div>
      {nested &&
        open &&
        entries
          .filter(([ck, cv]) => matches(`${path}.${ck}`, cv, q))
          .map(([ck, cv]) => (
            <FieldRow
              key={ck}
              k={ck}
              v={cv}
              path={`${path}.${ck}`}
              depth={depth + 1}
              fold={fold}
              q={q}
              onFilter={onFilter}
            />
          ))}
    </>
  )
}

/** Keys and values both match the filter, nested ones too. */
function matches(path: string, v: unknown, q: string): boolean {
  if (!q) return true
  const n = q.toLowerCase()
  if (path.toLowerCase().includes(n)) return true
  if (v !== null && typeof v === 'object')
    return Object.entries(v as Record<string, unknown>).some(([k, x]) => matches(`${path}.${k}`, x, q))
  return String(v).toLowerCase().includes(n)
}

/** "All N fields", opened: the whole line, grouped by where each field comes from, searchable. */
function AllFields({ story, onFilter }: { story: Story; onFilter: (c: string) => void }) {
  const [q, setQ] = useState('')
  const [fold, setFold] = useState(false)
  const groups = story.groups
    .map((g) => ({ ...g, fields: g.fields.filter(([k, v]) => matches(k, v, q)) }))
    .filter((g) => g.fields.length > 0)
  const half = Math.ceil(groups.length / 2)
  const col = (gs: FieldGroup[]) => (
    <div className="flex min-w-0 flex-col gap-4">
      {gs.map((g) => (
        <section key={g.title} aria-label={g.title} className="flex flex-col gap-0.5">
          <h4 className="flex items-center gap-2 pb-1 text-small">
            <span className={cn('font-semibold', g.title === 'Error' && 'text-err-ink')}>{g.title}</span>
            <span className="rounded-full bg-track px-1.5 font-mono text-[11px] text-muted-foreground">
              {g.fields.length}
            </span>
            <span className="text-muted-foreground">{g.hint}</span>
          </h4>
          {g.fields.map(([k, v]) => (
            <FieldRow key={k} k={k} v={v} path={k} depth={0} fold={fold} q={q} onFilter={onFilter} />
          ))}
        </section>
      ))}
    </div>
  )
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keeps clicks inside from toggling the row
    <div
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      className="flex flex-col gap-3 rounded-lg bg-surface p-3 dark:bg-card"
    >
      <div className="flex items-center gap-3">
        <label className="flex h-8 w-60 items-center gap-2 rounded-lg bg-hover px-2.5 text-small">
          <SearchIcon className="size-3.5 text-muted-foreground" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Filter fields…"
            aria-label="Filter fields"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          />
          <Kbd>/</Kbd>
        </label>
        <span className="text-muted-foreground text-small">
          {story.count} fields in {story.groups.length} groups · keys and values both match
        </span>
        <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setFold((f) => !f)}>
          {fold ? 'Open nested' : 'Fold nested'}
        </Button>
      </div>
      {groups.length === 0 ? (
        <p className="py-3 text-center text-muted-foreground text-small">No field matches “{q}”.</p>
      ) : (
        <div className="grid grid-cols-2 gap-6">
          {col(groups.slice(0, half))}
          {col(groups.slice(half))}
        </div>
      )}
    </div>
  )
}

/** A line that isn't JSON: the raw text is the whole story (DS state E). */
function PlainText({ line }: { line: LogLine }) {
  const bytes = new TextEncoder().encode(line.raw).length
  return (
    <div data-testid="row-preview" className="flex flex-col gap-3 pt-1.5 pr-[18px] pb-[18px] pl-[114px]">
      <div className="flex flex-col gap-2 rounded-lg bg-surface p-3 dark:bg-card">
        <div className="flex items-center justify-between text-small">
          <span className="text-muted-foreground">Plain text · no fields to show</span>
          <span className="font-mono text-muted-foreground">
            {line.source} · {bytes} bytes
          </span>
        </div>
        <pre className="whitespace-pre-wrap break-all font-mono text-ui">{line.raw}</pre>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground text-small">Lines that aren't JSON are kept exactly as written.</span>
        <span className="flex-1" />
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex">
                <Button size="sm" variant="outline" disabled={!line.display_id}>
                  Open flow
                  {!line.display_id && <span className="text-muted-foreground">no request_id on this line</span>}
                </Button>
              </span>
            }
          />
          <TooltipContent>A flow needs a request_id or job_id to stitch on.</TooltipContent>
        </Tooltip>
        <Button size="sm" onClick={() => void copy(line.raw, 'line')}>
          <CopyIcon /> Copy line
        </Button>
      </div>
    </div>
  )
}

/**
 * The open row (03.5, DS "expanded row · 5 states" and "opened parts"): the head pill,
 * what it recorded, in and out or the job, what it's connected to, every field, and the actions.
 */
export function RowStory({ line, actions }: { line: LogLine; actions: StoryActions }) {
  const story = useMemo(() => storyOf(line), [line])
  const [io, setIo] = useState(false)
  const [queue, setQueue] = useState(false)
  const [all, setAll] = useState(false)
  // Esc folds an opened request / response back before it closes the row.
  useEffect(() => {
    if (!io && !queue) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      e.preventDefault()
      setIo(false)
      setQueue(false)
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [io, queue])

  if (!story) return <PlainText line={line} />
  const { pill, http, job } = story
  const slowTone = story.slow ? 'text-warn-ink' : story.pill?.tone === 'err' ? 'text-err-ink' : 'text-foreground'
  const filterBy = () =>
    actions.onFilter(
      story.flow
        ? chip('flow', story.flow)
        : line.display_id
          ? chip(line.display_id.key, line.display_id.value)
          : chip('source', line.source),
    )

  return (
    <div data-testid="row-preview" className="flex flex-col gap-[18px] pt-1.5 pr-[18px] pb-[18px] pl-[114px]">
      {/* How it ended. */}
      <div className="flex h-7 min-w-0 items-center gap-2.5">
        {pill && (
          <span
            className={cn(
              'flex h-6 shrink-0 items-center rounded-full px-[9px] font-medium text-small',
              TONE_PILL[pill.tone],
            )}
          >
            {pill.label}
          </span>
        )}
        {story.flow && <CopyValue value={story.flow} className="font-medium font-mono text-[14px] leading-[18px]" />}
        {story.duration != null && (
          <>
            <span className="text-faint">·</span>
            <span className={cn('text-[14px] leading-[18px]', slowTone)}>{dur(story.duration)}</span>
          </>
        )}
        {story.goal != null && story.duration != null && (
          <>
            <span className="text-muted-foreground text-small">goal {dur(story.goal)}</span>
            <span aria-hidden className="relative h-1 w-14 rounded-full bg-track">
              <span
                className={cn(
                  'absolute inset-y-0 left-0 rounded-full',
                  story.duration > story.goal ? 'bg-warn' : 'bg-ok',
                )}
                style={{ width: `${Math.min(100, (story.duration / Math.max(story.goal, story.duration)) * 100)}%` }}
              />
              <span
                className="absolute -top-0.5 h-2 w-px bg-ink-2"
                style={{ left: `${(story.goal / Math.max(story.goal, story.duration)) * 100}%` }}
              />
            </span>
          </>
        )}
        <span className="flex-1" />
        {story.kept && (
          <span className="flex h-[22px] shrink-0 items-center rounded-xs bg-track px-2 font-mono text-[11px] text-muted-foreground">
            kept: {story.kept}
          </span>
        )}
      </div>

      {io && http ? (
        <InOutOpen http={http} duration={story.duration} onClose={() => setIo(false)} />
      ) : (
        // Expanded row · in and out across (DS workshop, variant 3): the fields take the full
        // width, then request, response (or the job) and connected sit side by side under them,
        // so a line that records little leaves no gap beside a tall column.
        <div className="flex flex-col gap-4">
          <Recorded story={story} onFilter={actions.onFilter} />
          <aside
            aria-label={job ? 'The job' : 'In and out'}
            className="flex items-stretch gap-1.5 *:min-w-0 *:flex-1 *:basis-0"
          >
            {job ? (
              <QueueCard job={job} open={queue} onToggle={() => setQueue((o) => !o)} />
            ) : http ? (
              <InOutFolded http={http} onOpen={() => setIo(true)} />
            ) : null}
            <Connected line={line} story={story} onOpenFlow={() => actions.onOpenFlow(line)} />
          </aside>
        </div>
      )}

      <div className="flex items-center gap-2 border-line border-t pt-3">
        <button
          type="button"
          aria-expanded={all}
          onClick={(e) => {
            e.stopPropagation()
            setAll((a) => !a)
          }}
          className="flex h-[30px] items-center gap-1.5 rounded-full pr-2.5 pl-2 font-medium text-ink-2 text-ui hover:bg-canvas"
        >
          {all ? <ChevronDownIcon className="size-3" /> : <ChevronRightIcon className="size-3" />}
          {all ? 'Hide fields' : `All ${story.count} fields`}
          {all && <span className="rounded-full bg-track px-1.5 font-mono text-[11px]">{story.count}</span>}
        </button>
        <span className="flex-1" />
        <Button size="sm" onClick={() => actions.onOpenFlow(line)}>
          Open flow
          <Kbd className="bg-white/15 text-primary-foreground">
            <CornerDownLeftIcon />
          </Kbd>
        </Button>
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="inline-flex">
                <Button size="sm" variant="outline" onClick={() => actions.onOpenDiagram(line)}>
                  Diagram
                  <Kbd>D</Kbd>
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
        <Button size="sm" variant="outline" onClick={() => actions.onCopy(line)}>
          Copy JSON
        </Button>
        <Button size="sm" variant="outline" onClick={filterBy}>
          Filter by value
        </Button>
      </div>
      {all && <AllFields story={story} onFilter={actions.onFilter} />}
    </div>
  )
}
