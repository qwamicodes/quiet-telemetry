import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

/**
 * soft · 02 atoms → badge: a pill; colour only when something needs attention.
 * Sizes: `default` is the 22px badge, `tag` the 11px "used for" pill (portal · soft · v0.2 04),
 * `micro` the 11px mono state pill on a metric chart card (zoom, sampled).
 */
const badgeVariants = cva(
  'group/badge inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring/35 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:ring-2 aria-invalid:ring-destructive/35 [&>svg]:pointer-events-none [&>svg]:size-3!',
  {
    variants: {
      variant: {
        /** New, info: brand tint. */
        default: 'bg-brand-tint text-brand [a]:hover:bg-brand-tint/70',
        /** Tags, ids, counts: track grey (ids stay mono). */
        secondary: 'bg-track text-foreground [a]:hover:bg-sunken',
        /** A quiet role on a white sheet: "join key". */
        sunken: 'bg-sunken text-ink-2',
        /** A zoomed window on a chart: brand at 14%. */
        zoom: 'bg-chart-zoom text-brand [a]:hover:bg-chart-zoom/70 [button]:hover:bg-chart-zoom/70',
        /** No pill, only the words: "search only" (faint), "mixed types" (warn). */
        plain: 'bg-transparent px-0!',
        destructive: 'bg-err-bg text-err-ink [a]:hover:bg-err-bg/80',
        warn: 'bg-warn-bg text-warn-ink [a]:hover:bg-warn-bg/80',
        ok: 'bg-ok-bg text-ok-ink [a]:hover:bg-ok-bg/80',
        outline: 'border-line bg-surface text-ink-2 [a]:hover:bg-hover',
        ghost: 'text-ink-2 hover:bg-hover',
        link: 'text-brand underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-[22px] px-2 font-medium text-small',
        tag: 'px-2 py-0.5 font-sans text-micro',
        micro: 'px-2 py-px font-mono text-micro',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Badge({
  className,
  variant = 'default',
  size = 'default',
  render,
  ...props
}: useRender.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: 'span',
    props: mergeProps<'span'>(
      {
        className: cn(badgeVariants({ variant, size }), className),
      },
      props,
    ),
    render,
    state: {
      slot: 'badge',
      variant,
      size,
    },
  })
}

export { Badge, badgeVariants }
