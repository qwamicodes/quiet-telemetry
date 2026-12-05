import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

/**
 * soft · 02 atoms → button. Text buttons are pills; icon-only buttons are rounded
 * squares that line up with inputs and toolbars. No outlines: tone sets a button
 * apart, hover and pressed go one tone step, focus adds the brand ring outside.
 */
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/35 disabled:pointer-events-none disabled:opacity-40 aria-invalid:ring-2 aria-invalid:ring-destructive/35 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        /** Primary: ink fill, flips to light ink in dark. */
        default: 'bg-primary text-primary-foreground hover:bg-primary/85 active:bg-primary',
        /** On a canvas the secondary fill is the white sheet (soft has no outlined buttons). */
        outline:
          'bg-surface text-foreground hover:bg-hover active:bg-sunken aria-expanded:bg-hover dark:bg-sunken dark:hover:bg-track dark:active:bg-track',
        /** Secondary: canvas grey on a white sheet, one step above the sheet in dark. */
        secondary:
          'bg-canvas text-foreground hover:bg-track active:bg-sunken aria-expanded:bg-track dark:bg-sunken dark:hover:bg-track dark:active:bg-track',
        ghost:
          'text-ink-2 hover:bg-hover hover:text-foreground active:bg-canvas aria-expanded:bg-hover aria-expanded:text-foreground dark:active:bg-sunken',
        destructive:
          'bg-err-bg text-err-ink hover:bg-[color-mix(in_srgb,var(--soft-err-bg),var(--soft-err)_12%)] focus-visible:ring-destructive/35',
        /** Success: a positive, state-changing action (Activate a connector). */
        success:
          'bg-ok-bg text-ok-ink hover:bg-[color-mix(in_srgb,var(--soft-ok-bg),var(--soft-ok)_14%)] focus-visible:ring-status-ok/35',
        link: 'h-auto! rounded-sm px-0! text-brand underline-offset-4 hover:underline',
      },
      size: {
        /** md · 28 · 13px, the default. */
        default:
          'h-control-sm px-3 text-ui has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5 has-[>svg:first-child]:pl-2.5',
        /** sm · 24 · 12px. */
        xs: "h-control-xs px-2.5 text-small has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 has-[>svg:first-child]:pl-2 [&_svg:not([class*='size-'])]:size-3",
        /** md · 28 · 13px. */
        sm: 'h-control-sm px-3 text-ui has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5 has-[>svg:first-child]:pl-2.5',
        /** lg · 34 · 14px: empty states, panels. */
        lg: 'h-control px-4 text-body has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3 has-[>svg:first-child]:pl-3',
        /** Toolbar: 38 square at radius 11. */
        icon: "size-control-lg rounded-lg [&_svg:not([class*='size-'])]:size-4",
        /** Row action: 24 square at radius 6. */
        'icon-xs': "size-control-xs rounded-sm [&_svg:not([class*='size-'])]:size-3.5",
        /** Top bar: 28 circle. */
        'icon-sm': 'size-control-sm rounded-full',
        'icon-lg': "size-control-lg rounded-lg [&_svg:not([class*='size-'])]:size-4",
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return <ButtonPrimitive data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />
}

export { Button, buttonVariants }
