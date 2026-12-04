import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

/** soft · 02 atoms → badge: every badge is a 22px pill; colour only when something needs attention. */
const badgeVariants = cva(
  'group/badge inline-flex h-[22px] w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 text-small font-medium whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring/35 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:ring-2 aria-invalid:ring-destructive/35 [&>svg]:pointer-events-none [&>svg]:size-3!',
  {
    variants: {
      variant: {
        /** New, info: brand tint. */
        default: 'bg-brand-tint text-brand [a]:hover:bg-brand-tint/70',
        /** Tags, ids, counts: track grey (ids stay mono). */
        secondary: 'bg-track text-foreground [a]:hover:bg-sunken',
        destructive: 'bg-err-bg text-err-ink [a]:hover:bg-err-bg/80',
        warn: 'bg-warn-bg text-warn-ink [a]:hover:bg-warn-bg/80',
        ok: 'bg-ok-bg text-ok-ink [a]:hover:bg-ok-bg/80',
        outline: 'border-line bg-surface text-ink-2 [a]:hover:bg-hover',
        ghost: 'text-ink-2 hover:bg-hover',
        link: 'text-brand underline-offset-4 hover:underline',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function Badge({
  className,
  variant = 'default',
  render,
  ...props
}: useRender.ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: 'span',
    props: mergeProps<'span'>(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props,
    ),
    render,
    state: {
      slot: 'badge',
      variant,
    },
  })
}

export { Badge, badgeVariants }
