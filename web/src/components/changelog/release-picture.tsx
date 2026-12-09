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
        {kind === 'phases' ? (
          <Phases />
        ) : kind === 'lines' ? (
          <Lines />
        ) : kind === 'metrics' ? (
          <Metrics />
        ) : kind === 'diagram' ? (
          <Diagram />
        ) : (
          <Story />
        )}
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

const mono = 'font-mono text-[11px] leading-none'

/** v0.1.7: the skill's lines, read as written — a route, a retry, an error by its message, a sampled line's rate. */
function Lines() {
  return (
    <>
      <div className="flex h-7 shrink-0 items-center gap-2.5 px-1">
        <span className="size-1.5 shrink-0 rounded-full bg-status-ok" />
        <span className={cn(mono, 'text-foreground')}>GET /orders/:user → 200</span>
        <span className="flex-1" />
        <span className={cn(mono, 'text-faint')}>41ms</span>
      </div>
      <div className="flex h-7 shrink-0 items-center gap-2.5 px-1">
        <span className="size-1.5 shrink-0 rounded-full bg-status-warn" />
        <span className={cn(mono, 'text-foreground')}>send_receipt</span>
        <span className={cn(mono, 'text-muted-foreground')}>attempt 1 · 2 retries left</span>
      </div>
      <div className="flex h-8 shrink-0 items-center gap-2.5 rounded-[9px] bg-row-error px-2">
        <span className="size-1.5 shrink-0 rounded-full bg-status-err" />
        <span className={cn(mono, 'text-err-ink')}>create_order → 500 · paystack timeout</span>
      </div>
      <div className="flex h-7 shrink-0 items-center gap-2.5 px-1">
        <span className="size-1.5 shrink-0 rounded-full bg-status-ok" />
        <span className={cn(mono, 'text-foreground')}>GET /health → 200</span>
        <span className="flex-1" />
        <span className={cn(mono, 'rounded-full bg-brand/10 px-2 py-1 text-brand')}>sample_rate 0.1</span>
      </div>
    </>
  )
}

/** Requests per minute for the v0.2.0 chart: a steady day with one busy stretch. */
const REQUESTS = [
  34, 36, 33, 38, 40, 37, 41, 39, 43, 42, 45, 44, 47, 52, 58, 61, 57, 50, 46, 44, 45, 43, 46, 48, 47, 49, 51, 50, 53,
  52,
]

/** v0.2.0: metrics from logs — the source tabs, three cards, requests per minute and an error group. */
function Metrics() {
  const w = 360
  const h = 38
  const max = Math.max(...REQUESTS) * 1.15
  const pts = REQUESTS.map((v, i) => [(i / (REQUESTS.length - 1)) * w, h - (v / max) * h] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  return (
    <>
      <div className="flex h-5 shrink-0 items-center gap-3.5 px-0.5 text-[11px]">
        <span className="border-foreground border-b pb-0.5 font-medium text-foreground">Overview</span>
        <span className="text-muted-foreground">Jobs 17</span>
        <span className="text-muted-foreground">Errors 5</span>
        <span className="text-muted-foreground">Fields 31</span>
      </div>
      <div className="flex shrink-0 gap-2">
        {[
          ['Requests', '2,310 /min', 'text-foreground'],
          ['Server errors', '0.41%', 'text-err-ink'],
          ['Latency p95', '212ms', 'text-foreground'],
        ].map(([t, v, tone]) => (
          <span key={t} className="flex h-11 flex-1 flex-col justify-center gap-1 rounded-[9px] bg-hover px-2.5">
            <span className="text-[9px] text-muted-foreground leading-none">{t}</span>
            <span className={cn(mono, 'text-[13px]', tone)}>{v}</span>
          </span>
        ))}
      </div>
      <svg aria-hidden width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="block shrink-0 overflow-visible">
        <path d={`${line} L${w},${h} L0,${h} Z`} fill="var(--soft-brand)" opacity={0.1} />
        <path d={line} fill="none" stroke="var(--soft-brand)" strokeWidth={1.5} strokeLinejoin="round" />
      </svg>
      <div className="flex h-7 shrink-0 items-center gap-2.5 rounded-[9px] bg-row-error px-2">
        <span className="size-1.5 shrink-0 rounded-full bg-status-err" />
        <span className={cn(mono, 'text-err-ink')}>TypeError: Cannot read properties…</span>
        <span className="flex-1" />
        <span className="flex h-3 items-end gap-[2px]">
          {[1, 1, 1, 2, 1, 1, 3, 5, 4, 2].map((v, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed bars
              key={i}
              className="w-[2px] bg-status-err"
              style={{ height: `${v * 20}%` }}
            />
          ))}
        </span>
        <span className={cn(mono, 'text-muted-foreground')}>41</span>
      </div>
    </>
  )
}

/** v0.2.1: a flow step's Diagram tab, drawn again — the line node and its request node, linked. */
function Diagram() {
  const node = (title: string, rows: [string, string][], className: string) => (
    <span
      className={cn(
        'absolute flex flex-col overflow-clip rounded-[9px] border border-line bg-white dark:bg-surface',
        className,
      )}
    >
      <span className="flex h-[22px] items-center justify-between bg-hover px-2">
        <span className={cn(mono, 'text-[10px] text-foreground')}>{title}</span>
        <span className={cn(mono, 'text-[9px] text-muted-foreground')}>{rows.length} keys</span>
      </span>
      {rows.map(([k, v]) => (
        <span key={k} className="flex h-[19px] items-center gap-2 px-2">
          <span className={cn(mono, 'text-[10px] text-muted-foreground')}>{k}</span>
          <span className={cn(mono, 'text-[10px] text-foreground')}>{v}</span>
        </span>
      ))}
    </span>
  )
  return (
    <>
      <div className="flex h-5 shrink-0 items-center gap-3.5 px-0.5 text-[11px]">
        <span className="text-muted-foreground">Fields</span>
        <span className="text-muted-foreground">JSON</span>
        <span className="text-muted-foreground">Raw</span>
        <span className="border-foreground border-b pb-0.5 font-medium text-foreground">Diagram</span>
        <span className="flex-1" />
        <span className="flex h-5 items-center gap-1 rounded-full bg-ok-bg px-2 font-medium text-[11px] text-ok-ink">
          <span className="size-1.5 rounded-full bg-status-ok" />
          drawn
        </span>
      </div>
      <div className="relative flex-1 rounded-[11px] bg-[radial-gradient(var(--color-track)_1px,transparent_1px)] [background-size:12px_12px]">
        <svg aria-hidden width={360} height={150} className="absolute inset-0 block overflow-visible">
          <path d="M162,58 C188,58 186,96 211,96" fill="none" stroke="var(--soft-brand)" strokeWidth={1.5} />
          <circle cx={211} cy={96} r={2.5} fill="var(--soft-brand)" />
        </svg>
        {node(
          'line',
          [
            ['status_code', '200'],
            ['duration_ms', '41'],
            ['msg', 'request'],
          ],
          'top-4 left-3 w-[150px]',
        )}
        {node(
          'request',
          [
            ['method', 'GET'],
            ['route', '/orders/:user'],
          ],
          'top-[66px] left-[214px] w-[136px]',
        )}
      </div>
    </>
  )
}
