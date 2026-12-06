import { PillToggle } from '@/components/metrics/pill-toggle'

/** The windows a metric view can show. */
export const RANGES = ['1h', '6h', '24h', '7d'] as const
export type Range = (typeof RANGES)[number]

/** portal · soft · v0.2 → the window picker: the mono pill switch over 1h / 6h / 24h / 7d. */
export function RangePicker({
  value,
  onChange,
  ranges = RANGES,
  label = 'Window',
}: {
  /** `null` while zoomed: no named window is picked. */
  value: Range | null
  onChange: (r: Range) => void
  ranges?: readonly Range[]
  label?: string
}) {
  return (
    <PillToggle
      mono
      label={label}
      value={value}
      onChange={onChange}
      options={ranges.map((r) => ({ value: r, label: r }))}
    />
  )
}
