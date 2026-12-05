import { StatusDot } from '@/components/status-dot'
import type { SettingsResponse } from '@/gen'
import { useSources } from '@/lib/api'
import { kindLabel } from '@/lib/connect'
import { isRecent } from '@/lib/format'
import { globalOff } from '@/lib/mute'
import { cn } from '@/lib/utils'
import { fmtDay, fmtN } from './rule-bits'

export type OffHere = NonNullable<ReturnType<typeof globalOff>>

/** Sources that switched a global rule off ("Don't apply here"), with who and when. */
export function offOn(data: SettingsResponse | undefined, id: string): (readonly [string, OffHere])[] {
  return Object.entries(data?.sources ?? {})
    .map(([name, s]) => [name, globalOff(s, id)] as const)
    .filter((x): x is readonly [string, OffHere] => Boolean(x[1]))
}

/**
 * Hits by source · 24h (07.15, 07.16): every source with its kind, a bar and
 * the count; where the global rule is off, what it would hide and who
 * switched it off.
 */
export function HitsBySource({ hits, off }: { hits: Record<string, number>; off: ReadonlyMap<string, OffHere> }) {
  const sources = useSources().data
  const names = Array.from(new Set([...(sources ?? []).map((s) => s.name), ...Object.keys(hits)]))
  names.sort((a, b) => (hits[b] ?? 0) - (hits[a] ?? 0) || a.localeCompare(b))
  const max = Math.max(1, ...Object.values(hits))
  return (
    <>
      <div className="flex h-5 items-center justify-between font-medium font-mono text-[11px] text-muted-foreground">
        <span>Hits by source · 24h</span>
        <span className="font-normal">{names.length} sources</span>
      </div>
      {/* soft · 07.15: compact rows, 104px name, 64px bar, count and state at the right. */}
      <ul className="-mx-2.5 flex flex-col" aria-label="Hits by source">
        {names.map((n) => {
          const info = sources?.find((s) => s.name === n)
          const o = off.get(n)
          const c = hits[n] ?? 0
          return (
            <li key={n} className="flex flex-col gap-[3px] rounded-[10px] px-2.5 py-2 hover:bg-hover">
              <div className="flex items-center gap-2.5">
                <StatusDot status={info && isRecent(info.last_ts) ? 'ok' : 'idle'} />
                <span className="w-[104px] shrink-0 truncate font-medium text-xs" title={n}>
                  {n}
                </span>
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                  {info ? kindLabel(info.kind) : ''}
                </span>
                <span className="flex h-1.5 w-16 shrink-0 overflow-clip rounded-full bg-canvas">
                  <span
                    className={o ? 'h-full rounded-full bg-muted-foreground' : 'h-full rounded-full bg-chart-1'}
                    style={{ width: `${Math.round((c / max) * 100)}%` }}
                  />
                </span>
                <span className="flex-1" />
                <span
                  className={cn(
                    'shrink-0 font-medium font-mono text-xs tabular-nums',
                    o || c === 0 ? 'text-muted-foreground' : 'text-foreground',
                  )}
                >
                  {o ? `would hide ${fmtN(c)}` : fmtN(c)}
                </span>
                <span
                  className={cn(
                    'w-16 shrink-0 text-right font-mono text-[11px]',
                    o ? 'font-medium text-warn-ink' : 'text-muted-foreground',
                  )}
                >
                  {o ? 'off here' : 'applies'}
                </span>
              </div>
              {o && (
                <span className="pl-4 font-mono text-[11px] text-muted-foreground">
                  Don’t apply here{o.by ? ` · ${o.by}` : ''}
                  {o.at ? ` · ${fmtDay(o.at)}` : ''}
                </span>
              )}
            </li>
          )
        })}
      </ul>
      <p className="text-[11px] text-muted-foreground leading-4">
        Turning a rule off here is per source: owners do it from Sources → edit → Muted lines. New sources get every
        global rule.
      </p>
    </>
  )
}
