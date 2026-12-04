'use client'

import { Switch as SwitchPrimitive } from '@base-ui/react/switch'
import { cn } from '@/lib/utils'

function Switch({
  className,
  size = 'default',
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: 'sm' | 'default'
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        // soft · checkbox · radio · switch: a 32×18 pill with a 2px inset and a 12px knob. Off is a track
        // with a white knob on a soft shadow, on is brand.
        'peer group/switch relative inline-flex shrink-0 items-center rounded-full p-0.5 transition-colors outline-none group-has-[:focus-visible]/field-label:ring-0 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:ring-2 focus-visible:ring-ring/35 aria-invalid:ring-2 aria-invalid:ring-destructive/35 data-[size=default]:h-[18px] data-[size=default]:w-8 data-[size=sm]:h-[14px] data-[size=sm]:w-6 data-checked:bg-brand data-unchecked:bg-track data-disabled:cursor-not-allowed data-disabled:opacity-40',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full shadow-[0_1px_2px_rgb(17_18_20/20%)] transition-transform group-data-[size=default]/switch:size-3 group-data-[size=sm]/switch:size-2.5 data-checked:bg-brand-foreground data-unchecked:bg-white dark:data-unchecked:bg-ink-2 group-data-[size=default]/switch:data-checked:translate-x-3.5 group-data-[size=sm]/switch:data-checked:translate-x-2.5"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
