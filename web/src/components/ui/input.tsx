import { Input as InputPrimitive } from '@base-ui/react/input'
import type * as React from 'react'
import { cn } from '@/lib/utils'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        // soft · 02 atoms → input: a filled shape with no stroke (canvas grey on a sheet), 38 at radius 11.
        // On focus it turns white and gets the brand ring.
        'h-control-lg w-full min-w-0 rounded-lg border-0 bg-canvas dark:bg-sunken px-3 text-ui text-foreground transition-colors outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-small file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring/35 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-40 aria-invalid:ring-2 aria-invalid:ring-destructive/35',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
