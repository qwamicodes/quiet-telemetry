import { cn } from '@/lib/utils'

/**
 * The ring. Stroke is 1/8 of the diameter; below 24px it stays at 2px so it
 * doesn't thin out (brand v0.1.0, docs/assets/brand).
 */
export function Mark({ size = 16, className }: { size?: number; className?: string }) {
  const stroke = Math.max(2, size / 8)
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={cn('shrink-0 text-brand', className)}
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={(size - stroke) / 2}
        fill="none"
        stroke="currentColor"
        strokeWidth={stroke}
      />
    </svg>
  )
}

/** Ring + wordmark. The ring is about the wordmark's size, the gap 0.56 × ring. */
export function Logo({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <span className={cn('flex items-center', className)} style={{ gap: Math.round(size * 0.56) }}>
      <Mark size={size} />
      <span
        className="font-semibold text-foreground leading-none tracking-[-0.04em]"
        style={{ fontSize: Math.round(size * 0.94) }}
      >
        quiet
      </span>
    </span>
  )
}
