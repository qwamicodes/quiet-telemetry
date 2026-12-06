import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * metric chart card · v0.2 → the hatched slot: data that isn't there yet
 * ("filling in") or can't be drawn ("Open logging setup"). Diagonal 2px
 * stripes every 6px on the hover tone, radius 6, with an optional chip.
 */
export function Hatch({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'relative flex items-center justify-center overflow-hidden rounded-xs bg-hover',
        'bg-[repeating-linear-gradient(45deg,var(--color-chart-hatch)_0_2px,transparent_2px_6px)]',
        className,
      )}
    >
      {children}
    </div>
  )
}

/** The 18px chip on a hatched or empty slot: a label, or an action in brand. */
export function HatchChip({
  children,
  onClick,
  tone = 'muted',
  surface = 'surface',
}: {
  children: ReactNode
  onClick?: () => void
  tone?: 'muted' | 'brand'
  /** `hover` for the chip on an empty (unhatched) chart. */
  surface?: 'surface' | 'hover'
}) {
  const cls = cn(
    'inline-flex h-4.5 items-center rounded-full px-2.5 font-mono text-[10px] leading-3 outline-none',
    surface === 'surface' ? 'bg-surface' : 'bg-hover',
    tone === 'brand' ? 'text-brand' : 'text-muted-foreground',
    onClick && 'hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35',
  )
  return onClick ? (
    <button type="button" onClick={onClick} className={cls}>
      {children}
    </button>
  ) : (
    <span className={cls}>{children}</span>
  )
}
