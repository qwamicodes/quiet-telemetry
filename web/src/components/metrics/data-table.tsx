import type { KeyboardEvent, ReactNode } from 'react'
import { Skeleton } from 'skullet/react'
import { cn } from '@/lib/utils'

/** One column: a fixed width (px) and right alignment for numbers; one column without a width grows. */
export type Column<T> = {
  id: string
  header: ReactNode
  width?: number
  align?: 'left' | 'right'
  cell: (row: T) => ReactNode
}

/** Row heights from the boards: jobs 34, routes 38, two-line error groups grow to fit. */
const DENSITY = { sm: 'h-[34px]', md: 'h-[38px]', auto: 'py-[9px]' } as const

/**
 * portal · soft · v0.2 → the table card (Routes, Jobs, Error groups, Fields):
 * a title with a mono note and actions, 11px column titles, then rows inset
 * from the card at radius 9 in 13px mono. Clicking a row opens it; the open
 * one is tinted brand.
 */
export function DataTable<T>({
  title,
  meta,
  actions,
  columns,
  rows,
  rowKey,
  density = 'md',
  selected,
  onRowClick,
  rowLabel,
  loading,
  sample,
  empty,
  footer,
  rowClassName,
  className,
}: {
  title: string
  /** Mono note after the title: "7 routes · from request.route · sorted by rpm". */
  meta?: ReactNode
  /** Right side of the header: a filter, a pill switch or a button. */
  actions?: ReactNode
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  density?: keyof typeof DENSITY
  /** The open row's key, tinted brand. */
  selected?: string | null
  onRowClick?: (row: T) => void
  /** Read when a row is focused: "GET /api/v1/orders". */
  rowLabel?: (row: T) => string
  /** skullet draws the rows from `sample` (or the rows given) while this is set. */
  loading?: boolean
  sample?: T[]
  /** Shown instead of the rows when there are none. */
  empty?: ReactNode
  /** Under the rows: "Show 21 more fields". */
  footer?: ReactNode
  /** A row's own tint: "mixed types" in warn (04.1). */
  rowClassName?: (row: T) => string | undefined
  className?: string
}) {
  const shown = loading && sample ? sample : rows
  return (
    <section aria-label={title} className={cn('flex flex-col rounded-card bg-surface pb-1.5', className)}>
      <header className={cn('flex shrink-0 items-center justify-between gap-3 px-4.5', actions ? 'h-13' : 'h-12')}>
        <div className="flex min-w-0 items-baseline gap-2.5 overflow-hidden">
          <h3 className="truncate font-semibold text-body text-ink">{title}</h3>
          {meta && <span className="truncate font-mono text-micro text-muted-foreground">{meta}</span>}
        </div>
        {actions}
      </header>
      {/* Squeezed below its columns, the table scrolls inside the card instead of spilling out. */}
      <div className="overflow-x-auto">
        {/* skullet wraps the whole table: its wrapper can't sit between <table> and <tbody>. */}
        <Skeleton id={`metrics-table:${title}`} loading={loading} label={`Loading ${title}`}>
          <table aria-busy={loading || undefined} className="flex flex-col" style={{ minWidth: minWidth(columns) }}>
            <thead className="block">
              <tr className="flex h-7 shrink-0 items-center gap-3 px-4.5">
                {columns.map((c) => (
                  <th
                    key={c.id}
                    scope="col"
                    className={cellBox(c, 'font-normal text-micro text-muted-foreground')}
                    style={c.width ? { width: c.width } : undefined}
                  >
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            {!loading && rows.length === 0 && empty ? (
              <tbody className="block">
                <tr className="block">
                  <td className="block px-4.5 py-6 text-muted-foreground text-ui">{empty}</td>
                </tr>
              </tbody>
            ) : (
              <tbody className="flex flex-col px-1.5">
                {shown.map((row) => {
                  const key = rowKey(row)
                  const isSelected = key === selected
                  const open = onRowClick && !loading ? () => onRowClick(row) : undefined
                  const onKeyDown = (e: KeyboardEvent) => {
                    if (!open || (e.key !== 'Enter' && e.key !== ' ')) return
                    e.preventDefault()
                    open()
                  }
                  return (
                    <tr
                      key={key}
                      aria-selected={onRowClick ? isSelected : undefined}
                      aria-label={rowLabel?.(row)}
                      tabIndex={open ? 0 : undefined}
                      onClick={open}
                      onKeyDown={open ? onKeyDown : undefined}
                      className={cn(
                        'flex shrink-0 items-center gap-3 rounded-[9px] px-3 font-mono text-[13px] text-ink leading-[18px] outline-none',
                        DENSITY[density],
                        open && 'cursor-pointer hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/35',
                        isSelected && 'bg-row-selected hover:bg-row-selected',
                        rowClassName?.(row),
                      )}
                    >
                      {columns.map((c) => (
                        <td key={c.id} className={cellBox(c)} style={c.width ? { width: c.width } : undefined}>
                          {c.cell(row)}
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            )}
          </table>
        </Skeleton>
      </div>
      {!loading && footer}
    </section>
  )
}

/** Fixed columns, the 12px gaps, 18px insets each side, and 160px left for the growing column. */
function minWidth<T>(columns: Column<T>[]) {
  const fixed = columns.reduce((n, c) => n + (c.width ?? 160), 0)
  return fixed + (columns.length - 1) * 12 + 36
}

function cellBox<T>(c: Column<T>, extra?: string) {
  return cn(
    c.width ? 'shrink-0' : 'min-w-0 flex-1',
    c.align === 'right' ? 'text-right' : 'text-left',
    // A trend or bar cell sits on its own; text cells keep to one line.
    'truncate',
    extra,
  )
}

/** A route cell: the method in a fixed 40px muted slot, so paths line up, then the path. */
export function CellRoute({ method, path }: { method: string; path: ReactNode }) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <span className="w-10 shrink-0 text-muted-foreground text-small">{method}</span>
      <span className="truncate">{path}</span>
    </span>
  )
}

/** A cell with a main line and a mono note: "notify_job notifications" side by side, or stacked. */
export function CellPair({ main, note, stacked }: { main: ReactNode; note?: ReactNode; stacked?: boolean }) {
  return (
    <span className={cn('flex min-w-0', stacked ? 'flex-col gap-[3px]' : 'items-baseline gap-2')}>
      <span className="truncate">{main}</span>
      {note != null && <span className="truncate text-micro text-muted-foreground">{note}</span>}
    </span>
  )
}

/** Value colours used in the tables: failures err, retries and slow waits warn, quiet zeros muted. */
export const CELL_TONE = {
  err: 'text-err',
  warn: 'text-warn-ink',
  muted: 'text-muted-foreground',
  soft: 'text-ink-2',
} as const
