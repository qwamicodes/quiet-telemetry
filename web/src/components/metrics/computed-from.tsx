import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * portal · soft · v0.2 → "Computed from": the mono line under the tabs that
 * says where the numbers come from, with the window picker on the right.
 */
export function ComputedFrom({
  children,
  aside,
  className,
}: {
  children: ReactNode
  aside?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <svg aria-hidden width="13" height="13" viewBox="0 0 24 24" className="shrink-0">
        <path
          d="M3 12h4l3-8 4 16 3-8h4"
          fill="none"
          stroke="var(--soft-muted)"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      </svg>
      <p className="min-w-0 flex-1 font-mono text-micro text-muted-foreground">{children}</p>
      {aside}
    </div>
  )
}
