import { Badge } from '@/components/ui/badge'

/**
 * portal · soft · v0.2 04 fields → "Used for": what quiet does with a field.
 * - `metric`: feeds a chart or grouping ("metric · latency", "deploy marker", "error groups"), brand tint.
 * - `join`: links lines into a flow ("join key"), sunken.
 * - `search`: only searchable ("search only"), faint words, no pill.
 * - `conflict`: one key, several types ("mixed types"), warn words, no pill.
 */
export type UsedForKind = 'metric' | 'join' | 'search' | 'conflict'

export function UsedFor({ kind, label }: { kind: UsedForKind; label: string }) {
  if (kind === 'search') {
    return (
      <Badge variant="plain" size="tag" className="text-faint">
        {label}
      </Badge>
    )
  }
  if (kind === 'conflict') {
    return (
      <Badge variant="plain" size="tag" className="text-warn-ink">
        {label}
      </Badge>
    )
  }
  return (
    <Badge variant={kind === 'join' ? 'sunken' : 'default'} size="tag">
      {label}
    </Badge>
  )
}
