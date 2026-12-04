import type * as React from 'react'
import { cn } from '@/lib/utils'

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-20 w-full rounded-lg border-0 bg-canvas dark:bg-sunken px-3 py-2.5 text-ui text-foreground transition-colors outline-none placeholder:text-muted-foreground focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring/35 disabled:cursor-not-allowed disabled:opacity-40 aria-invalid:ring-2 aria-invalid:ring-destructive/35',
        className,
      )}
      {...props}
    />
  )
}

export { Textarea }
