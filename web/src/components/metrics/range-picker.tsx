import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

/** The windows a metric view can show. */
export const RANGES = ['1h', '6h', '24h', '7d'] as const
export type Range = (typeof RANGES)[number]

/**
 * portal · soft · v0.2 → window picker: a sunken pill track 28 tall, 24px
 * pieces in 12px mono, the picked one white and medium.
 */
export function RangePicker({
  value,
  onChange,
  ranges = RANGES,
  label = 'Window',
}: {
  value: Range
  onChange: (r: Range) => void
  ranges?: readonly Range[]
  label?: string
}) {
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      onValueChange={(v: string[]) => v[0] && onChange(v[0] as Range)}
      variant="outline"
      className="h-7 shrink-0 gap-0.5 rounded-full bg-sunken p-0.5"
    >
      {ranges.map((r) => (
        <ToggleGroupItem
          key={r}
          value={r}
          className="h-6 min-w-0 rounded-full px-2.5 font-mono font-normal text-small aria-pressed:font-medium data-[pressed]:font-medium"
        >
          {r}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
