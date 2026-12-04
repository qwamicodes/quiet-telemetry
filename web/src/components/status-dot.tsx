import { cn } from '@/lib/utils'

export type DotTone = 'ok' | 'warn' | 'err' | 'idle' | 'brand'

const tone: Record<DotTone, string> = {
  ok: 'bg-status-ok',
  warn: 'bg-status-warn',
  err: 'bg-status-err',
  idle: 'bg-status-idle',
  brand: 'bg-brand',
}

/**
 * soft · 02 atoms → status dot: 6px, always paired with a word or a rate. `halo` is the
 * live pill's ring around the dot.
 */
export function StatusDot({
  status,
  pulse,
  halo,
  className,
}: {
  status: DotTone
  pulse?: boolean
  halo?: boolean
  className?: string
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'inline-block size-1.5 shrink-0 rounded-full',
        tone[status],
        halo && status === 'ok' && 'ring-3 ring-status-ok/20',
        pulse && 'animate-pulse',
        className,
      )}
    />
  )
}
