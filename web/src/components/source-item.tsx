import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { StatusDot } from '@/components/status-dot'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { SourceInfo } from '@/gen'
import { kindLabel } from '@/lib/connect'
import { isRecent } from '@/lib/format'
import { cn } from '@/lib/utils'

const STATUS_LABEL = { ok: 'sending', warn: 'paused', idle: 'idle', err: 'ingest refused' } as const

export function SourceItem({
  source,
  active,
  rate,
  nested = false,
  group,
  flag = null,
}: {
  /** `lost` (Docker dropped, 03.7) or `err` (ingest refused, 03.4); see `sidebarFlag`. */
  flag?: 'lost' | 'err' | null
  source: SourceInfo
  active: boolean
  rate: number | null
  /** Under a group header in the sidebar: indented. */
  nested?: boolean
  /** The group it sits under, for the full-name tooltip. */
  group?: string
}) {
  const live = isRecent(source.last_ts)
  const status = source.paused ? 'warn' : flag === 'lost' ? 'idle' : flag === 'err' ? 'err' : live ? 'ok' : 'idle'
  const rateText = source.paused
    ? 'paused'
    : flag === 'lost'
      ? 'lost'
      : rate != null && rate > 0
        ? `${rate < 10 ? rate.toFixed(1) : Math.round(rate)}/s`
        : '—'
  const label = source.display_name ?? source.name
  const nameRef = useRef<HTMLSpanElement>(null)
  // Narrow sidebar (03.12): a cut-off name gets the full name, group, rate and
  // status on hover; at wide widths it shows in full and needs none. A display
  // name always offers the source's real name.
  const [tip, setTip] = useState(false)
  const truncated = () => {
    const el = nameRef.current
    return !!el && el.scrollWidth > el.clientWidth + 1
  }
  return (
    <Tooltip open={tip} onOpenChange={(o) => setTip(o && (truncated() || !!source.display_name))}>
      <TooltipTrigger
        render={
          <Link
            to="/"
            search={{ source: source.name }}
            aria-current={active ? 'page' : undefined}
            className={cn(
              // soft · source list item: on the grey canvas, radius 9; the selected source lifts onto a
              // white pill (500). No rail, no border. Nested under a group: one line, 28px, indented 28.
              nested ? 'h-control-sm pr-3 pl-7' : 'h-control-sm px-3',
              'group relative flex items-center gap-2.5 rounded-md text-ink-2 text-left outline-none transition-colors hover:bg-sunken focus-visible:ring-2 focus-visible:ring-ring/35',
              active && 'bg-surface font-medium text-foreground hover:bg-surface',
            )}
          />
        }
      >
        <StatusDot status={status} />
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="flex min-w-0 items-baseline gap-1">
            <span ref={nameRef} className="truncate text-body">
              {label}
            </span>
            {source.format === 'v0.1.0' && (
              <span
                className="shrink-0 font-mono font-normal text-[11px] text-warn-ink"
                title="Still writes the v0.1.0 log format · Sources → Upgrade"
              >
                · v0.1.0
              </span>
            )}
          </span>
          {!nested && (
            <span className="shrink-0 truncate font-mono font-normal text-[11px] text-faint">
              {kindLabel(source.kind)}
            </span>
          )}
        </span>
        <span
          className={cn(
            'shrink-0 font-mono font-normal text-[11px] text-muted-foreground tabular-nums',
            // The rate slot switches to a word when there is no rate.
            flag === 'err' && !source.paused && 'font-medium font-sans text-err-ink',
          )}
        >
          {rateText}
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="start"
        alignOffset={nested ? 22 : 10}
        sideOffset={4}
        // soft · tooltip: the rich tooltip is a white card at radius 11.
        className="flex-col items-start gap-0.5 rounded-lg bg-popover px-3 py-2 text-popover-foreground"
      >
        <span className="font-medium text-ui">{source.name}</span>
        <span className="font-mono text-[11px] text-muted-foreground">
          {[group, rateText, flag === 'lost' ? null : STATUS_LABEL[status]].filter(Boolean).join(' · ')}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
