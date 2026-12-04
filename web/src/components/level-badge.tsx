import type { Level } from '@/gen'
import { cn } from '@/lib/utils'

/** soft · 02 atoms → level pill: a 6px dot and the word in a 22px pill, for lines with no HTTP status. */
const styles: Record<Level, { pill: string; dot: string }> = {
  trace: { pill: 'bg-level-debug-muted text-level-debug', dot: 'bg-faint' },
  debug: { pill: 'bg-level-debug-muted text-level-debug', dot: 'bg-faint' },
  info: { pill: 'bg-level-info-muted text-level-info', dot: 'bg-brand' },
  warn: { pill: 'bg-level-warn-muted text-level-warn', dot: 'bg-warn' },
  error: { pill: 'bg-level-error-muted text-level-error', dot: 'bg-err' },
  fatal: { pill: 'bg-level-error-muted text-level-error', dot: 'bg-err' },
}

export function LevelBadge({ level, className }: { level: Level | null; className?: string }) {
  if (!level) return null
  return (
    <span
      className={cn(
        'inline-flex h-[22px] items-center gap-1.5 rounded-full px-2 text-small font-medium leading-none',
        styles[level].pill,
        className,
      )}
    >
      <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', styles[level].dot)} />
      {level}
    </span>
  )
}
