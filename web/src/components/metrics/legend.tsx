import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** The colour of a chart series, as a token class for its swatch. */
export type SeriesTone = 'brand' | 'err' | 'warn' | 'faint' | 'muted'

const SWATCH: Record<SeriesTone, string> = {
  brand: 'bg-brand',
  err: 'bg-err',
  warn: 'bg-warn',
  faint: 'bg-faint',
  muted: 'bg-muted-foreground',
}

/**
 * metric chart card · v0.2 → legend: an 8×2 swatch per series, or the dashed
 * 1×10 rule for a deploy marker, then an 11px mono label.
 */
export function LegendItem({
  tone = 'brand',
  marker = 'line',
  children,
}: {
  tone?: SeriesTone
  /** `deploy` draws the dashed vertical rule used for version changes. */
  marker?: 'line' | 'deploy'
  children: ReactNode
}) {
  return (
    <span className="flex items-center gap-1">
      {marker === 'deploy' ? (
        <span aria-hidden className="h-2.5 w-px shrink-0 border-muted-foreground border-l border-dashed" />
      ) : (
        <span aria-hidden className={cn('h-0.5 w-2 shrink-0', SWATCH[tone])} />
      )}
      <span className="font-mono text-micro text-muted-foreground">{children}</span>
    </span>
  )
}

/** A row of legend items, 10px apart. */
export function Legend({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('flex items-center gap-2.5', className)}>{children}</span>
}
