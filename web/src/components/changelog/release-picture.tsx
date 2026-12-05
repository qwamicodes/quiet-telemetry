import type { CSSProperties } from 'react'
import type { Picture } from '@/lib/releases'
import { cn } from '@/lib/utils'

/**
 * A release's picture: a drawn UI vignette, not a screenshot (Changelog view
 * notes). One 400 × 230 panel on a brand-tinted frame; the update card shows
 * the same panel scaled down.
 */
export function ReleasePicture({ kind, size }: { kind: Picture; size: 'sheet' | 'card' }) {
  const card = size === 'card'
  const panel: CSSProperties = card
    ? { left: 22, top: 20, transform: 'scale(0.44)' }
    : { left: '50%', top: 36, transform: 'translateX(-50%)' }
  return (
    <div
      aria-hidden
      className={cn(
        'relative shrink-0 overflow-clip bg-brand/8',
        card ? 'h-[124px] w-full rounded-[12px]' : 'h-[232px] w-full max-w-[568px] rounded-2xl',
      )}
    >
      <div
        style={panel}
        className="absolute flex h-[230px] w-[400px] origin-top-left flex-col gap-3 rounded-2xl bg-white p-5 shadow-[0_6px_20px_rgb(17_18_20/8%)] dark:bg-surface"
      >
        {kind === 'phases' ? <Phases /> : <Story />}
      </div>
    </div>
  )
}

const bar = 'h-1.5 shrink-0 rounded-full'

/** v0.1.3: the skill's phases, three done and the next one up. */
function Phases() {
  return (
    <>
      <div className="flex h-6 shrink-0 items-center gap-2.5">
        <span className={cn(bar, 'h-2 w-24 bg-track')} />
        <span className="flex-1" />
        <span className="font-mono text-[11px] text-muted-foreground">16 phases</span>
      </div>
      {[150, 120, 170].map((w) => (
        <div key={w} className="flex h-4 shrink-0 items-center gap-2.5">
          <span className="size-3 shrink-0 rounded-full bg-status-ok" />
          <span className={cn(bar, 'bg-track')} style={{ width: w }} />
        </div>
      ))}
      <div className="flex h-[22px] shrink-0 items-center gap-2.5 rounded-[9px] bg-brand/6 px-2">
        <span className="size-3 shrink-0 rounded-full border-2 border-brand" />
        <span className={cn(bar, 'w-[140px] bg-brand/20')} />
        <span className="flex-1" />
        <span className="font-medium font-mono text-[11px] text-brand">next</span>
      </div>
      <div className="flex h-4 shrink-0 items-center gap-2.5">
        <span className="size-3 shrink-0 rounded-full border-2 border-track" />
        <span className={cn(bar, 'w-[110px] bg-hover')} />
      </div>
    </>
  )
}

/** v0.1.4: an opened stream row telling its request's story. */
function Story() {
  return (
    <>
      <div className="flex h-6 shrink-0 items-center gap-2.5">
        <span className={cn(bar, 'h-2 w-24 bg-track')} />
        <span className="flex-1" />
        <span className="flex h-5 items-center gap-1 rounded-full bg-err-bg px-2 font-medium text-[11px] text-err-ink">
          <span className="size-1.5 rounded-full bg-status-err" />
          502 · failed at charge
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        <span className="size-1.5 rounded-full bg-faint" />
        <span className={cn(bar, 'w-10 bg-track')} />
        <span className={cn(bar, 'w-40 bg-track')} />
      </div>
      <div className="flex shrink-0 flex-col gap-2 rounded-[11px] bg-row-error px-3 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="size-1.5 rounded-full bg-status-err" />
          <span className={cn(bar, 'w-10 bg-err-bg')} />
          <span className={cn(bar, 'w-44 bg-err-bg')} />
        </div>
        <div className="flex gap-1.5 pl-4">
          {['Recorded', 'In', 'Out'].map((t) => (
            <span key={t} className="flex h-9 flex-1 flex-col justify-center gap-1 rounded-lg bg-white/80 px-2">
              <span className="font-medium text-[9px] text-muted-foreground leading-none">{t}</span>
              <span className={cn(bar, 'h-1 w-12 bg-track')} />
            </span>
          ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        <span className="size-1.5 rounded-full bg-status-ok" />
        <span className={cn(bar, 'w-10 bg-track')} />
        <span className={cn(bar, 'w-32 bg-track')} />
      </div>
    </>
  )
}
