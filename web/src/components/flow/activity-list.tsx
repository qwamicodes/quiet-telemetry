import { MaximizeIcon, MinimizeIcon, RefreshCwIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Kbd } from '@/components/ui/kbd'
import type { CorrId, LogLine } from '@/gen'
import {
  type Activity,
  type Attempt,
  activityCounts,
  attemptBackoff,
  buildActivity,
  type JobRow,
  type OtherRow,
  type RequestRow,
  retryDelays,
  type Tone,
} from '@/lib/activity'
import { fmtDuration } from '@/lib/flow'
import { fmtTime } from '@/lib/format'
import { cn } from '@/lib/utils'

/*
 * soft · flow timeline (DS "Flow timeline · states"): a time column (92), a rail
 * (20) and the content, 12 apart. Nodes are coloured by outcome; the rail runs from
 * the first node to the queue note and never past it.
 */

/** Row timings read `350 ms`, a space before the unit (04.1 … 04.3). */
const dur = (ms: number | null | undefined) => fmtDuration(ms).replace(/^(\d+(?:\.\d+)?)(ms|s)$/, '$1 $2')

const DOT: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-warn', err: 'bg-err', muted: 'bg-faint' }
const HALO: Record<Tone, string> = { ok: 'bg-ok-bg', warn: 'bg-warn-bg', err: 'bg-err-bg', muted: 'bg-track' }
const RING: Record<Tone, string> = { ok: 'ring-ok-bg', warn: 'ring-warn-bg', err: 'ring-err-bg', muted: 'ring-track' }
const EDGE: Record<Tone, string> = { ok: 'border-ok', warn: 'border-warn', err: 'border-err', muted: 'border-faint' }
const PILL: Record<Tone, string> = {
  ok: 'bg-ok-bg text-ok-ink',
  warn: 'bg-warn-bg text-warn-ink',
  err: 'bg-err-bg text-err-ink',
  muted: 'bg-track text-muted-foreground',
}
const SELECTED_RING = 'ring-[1.5px] ring-brand ring-offset-2 ring-offset-card'

type NodeKind = 'halo' | 'solid' | 'hollow' | 'square'

/** 12px: trigger and job a tinted halo with a 6px dot; attempts solid with a 2px tinted ring; children 10px hollow. */
function Node({ kind, tone, selected }: { kind: NodeKind; tone: Tone; selected?: boolean }) {
  if (kind === 'square') return <span className="size-2.5 shrink-0 rounded-[3px] bg-faint" />
  if (kind === 'hollow')
    return <span className={cn('size-2.5 shrink-0 rounded-full border-[1.5px] bg-card', EDGE[tone])} />
  if (kind === 'solid')
    return (
      <span
        className={cn('size-2 shrink-0 rounded-full', DOT[tone], selected ? SELECTED_RING : cn('ring-2', RING[tone]))}
      />
    )
  return (
    <span
      className={cn(
        'flex size-3 shrink-0 items-center justify-center rounded-full',
        HALO[tone],
        selected && SELECTED_RING,
      )}
    >
      <span className={cn('size-1.5 rounded-full', DOT[tone])} />
    </span>
  )
}

/** Outcome pill: a leading dot; error codes and statuses in mono, job states in sans. */
function Pill({ tone, mono, children }: { tone: Tone; mono?: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full py-0.5 pr-2 pl-[7px] leading-4',
        mono ? 'font-mono text-[11px]' : 'font-medium text-small',
        PILL[tone],
      )}
    >
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', DOT[tone])} />
      {children}
    </span>
  )
}

/** A clickable timeline row: hover fills it, selection tints it, radius 10. The trigger card is always filled. */
function Card({
  label,
  selected,
  filled,
  onClick,
  children,
}: {
  label: string
  selected: boolean
  filled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        'relative flex min-w-0 flex-1 items-center gap-3 rounded-row px-3 py-2',
        filled ? 'bg-hover' : 'hover:bg-hover',
        selected && 'bg-row-selected hover:bg-row-selected',
      )}
    >
      <button
        type="button"
        aria-label={label}
        aria-pressed={selected}
        onClick={onClick}
        className="absolute inset-0 rounded-row outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
      />
      {children}
    </div>
  )
}

function Titles({ title, sub, medium }: { title: ReactNode; sub: ReactNode; medium?: boolean }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className={cn('truncate font-mono text-[13px] text-foreground leading-[18px]', medium && 'font-medium')}>
        {title}
      </span>
      <span className="truncate whitespace-pre font-mono text-[11px] text-muted-foreground leading-4">{sub}</span>
    </span>
  )
}

interface Item {
  key: string
  /** The time column: a role (`Trigger`), a timestamp, a wait (`+2s`) or nothing. */
  lane?: ReactNode
  laneStyle?: 'role' | 'time' | 'wait'
  node?: { kind: NodeKind; tone: Tone; selected?: boolean }
  /** A wait segment: dashed rail, fixed height. */
  wait?: number
  minH: number
  content: ReactNode
}

const LANE = {
  role: 'font-sans text-muted-foreground text-small',
  time: 'font-mono text-[11px] text-ink-2',
  wait: 'font-mono text-[11px] text-faint',
}

const time = (l: LogLine) => fmtTime(l.ts).slice(0, 12)

/** `+2s`, `+800ms`. */
const short = (ms: number) => (ms >= 1000 ? `${Math.round(ms / 100) / 10}s` : `${ms}ms`)

function Timeline({ items }: { items: Item[] }) {
  // A link is dashed when either end is a wait, so the gap reads as one dashed stretch.
  const link = (i: number) =>
    i < 0 || i >= items.length - 1 ? 'none' : items[i].wait || items[i + 1].wait ? 'dashed' : 'solid'
  const seg = (k: string) =>
    k === 'none'
      ? 'w-px flex-1'
      : k === 'dashed'
        ? 'w-0 flex-1 border-faint border-l border-dashed'
        : 'w-px flex-1 bg-sunken'
  return (
    <div className="flex flex-col px-5 pt-4 pb-3">
      {items.map((it, i) => (
        <div key={it.key} className="flex gap-3" style={{ minHeight: it.wait ?? it.minH }}>
          <span className={cn('w-[92px] shrink-0 self-center text-right', LANE[it.laneStyle ?? 'role'])}>
            {it.lane}
          </span>
          <span aria-hidden className="flex w-5 shrink-0 flex-col items-center">
            {it.wait ? (
              <span className={seg('dashed')} />
            ) : (
              <>
                <span className={seg(link(i - 1))} />
                {it.node ? <Node {...it.node} /> : <span className={seg(link(i - 1) === 'none' ? 'none' : 'solid')} />}
                <span className={seg(link(i))} />
              </>
            )}
          </span>
          <div className="flex min-w-0 flex-1 items-center">{it.content}</div>
        </div>
      ))}
    </div>
  )
}

/** A plain line beside the rail: wait text, a section heading, the queue note. */
function Plain({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'ink' }) {
  return (
    <p
      className={cn(
        'flex items-center gap-1.5 px-3 py-2 text-small [&_svg]:size-3.5',
        tone === 'ink' ? 'text-ink-2' : 'text-muted-foreground',
      )}
    >
      {children}
    </p>
  )
}

/** `1 attempt`, `3 attempts`; nothing for a job the queue only reported. */
function attemptsText(j: JobRow): string | null {
  const n = j.attempts.filter((a) => a.n != null || a.duration != null).length
  return n ? `${n} ${n === 1 ? 'attempt' : 'attempts'}` : null
}

/**
 * Flow's default view (v0.1.1-04.1 … 04.5): what started the flow, the job,
 * each attempt and the wait between them, child jobs, then the queue note.
 * Timing shows the timeline and graph instead.
 */
export function ActivityList({
  lines,
  opened,
  selected,
  onSelect,
  timing,
  onTiming,
  full = false,
  onFull,
  window = '24h',
  scope,
}: {
  /** Replaces `last 24h` in the footer (a flow from retained history: `12 Nov · retained history`). */
  scope?: string
  /** Full screen (04.17): the activity list and inspector cover the app. */
  full?: boolean
  onFull?: () => void
  /** The flow window for the footer (`last 24h`). */
  window?: string
  lines: LogLine[]
  opened: CorrId | null
  selected: number
  onSelect: (lineId: number) => void
  timing: boolean
  onTiming: (on: boolean) => void
}) {
  const a: Activity = buildActivity(lines, opened)
  const jobs = a.main.filter((r): r is JobRow => r.kind === 'job')
  const requestId = lines.flatMap((l) => l.ids).find((i) => i.key === 'request_id')
  // With child jobs (04.3) the request that started it all leads the list and the counts.
  const parentage = jobs.some((j) => j.children.length > 0)
  const queue = jobs.find((j) => j.queue)?.queue
  const items: Item[] = []

  const request = (r: RequestRow, trigger: boolean) =>
    items.push({
      key: `r${r.line.id}`,
      lane: trigger ? 'Trigger' : time(r.line),
      laneStyle: trigger ? 'role' : 'time',
      node: { kind: 'halo', tone: r.tone, selected: r.line.id === selected },
      minH: 52,
      content: (
        <Card
          label={`${r.method} ${r.path}`}
          selected={r.line.id === selected}
          filled={trigger}
          onClick={() => onSelect(r.line.id)}
        >
          <Titles
            title={`${r.method} ${r.path}`}
            sub={[r.line.source, r.flow ?? r.line.display_id?.value, r.duration != null && dur(r.duration)]
              .filter(Boolean)
              .join(' · ')}
          />
          <Pill tone={r.tone} mono>
            {r.label}
          </Pill>
          {trigger && queue && <span className="shrink-0 text-ink-2 text-small">→ enqueued on {queue}</span>}
          {!trigger && (
            <span className="w-14 shrink-0 text-right font-mono text-[11px] text-muted-foreground">
              {dur(r.duration)}
            </span>
          )}
        </Card>
      ),
    })

  const attempt = (x: Attempt, j: JobRow) => {
    const finalTag =
      x.final && (x.tone === 'ok' ? 'Final · completed' : j.state === 'failed' ? 'Final · no retries left' : null)
    items.push({
      key: `a${x.line.id}`,
      lane: time(x.line),
      laneStyle: 'time',
      node: { kind: 'solid', tone: x.tone, selected: x.line.id === selected },
      minH: 52,
      content: (
        <Card label={x.title} selected={x.line.id === selected} onClick={() => onSelect(x.line.id)}>
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <span className="truncate font-medium text-[13px] text-foreground">{x.title}</span>
            {finalTag && (
              <span className="shrink-0 rounded-full bg-sunken px-2 py-0.5 font-medium text-[11px] text-ink-2 leading-4">
                {finalTag}
              </span>
            )}
          </span>
          <Pill tone={x.tone} mono>
            {x.detail ?? x.line.level ?? 'log'}
          </Pill>
          <span className="w-14 shrink-0 text-right font-mono text-[11px] text-muted-foreground">
            {dur(x.duration)}
          </span>
        </Card>
      ),
    })
  }

  const wait = (key: string, ms: number | null, text?: string) =>
    items.push({
      key,
      lane: ms != null ? `+${short(ms)}` : undefined,
      laneStyle: 'wait',
      // 24px a second (+2s = 48); a wait we can't back keeps a fixed 36.
      wait: ms != null ? Math.min(144, Math.max(36, (ms / 1000) * 24)) : 36,
      minH: 36,
      content: (
        <Plain>
          <RefreshCwIcon />
          {text ?? (ms != null ? `Waited ${short(ms)} before retry` : 'Retried · wait shown in Timing')}
        </Plain>
      ),
    })

  const job = (j: JobRow, depth: number) => {
    const head = j.attempts[j.attempts.length - 1].line
    const inside = j.attempts.some((x) => x.line.id === selected)
    // A job that finished first time reads as one row (04.1); retries and open outcomes show each attempt.
    const showAttempts = depth === 0 && (j.attempts.length > 1 || j.state !== 'completed')
    const done = j.state === 'completed' || j.state === 'completed_after_retry'
    items.push({
      key: `j${j.key}`,
      lane: depth === 0 ? 'Job' : undefined,
      node:
        depth === 0
          ? { kind: 'halo', tone: j.tone, selected: !showAttempts && inside }
          : { kind: 'hollow', tone: done ? 'ok' : 'muted' },
      minH: depth === 0 ? 60 : 52,
      content: (
        <Card label={`${j.flow} job ${j.jobId}`} selected={!showAttempts && inside} onClick={() => onSelect(head.id)}>
          {depth > 0 && <span className="shrink-0 font-mono text-faint text-small">↳</span>}
          <Titles
            medium
            title={j.flow}
            // A child job (04.3) reads `stock-1182 · inventory · 1 attempt`; a top-level job keeps its source.
            sub={
              depth > 0
                ? [j.jobId, j.queue, attemptsText(j)].filter(Boolean).join(' · ')
                : [j.source, j.queue, j.jobId].filter(Boolean).join(' · ')
            }
          />
          <Pill tone={j.tone}>{j.label}</Pill>
          <span className="shrink-0 text-right font-mono text-[11px] text-muted-foreground">
            {j.exec != null ? (
              <>
                Exec {dur(j.exec)}
                {j.lastN != null && ` · #${j.lastN}`}
              </>
            ) : (
              '–'
            )}
          </span>
        </Card>
      ),
    })
    if (showAttempts) {
      j.attempts.forEach((x, i) => {
        if (i > 0) wait(`w${x.line.id}`, attemptBackoff(j.attempts[i - 1]))
        attempt(x, j)
      })
      if (j.state === 'retry_scheduled') {
        // DS D: the next attempt is a hollow pending node until the worker writes it.
        const last = j.attempts[j.attempts.length - 1]
        wait(`w${j.key}-next`, null, 'Waiting to retry')
        items.push({
          key: `p${j.key}`,
          lane: '—',
          laneStyle: 'wait',
          node: { kind: 'hollow', tone: 'muted' },
          minH: 44,
          content: <Plain>Attempt {last.n != null ? last.n + 1 : j.attempts.length + 1} · not written yet</Plain>,
        })
      }
    }
    if (depth === 0 && j.children.length > 0) {
      items.push({
        key: `c${j.key}`,
        lane: 'Child jobs',
        minH: 36,
        content: <Plain>Queue relationships confirmed · children progress independently</Plain>,
      })
      for (const c of j.children) job(c, depth + 1)
    }
  }

  const other = (o: OtherRow) =>
    items.push({
      key: `o${o.line.id}`,
      lane: time(o.line),
      laneStyle: 'time',
      node: { kind: 'solid', tone: o.tone, selected: o.line.id === selected },
      minH: 52,
      content: (
        <Card label={o.title} selected={o.line.id === selected} onClick={() => onSelect(o.line.id)}>
          <Titles title={o.title} sub={`${o.line.source} · application log`} />
          <Pill tone={o.tone} mono>
            {o.line.level ?? 'log'}
          </Pill>
        </Card>
      ),
    })

  // What started it first: the related request when a job was opened (04.2, 04.3), else the request itself.
  for (const r of a.related) request(r, true)
  for (const r of a.main) {
    if (r.kind === 'request') request(r, jobs.length > 0)
    else job(r, 0)
  }
  for (const o of a.other) other(o)

  // The queue note is always last: what the queue confirmed and where timing lives.
  const note = parentage
    ? `Children run independently. Parent completion does not complete its children.${
        jobs.some((j) => j.children.some((c) => c.state === 'queued')) ? ' Queued is confirmed by the queue.' : ''
      }`
    : jobs.length > 0 && opened?.key === 'job_id'
      ? `${
          jobs[0].state === 'failed'
            ? 'Queue confirms terminal failure.'
            : jobs[0].state === 'not_observed'
              ? 'No completion observed for the last attempt; its state is unknown.'
              : jobs[0].state === 'retry_scheduled'
                ? 'Queue holds the job for its next attempt.'
                : 'Attempts as the queue numbered them.'
        }${retryDelays(jobs[0]) ? ` Retry delays: ${retryDelays(jobs[0])}.` : ''} Timing shows queue and execution measurements.`
      : a.requests > 0 && jobs.length > 0 && requestId
        ? `Related by request_id ${requestId.value}. Queue timing is available in Timing.`
        : null
  if (note)
    items.push({
      key: 'queue',
      lane: 'Queue',
      node: { kind: 'square', tone: 'muted' },
      minH: 44,
      content: <Plain tone="ink">{note}</Plain>,
    })

  const pill =
    'flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 text-foreground text-small outline-none hover:bg-sunken focus-visible:ring-2 focus-visible:ring-ring/35 aria-pressed:bg-foreground aria-pressed:text-background [&_svg]:size-3.5'
  return (
    <section aria-label="Activity" className="flex min-h-0 flex-1 flex-col overflow-clip rounded-2xl bg-card">
      <header className="flex h-10 shrink-0 items-center gap-2 border-b px-5">
        <span className="flex-1 text-foreground text-small">
          Activity · {activityCounts(a, { related: parentage })}
        </span>
        <button type="button" aria-pressed={timing} onClick={() => onTiming(!timing)} className={cn(pill, 'bg-canvas')}>
          Timing
        </button>
        {onFull && (
          <button type="button" aria-pressed={full} onClick={onFull} className={cn(pill, 'bg-canvas')}>
            {full ? <MinimizeIcon /> : <MaximizeIcon />}
            {full ? 'Exit full screen' : 'Full screen'}
            {full && <Kbd className="ml-1">Esc</Kbd>}
          </button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Timeline items={items} />
      </div>
      <footer className="shrink-0 border-t px-5 py-2.5 font-mono text-[11px] text-muted-foreground">
        {parentage
          ? 'Execution times belong to the selected attempt · open Timing for wait and total'
          : opened?.key === 'job_id' && jobs[0]
            ? `Scope: ${jobs[0].source}${jobs[0].queue ? ` / ${jobs[0].queue}` : ''} · ${
                jobs[0].state === 'not_observed'
                  ? 'no queue lifecycle evidence yet'
                  : 'queue lifecycle evidence available'
              }`
            : `${a.completions} completion ${a.completions === 1 ? 'event' : 'events'} · ${scope ?? `last ${window}`} · select a row to inspect its event`}
      </footer>
    </section>
  )
}
