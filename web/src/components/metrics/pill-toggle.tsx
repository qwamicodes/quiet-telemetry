import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'

/**
 * portal · soft · v0.2 → the pill switch: a sunken track 28 tall, 24px pieces,
 * the picked one white and medium. Mono for windows (1h / 24h), sans for
 * states ("Open 5 / Muted 1").
 */
export function PillToggle<T extends string>({
  value,
  onChange,
  options,
  label,
  mono,
}: {
  /** `null`: nothing picked (a zoom replaces the named window). */
  value: T | null
  onChange: (v: T) => void
  options: readonly { value: T; label: string }[]
  label: string
  mono?: boolean
}) {
  return (
    <ToggleGroup
      aria-label={label}
      value={value == null ? [] : [value]}
      onValueChange={(v: string[]) => v[0] && onChange(v[0] as T)}
      variant="outline"
      className="h-7 shrink-0 gap-0.5 rounded-full bg-sunken p-0.5"
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          className={cn(
            'h-6 min-w-0 rounded-full px-2.5 font-normal text-small aria-pressed:font-medium data-[pressed]:font-medium',
            mono && 'font-mono',
          )}
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
