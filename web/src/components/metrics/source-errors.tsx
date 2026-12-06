import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { CheckIcon } from 'lucide-react'
import { useState } from 'react'
import { ComputedFrom } from '@/components/metrics/computed-from'
import { CELL_TONE, CellPair, type Column, DataTable } from '@/components/metrics/data-table'
import { type ErrorGroup, ErrorGroupPanel } from '@/components/metrics/error-group-panel'
import { PillToggle } from '@/components/metrics/pill-toggle'
import { type Range, RangePicker } from '@/components/metrics/range-picker'
import { TrendBars } from '@/components/metrics/trend-bars'
import { Button } from '@/components/ui/button'
import type { ErrorGroupDetail, ErrorGroupRow, SourceErrors } from '@/gen'
import { fmtAgo, fmtClock, fmtCount, fmtDay } from '@/lib/format'
import { fmtMs, type MetricsWindow, useErrorGroup, useMuteGroup, useSourceErrors } from '@/lib/metrics-api'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

const sourceRoute = getRouteApi('/sources/$name')

const DAY = 86_400_000

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()

/** `14:07:31`. */
function fmtSeconds(ts: number) {
  const d = new Date(ts)
  return `${fmtClock(ts)}:${String(d.getSeconds()).padStart(2, '0')}`
}

/** First seen: `09:12` today, else `Nov 18`. */
const fmtFirst = (ts: number, now = Date.now()) => (sameDay(ts, now) ? fmtClock(ts) : fmtDay(ts))

/** Where a window starts: `09:12`, `yesterday 14:00`, `Dec 1 14:00`. */
function fmtStart(ts: number, now = Date.now()) {
  if (sameDay(ts, now)) return fmtClock(ts)
  if (sameDay(ts, now - DAY)) return `yesterday ${fmtClock(ts)}`
  return `${fmtDay(ts)} ${fmtClock(ts)}`
}

const plural = (n: number, one: string, many = `${one}s`) => `${fmtCount(n)} ${n === 1 ? one : many}`

/** "in the last hour", "in the last 24 hours", "in this window". */
const WINDOW_TEXT: Record<Range, string> = {
  '1h': 'the last hour',
  '6h': 'the last 6 hours',
  '24h': 'the last 24 hours',
  '7d': 'the last 7 days',
}

/** The row's second line: where it comes from, how many routes, which status. */
function rowNote(g: ErrorGroupRow, now = Date.now()) {
  const parts = [g.sub]
  // Requests name their routes and status; a job's flow is already in `sub`.
  if (g.kind !== 'status' && g.status != null) {
    if (g.routes > 0) parts.push(plural(g.routes, 'route'))
    parts.push(String(g.status))
  }
  if (g.mute) parts.push(`muted by ${g.mute.by} ${fmtAgo(g.mute.at, now)}`)
  return parts.join(' · ')
}

const columns: Column<ErrorGroupRow>[] = [
  { id: 'error', header: 'Error', cell: (g) => <CellPair stacked main={g.title} note={rowNote(g)} /> },
  { id: 'events', header: 'events', width: 48, align: 'right', cell: (g) => fmtCount(g.events) },
  {
    id: 'trend',
    header: '24h',
    width: 84,
    cell: (g) => (
      <TrendBars
        size="mini"
        tone={g.mute ? 'muted' : 'err'}
        label={`${g.title}, over the window`}
        values={g.histogram}
      />
    ),
  },
  {
    id: 'first',
    header: 'first',
    width: 56,
    align: 'right',
    cell: (g) => <span className={cn('text-small', CELL_TONE.muted)}>{fmtFirst(g.first_seen)}</span>,
  },
  {
    id: 'last',
    header: 'last',
    width: 64,
    align: 'right',
    cell: (g) => <span className="text-small">{fmtSeconds(g.last_seen)}</span>,
  },
]

const SAMPLE_ROW: ErrorGroupRow = {
  fp: 'fp_000000',
  kind: 'stack',
  title: 'TypeError: Cannot read properties of undefined',
  sub: 'src/reports/build.ts:118',
  events: 41,
  histogram: Array.from({ length: 24 }, (_, i) => (i > 16 ? 6 : 1)),
  first_seen: 0,
  last_seen: 0,
  routes: 1,
  status: 500,
  mute: null,
}

const SAMPLE_GROUP: ErrorGroup = {
  badge: 'error',
  meta: 'fp_000000 · 41 events · since 09:12',
  title: 'Cannot read properties of undefined (reading lineItems)',
  histogram: Array.from({ length: 48 }, (_, i) => (i > 36 ? 6 : 1)),
  window: ['yesterday 14:00', 'now'],
  evidence: { kind: 'frames', title: 'Top frames · from error.stack', frames: 'TypeError\n  at a\n  at b' },
  affected: [['GET /api/v1/reports/:id', '41 · 500']],
  latest: { at: '14:07:31', id: 'req_000000', note: '3.4s' },
}

const NOTE: Record<ErrorGroupRow['kind'], (status: number | null) => string | null> = {
  stack: () => null,
  no_stack: () =>
    'Grouped by error name, message and flow, since there is no stack frame. Stacks are on outside production (LOG_STACK); the code and details above are usually enough.',
  status: (s) =>
    `The handler answered ${s ?? '5xx'} without recording why, so quiet can only group it by route and status. Record the error where the ${s ?? '5xx'} is returned (logging phase 05, error shape) and it gets its own group with a name and message.`,
  message: () =>
    'Grouped by message and flow: the line is at level error but carries no error object. Record one (logging phase 05, error shape) and it is grouped by name and message.',
}

/** The panel's view of a group, from the server's detail. */
function toPanel(d: ErrorGroupDetail, w: { from: number; to: number; zoomed: boolean }): ErrorGroup {
  const g = d.group
  const now = Date.now()
  const status = g.kind === 'status'
  const when = g.mute
    ? `muted ${fmtDay(g.mute.at)} by ${g.mute.by}`
    : g.kind === 'stack'
      ? `since ${fmtFirst(g.first_seen, now)}`
      : `first seen ${fmtFirst(g.first_seen, now)}`
  const affected: [string, string][] = []
  const total = d.affected.reduce((a, r) => a + r.events, 0)
  const top = d.affected[0]
  if (d.affected.length > 2 && top) {
    affected.push([
      `${d.affected.length} routes · mostly ${top.route}`,
      [fmtCount(total), g.status].filter((x) => x != null).join(' · '),
    ])
  } else {
    for (const r of d.affected)
      affected.push([r.route, [fmtCount(r.events), r.status].filter((x) => x != null).join(' · ')])
  }
  if (d.common)
    affected.push([`common field: ${d.common.key} = ${d.common.value}`, `${d.common.count} of ${d.common.of}`])
  const l = d.latest
  return {
    badge: status ? String(g.status ?? '5xx') : 'error',
    meta: [status ? 'route+status' : g.fp, plural(g.events, 'event'), when].join(' · '),
    title: g.title,
    histogram: d.histogram,
    window: [fmtStart(w.from, now), w.zoomed ? fmtClock(w.to) : 'now'],
    evidence: d.frames
      ? { kind: 'frames', title: 'Top frames · from error.stack', frames: d.frames }
      : {
          kind: 'fields',
          title: status
            ? `What the line says · a ${g.status ?? '5xx'} with no error object`
            : g.kind === 'message'
              ? 'What the line says · no error object on these lines'
              : 'What the line says · no error.stack on these lines',
          fields: d.fields,
          note: NOTE[g.kind](g.status) ?? undefined,
        },
    affected,
    latest: {
      at: l ? fmtSeconds(l.at) : '—',
      id: l?.flow_id ?? (l ? `line ${l.line_id}` : '—'),
      note:
        [l?.duration_ms != null ? fmtMs(l.duration_ms) : null, l?.version ? `deploy ${l.version.slice(0, 7)}` : null]
          .filter(Boolean)
          .join(' · ') || undefined,
    },
    muted: g.mute
      ? {
          note: `Muted by ${g.mute.by} on ${fmtDay(g.mute.at)}${g.mute.note ? `: “${g.mute.note}”` : ''}. Comes back if it doubles.`,
          reopenAt: d.reopen_per_bar ?? undefined,
        }
      : undefined,
  }
}

/** A stream filter that finds the group's lines. */
function streamFilter(d: ErrorGroupDetail): string | undefined {
  const g = d.group
  if (g.kind === 'status') {
    const path = d.affected[0]?.route.split(' ').pop()
    return [g.status != null ? `status_code:${g.status}` : null, path ? `request.route:"${path}"` : null]
      .filter(Boolean)
      .join(' ')
  }
  const msg = d.latest?.message
  return msg ? `error.message:"${msg.replace(/"/g, '')}"` : undefined
}

/**
 * portal · soft · v0.2 03 → a source's Errors tab: where the groups come
 * from, the groups table (Open / Muted) and the open group's panel (03.1–03.4),
 * or "No errors" when the window has none (03.5).
 */
export function SourceErrorsTab({
  name,
  range,
  zoom,
}: {
  name: string
  range: Range
  zoom?: { from: number; to: number }
}) {
  const navigate = sourceRoute.useNavigate()
  const go = useNavigate()
  const { group: picked, list } = sourceRoute.useSearch()
  const showMuted = list === 'muted'
  const w: MetricsWindow = { range, zoom }
  const q = useSourceErrors(name, w)
  const e = q.data
  const loading = !e
  const rows = e ? (showMuted ? e.muted : e.open) : [SAMPLE_ROW, SAMPLE_ROW, SAMPLE_ROW]
  const [closed, setClosed] = useState(false)
  const selected = closed ? undefined : picked && rows.some((r) => r.fp === picked) ? picked : rows[0]?.fp
  const detail = useErrorGroup(name, e ? selected : undefined, w).data
  const mute = useMuteGroup(name)
  const setRange = (r: Range) =>
    navigate({
      search: (x) => ({ ...x, window: r === '1h' ? undefined : r, from: undefined, to: undefined }),
      replace: true,
    })
  const windowText = zoom ? 'this window' : WINDOW_TEXT[range]
  const none = e && e.open.length === 0 && !showMuted

  const computed = none
    ? `error lines grouped by fingerprint · 0 events in ${zoom ? 'this window' : `the last ${range}`}`
    : [
        `error lines grouped by fingerprint: error.name + error.message with ids and numbers stripped + first app stack frame, or flow when there is no stack`,
        e
          ? e.muted_events > 0
            ? `${fmtCount(e.open_events)} open events, ${fmtCount(e.muted_events)} muted in ${zoom ? 'the window' : range}`
            : `${plural(e.open_events, 'event')} in ${zoom ? 'the window' : range}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ')

  const toggleMute = async (d: ErrorGroupDetail) => {
    const g = d.group
    const muting = !g.mute
    try {
      await mute.mutateAsync({ fp: g.fp, mute: muting })
      toast.success(muting ? 'Group muted' : 'Group unmuted', {
        description: muting
          ? 'It leaves Open and the tab count, and comes back if its rate doubles or it shows up on a new version.'
          : 'It is back in Open.',
      })
      if (muting && !showMuted) navigate({ search: (x) => ({ ...x, group: undefined }), replace: true })
    } catch (err) {
      toast.error(muting ? 'Could not mute the group' : 'Could not unmute the group', {
        description: (err as Error).message,
      })
    }
  }

  const openLatest = (d: ErrorGroupDetail) => {
    const l = d.latest
    if (!l) return
    if (l.flow_id) go({ to: '/flow/$id', params: { id: l.flow_id } })
    else go({ to: '/line/$lineId', params: { lineId: l.line_id } })
  }

  return (
    <div className="flex flex-col gap-3">
      <ComputedFrom aside={<RangePicker value={zoom ? null : range} onChange={setRange} />}>{computed}</ComputedFrom>

      {none ? (
        <NoErrors
          e={e}
          windowText={windowText}
          showDay={!zoom && range !== '24h' && range !== '7d' && e.groups_24h > 0}
          onDay={() => setRange('24h')}
          onMuted={() => navigate({ search: (x) => ({ ...x, list: 'muted', group: undefined }), replace: true })}
        />
      ) : (
        <div className="flex items-start gap-3">
          <DataTable
            className="min-w-0 flex-1"
            title="Error groups"
            actions={
              <PillToggle
                label="Groups"
                value={showMuted ? 'muted' : 'open'}
                onChange={(v) =>
                  navigate({
                    search: (x) => ({ ...x, list: v === 'muted' ? 'muted' : undefined, group: undefined }),
                    replace: true,
                  })
                }
                options={[
                  { value: 'open', label: `Open ${e?.open.length ?? ''}`.trim() },
                  { value: 'muted', label: `Muted ${e?.muted.length ?? ''}`.trim() },
                ]}
              />
            }
            columns={columns}
            rows={rows}
            rowKey={(g) => g.fp}
            rowLabel={(g) => g.title}
            density="auto"
            selected={selected ?? null}
            onRowClick={(g) => {
              setClosed(false)
              navigate({ search: (x) => ({ ...x, group: g.fp }), replace: true })
            }}
            loading={loading}
            sample={[SAMPLE_ROW, SAMPLE_ROW, SAMPLE_ROW]}
            empty={
              showMuted
                ? 'No muted groups. Mute one from its panel and it moves here.'
                : `No open error groups in ${windowText}.`
            }
            footer={showMuted && e && e.muted.length > 0 ? <MutedNote /> : undefined}
          />
          {selected && (detail || loading) && (
            <ErrorGroupPanel
              group={detail ? toPanel(detail, { from: e?.from ?? 0, to: e?.to ?? 0, zoomed: !!zoom }) : SAMPLE_GROUP}
              loading={!detail}
              onClose={() => {
                setClosed(true)
                navigate({ search: (x) => ({ ...x, group: undefined }), replace: true })
              }}
              onOpenLatest={() => detail && openLatest(detail)}
              onOpenId={() => detail && openLatest(detail)}
              onFilterStream={() =>
                detail && go({ to: '/', search: { source: name, q: streamFilter(detail), level: 'all' } })
              }
              onToggleMute={() => detail && !mute.isPending && toggleMute(detail)}
            />
          )}
        </div>
      )}
    </div>
  )
}

function MutedNote() {
  return (
    <div className="flex flex-col gap-1 px-1 pt-1 text-small leading-[18px]">
      <p className="text-ink-2">
        Muted groups still count toward the error rate and still show in the stream. Muting only hides the group from
        Open and from the Errors tab count.
      </p>
      <p className="text-muted-foreground">
        A muted group comes back to Open if its rate doubles, or if it shows up on a new version.
      </p>
    </div>
  )
}

/** 03.5: nothing open in the window, with what came in and where the last error was. */
function NoErrors({
  e,
  windowText,
  showDay,
  onDay,
  onMuted,
}: {
  e: SourceErrors
  windowText: string
  showDay: boolean
  onDay: () => void
  onMuted: () => void
}) {
  const last = e.last_error
  const hour = windowText === 'the last hour' ? 'this hour' : 'this window'
  return (
    <section
      aria-label="No errors"
      className="flex flex-col items-center gap-3 rounded-card bg-surface px-6 pt-12 pb-12 text-center"
    >
      <span className="flex size-9 items-center justify-center rounded-full bg-ok-bg text-ok-ink">
        <CheckIcon aria-hidden className="size-4" />
      </span>
      <h3 className="font-semibold text-body text-ink">No errors in {windowText}</h3>
      <p className="max-w-[470px] text-ink-2 text-ui leading-[20px]">
        {e.request_lines > 0
          ? `${e.request_lines.toLocaleString('en-US')} request lines came in and none had an error or a 5xx.`
          : 'No line in the window had an error or a 5xx.'}
        {last && ` The last error was ${last.title}, at ${fmtFirst(last.at)}.`}
      </p>
      {(showDay || e.muted.length > 0) && (
        <div className="flex gap-2">
          {showDay && (
            <Button className="h-7.5 rounded-full px-3.5 font-medium text-small" onClick={onDay}>
              Show last 24h · {plural(e.groups_24h, 'group')}
            </Button>
          )}
          {e.muted.length > 0 && (
            <Button
              variant="secondary"
              className="h-7.5 rounded-full bg-sunken px-3.5 font-medium text-small hover:bg-track"
              onClick={onMuted}
            >
              Muted · {plural(e.muted.length, 'group')}
            </Button>
          )}
        </div>
      )}
      {e.muted_events > 0 && (
        <p className="text-micro text-muted-foreground">
          Muted groups are not counted here; {plural(e.muted_events, 'muted event')} came in {hour}.
        </p>
      )}
    </section>
  )
}
