import { fmtPct } from '@/lib/format'
import { cn } from '@/lib/utils'

/**
 * portal · soft · v0.2 04 fields → "On lines": how many lines carry a field.
 * A 120×4 track, the fill in brand for contract fields, ink-2 for custom ones,
 * err for error fields; then the share in 12px mono.
 */
export function CoverageBar({
  share,
  tone = 'brand',
  className,
}: {
  /** 0 to 1. */
  share: number
  tone?: 'brand' | 'ink' | 'err'
  className?: string
}) {
  const pct = Math.min(1, Math.max(0, share))
  return (
    <span className={cn('flex items-center gap-2', className)}>
      {/* The share is written next to it; the bar only draws it. */}
      <span aria-hidden className="flex h-1 w-30 shrink-0 overflow-hidden rounded-full bg-track">
        {pct > 0 && (
          <span
            className={cn(
              'block h-full min-w-[3px] rounded-full',
              tone === 'brand' && 'bg-brand',
              tone === 'ink' && 'bg-ink-2',
              tone === 'err' && 'bg-err',
            )}
            style={{ width: `${pct * 100}%` }}
          />
        )}
      </span>
      <span className="whitespace-nowrap font-mono text-ink-2 text-small">{fmtPct(pct)}</span>
    </span>
  )
}
