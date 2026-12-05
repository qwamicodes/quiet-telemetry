import {
  BoxIcon,
  ChevronRightIcon,
  EllipsisIcon,
  FolderIcon,
  LayersIcon,
  PlugIcon,
  SearchIcon,
  TagIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { StatusDot } from '@/components/status-dot'
import type { GroupKind } from '@/gen'
import { groupSummary, KIND_TAG, type SourceGroup, sourceStatus } from '@/lib/source-groups'
import { cn } from '@/lib/utils'

export function GroupIcon({ kind, className }: { kind: GroupKind; className?: string }) {
  const Icon =
    kind === 'ingest'
      ? PlugIcon
      : kind === 'standalone'
        ? BoxIcon
        : kind === 'custom'
          ? TagIcon
          : kind === 'manual'
            ? FolderIcon
            : LayersIcon
  return (
    <Icon className={cn('size-3.5 shrink-0', kind === 'ingest' ? 'text-muted-foreground' : 'text-brand', className)} />
  )
}

/** One dot per member: shown on a collapsed header so status stays visible. */
export function GroupDots({ group, now }: { group: SourceGroup; now?: number }) {
  return (
    <span className="flex items-center gap-0.5" data-testid="group-dots">
      {group.rows.slice(0, 24).map((s) => (
        <StatusDot key={s.name} status={sourceStatus(s, now)} />
      ))}
    </span>
  )
}

const fmtRate = (r: number) => (r === 0 ? '0' : r < 1 ? r.toFixed(1) : String(Math.round(r)))

/**
 * A collapsible group row (boards v0.1-06.7 / 06.8 / 06.9 / 03.8): chevron,
 * stack (or folder, for a custom group) icon, name, kind tag, `N/M sending ·
 * K shown`, an optional note (“assigned by you”, “4 moved to Legivent
 * staging”), member dots when collapsed; the table variant adds the
 * aggregate rate and the row actions.
 */
export function SourceGroupHeader({
  group,
  collapsed,
  onToggle,
  compact = false,
  rate,
  actions,
  note,
  sending = false,
}: {
  /** Picker (03.8): `11/12 sending` instead of `11/12`. */
  sending?: boolean
  group: SourceGroup
  collapsed: boolean
  onToggle: () => void
  /** Sidebar / picker: one line, smaller type, `N/M` only. */
  compact?: boolean
  /** Sum of the members' lines/s (table variant). */
  rate?: number
  /** Search + ⋯ menu (table variant). */
  actions?: ReactNode
  /** After the summary (table variant). */
  note?: string | null
}) {
  const allStopped = group.sending === 0 && group.total > 0
  return (
    <div className={cn('flex w-full min-w-0 items-center', compact ? 'h-control-sm gap-2' : 'h-10 gap-2.5')}>
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-label={`${group.name} · ${groupSummary(group)}`}
        onClick={onToggle}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35',
          compact ? 'px-1 text-small' : 'gap-2.5 text-small',
        )}
      >
        <ChevronRightIcon
          className={cn(
            'shrink-0 text-muted-foreground transition-transform',
            compact ? 'size-3' : 'size-3.5',
            !collapsed && 'rotate-90',
          )}
        />
        {/* soft · sidebar and picker: chevron, name and count only; the stack icon is for the Sources table. */}
        {!compact && <GroupIcon kind={group.kind} />}
        <span
          className={cn(
            'truncate',
            compact
              ? 'font-medium text-ink-2 text-ui'
              : cn('font-bold text-[13px] text-foreground', group.kind !== 'manual' && 'font-mono'),
          )}
          title={compact ? group.name : undefined}
        >
          {group.name}
        </span>
        {!compact && (
          <span
            className={cn(
              'inline-flex h-[18px] shrink-0 items-center rounded-full px-1.5 font-medium font-mono text-[11px]',
              group.kind === 'manual' ? 'bg-brand-tint text-brand' : 'bg-track text-muted-foreground',
            )}
          >
            {KIND_TAG[group.kind]}
          </span>
        )}
        {!compact && allStopped && (
          <span className="shrink-0 rounded-full bg-track px-1.5 font-mono text-[10px] text-foreground leading-4">
            all stopped
          </span>
        )}
        {!compact && (
          <span className="shrink-0 truncate font-mono text-[11px] text-muted-foreground">{groupSummary(group)}</span>
        )}
        {!compact && note && (
          <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground" data-testid="group-note">
            · {note}
          </span>
        )}
        {collapsed && <GroupDots group={group} />}
        {compact && <span className="flex-1" />}
        {compact && (
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
            {group.sending}/{group.total}
            {sending && ' sending'}
          </span>
        )}
      </button>
      {rate !== undefined && (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
          {allStopped ? 'no lines now' : `${fmtRate(rate)} e/s`}
        </span>
      )}
      {actions}
    </div>
  )
}

export { EllipsisIcon as GroupMenuIcon, SearchIcon as GroupSearchIcon }
