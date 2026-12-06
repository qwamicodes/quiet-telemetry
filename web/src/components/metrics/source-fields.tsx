import { getRouteApi, useNavigate } from '@tanstack/react-router'
import { InfoIcon, SearchIcon } from 'lucide-react'
import { useState } from 'react'
import { UsedFor } from '@/components/fields/used-for'
import { CoverageBar } from '@/components/metrics/coverage-bar'
import { CELL_TONE, type Column, DataTable } from '@/components/metrics/data-table'
import { PillToggle } from '@/components/metrics/pill-toggle'
import { type Range, RangePicker } from '@/components/metrics/range-picker'
import type { FieldStat } from '@/gen'
import { fmtCount } from '@/lib/format'
import { type MetricsWindow, useFieldStats } from '@/lib/metrics-api'
import { cn } from '@/lib/utils'

const sourceRoute = getRouteApi('/sources/$name')

/** Rows before "Show N more fields". */
const FIRST = 10

type Which = 'all' | 'contract' | 'custom'

const columns: Column<FieldStat>[] = [
  { id: 'field', header: 'Field', cell: (f) => <span className="truncate">{f.key}</span> },
  {
    id: 'type',
    header: 'Type',
    width: 90,
    cell: (f) => <span className={f.mixed ? 'text-warn-ink' : undefined}>{f.kind}</span>,
  },
  {
    id: 'lines',
    header: 'On lines',
    width: 200,
    cell: (f) => <CoverageBar share={f.coverage} tone={f.error ? 'err' : f.contract ? 'brand' : 'ink'} />,
  },
  {
    id: 'distinct',
    header: 'Distinct',
    width: 64,
    align: 'right',
    cell: (f) => (f.distinct == null ? <span className={CELL_TONE.muted}>—</span> : f.distinct.toLocaleString('en-US')),
  },
  {
    id: 'example',
    header: 'Example',
    width: 280,
    cell: (f) => <span className={cn('line-clamp-2', f.mixed ? 'text-warn-ink' : CELL_TONE.muted)}>{f.example}</span>,
  },
  {
    id: 'used',
    header: 'Used for',
    width: 118,
    cell: (f) => <UsedFor kind={f.used_for.kind} label={f.used_for.label} />,
  },
]

const SAMPLE: FieldStat[] = Array.from({ length: 6 }, (_, i) => ({
  key: `field_${'x'.repeat(i * 2)}`,
  kind: 'string',
  mixed: false,
  contract: true,
  error: false,
  coverage: 1,
  distinct: 10,
  example: 'req_8f2a91c4',
  used_for: { kind: 'search', label: 'search only' },
}))

const WINDOW_TEXT: Record<Range, string> = { '1h': '1h', '6h': '6h', '24h': '24h', '7d': '7d' }

/**
 * portal · soft · v0.2 04.1 → a source's Fields tab: every field its lines
 * carried in the window, with its type, how many lines carry it, how many
 * values it takes, an example and what quiet uses it for. A field opens the
 * stream filtered to lines that carry it.
 */
export function SourceFieldsTab({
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
  const w: MetricsWindow = { range, zoom }
  const q = useFieldStats(name, w)
  const d = q.data
  const [which, setWhich] = useState<Which>('all')
  const [filter, setFilter] = useState('')
  const [more, setMore] = useState(false)
  const all = d?.fields ?? []
  const contract = all.filter((f) => f.contract).length
  const needle = filter.trim().toLowerCase()
  const rows = all.filter(
    (f) =>
      (which === 'all' || (which === 'contract') === f.contract) && (!needle || f.key.toLowerCase().includes(needle)),
  )
  const shown = more || needle ? rows : rows.slice(0, FIRST)
  const hidden = rows.length - shown.length
  const read = d && d.read < d.lines ? ` · read from the newest ${fmtCount(d.read)}` : ''

  return (
    <div className="flex flex-col gap-3">
      <DataTable
        title="Fields"
        meta={
          d
            ? `${fmtCount(all.length)} fields · ${d.lines.toLocaleString('en-US')} lines in ${zoom ? 'the window' : `the last ${WINDOW_TEXT[range]}`}${read}`
            : undefined
        }
        actions={
          <div className="flex shrink-0 items-center gap-2">
            <PillToggle
              label="Which fields"
              value={which}
              onChange={(v) => {
                setWhich(v)
                setMore(false)
              }}
              options={[
                { value: 'all', label: `All ${d ? all.length : ''}`.trim() },
                { value: 'contract', label: `Contract ${d ? contract : ''}`.trim() },
                { value: 'custom', label: `Custom ${d ? all.length - contract : ''}`.trim() },
              ]}
            />
            <RangePicker
              value={zoom ? null : range}
              onChange={(r) =>
                navigate({
                  search: (x) => ({ ...x, window: r === '1h' ? undefined : r, from: undefined, to: undefined }),
                  replace: true,
                })
              }
            />
            <label className="flex h-7 w-55 items-center gap-2 rounded-full bg-sunken px-3 text-muted-foreground">
              <SearchIcon aria-hidden className="size-3.5 shrink-0" />
              <input
                aria-label="Filter fields"
                placeholder="Filter fields"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                className="min-w-0 flex-1 bg-transparent text-ink text-small outline-none placeholder:text-faint"
              />
            </label>
          </div>
        }
        columns={columns}
        rows={shown}
        rowKey={(f) => f.key}
        rowLabel={(f) => f.key}
        density="sm"
        loading={!d}
        sample={SAMPLE}
        onRowClick={(f) => go({ to: '/', search: { source: name, q: `${f.key}:*`, level: 'all' } })}
        rowClassName={(f) => (f.mixed ? 'bg-warn-bg hover:bg-warn-bg' : undefined)}
        empty={needle ? `No field matches “${filter.trim()}”.` : 'No fields in this window: no JSON lines came in.'}
        footer={
          hidden > 0 ? (
            <button
              type="button"
              onClick={() => setMore(true)}
              className="self-start px-3 py-1.5 text-muted-foreground text-small outline-none hover:text-ink focus-visible:underline"
            >
              Show {fmtCount(hidden)} more {hidden === 1 ? 'field' : 'fields'}
            </button>
          ) : undefined
        }
      />
      <p className="flex items-center gap-2 px-1 font-mono text-micro text-muted-foreground">
        <InfoIcon aria-hidden className="size-3.25 shrink-0 text-faint" />
        fields are read from stored lines in the window · click a field to filter the stream by it · metric fields are
        the ones the Overview charts use
      </p>
    </div>
  )
}
