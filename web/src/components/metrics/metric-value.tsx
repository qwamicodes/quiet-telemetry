import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * metric chart card · v0.2 → the value and its one line of context.
 * The value never wraps or shrinks (26px Geist Mono); the context gives way first.
 */
export function MetricValue({
  value,
  context,
  tone = 'ink',
  className,
}: {
  value: ReactNode
  /** One line under 36 characters at 372px: "rpm · +4% vs prev 1h". */
  context?: ReactNode
  /** `err` for a failure rate, `warn` for retries, `faint` for "—" when there is nothing to count. */
  tone?: 'ink' | 'err' | 'warn' | 'faint'
  className?: string
}) {
  return (
    <div className={cn('flex min-w-0 items-baseline gap-2', className)}>
      <span
        className={cn(
          'shrink-0 whitespace-pre font-mono text-metric',
          tone === 'ink' && 'text-ink',
          tone === 'err' && 'text-err',
          tone === 'warn' && 'text-warn-ink',
          tone === 'faint' && 'text-faint',
        )}
      >
        {value}
      </span>
      {context != null && (
        <span className="min-w-0 truncate whitespace-pre font-mono text-muted-foreground text-small">{context}</span>
      )}
    </div>
  )
}
