import { cn } from '@/lib/utils'

function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="skeleton"
      className={cn('animate-pulse rounded-full bg-canvas dark:bg-sunken', className)}
      {...props}
    />
  )
}

export { Skeleton }
