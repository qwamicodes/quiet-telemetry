import { CircleAlertIcon, TriangleAlertIcon } from 'lucide-react'
import { type ComponentProps, type ReactNode, useId } from 'react'
import { Button } from '@/components/ui/button'
import type { Destination, DestinationKind } from '@/gen'
import { fmtClock, getDisplayTimeZone } from '@/lib/format'
import { cn } from '@/lib/utils'

// Shared pieces of Settings → Storage, drawn to the "quiet · v1.1 storage &
// retention" boards (v1.1-01…29).

/**
 * A 28px secondary button: a grey track pill on the canvas and on white cards
 * alike (soft · 13.x). Pass `variant` for success (Activate) and the like.
 */
export function OBtn({ className, variant, ...p }: ComponentProps<typeof Button>) {
  return (
    <Button
      variant={variant ?? 'secondary'}
      size="sm"
      className={cn(
        'h-7 px-3 font-medium text-xs',
        !variant && 'bg-track hover:bg-sunken dark:bg-track dark:hover:bg-sunken',
        className,
      )}
      {...p}
    />
  )
}

/** A 28px ink button (the boards' primary action). */
export function PBtn({ className, ...p }: ComponentProps<typeof Button>) {
  return <Button size="sm" className={cn('h-7 px-3 font-medium text-xs', className)} {...p} />
}

/** The destructive dialog action: the red soft pill. */
export function DBtn({ className, ...p }: ComponentProps<typeof Button>) {
  return <Button variant="destructive" size="sm" className={cn('h-7 px-3 font-medium text-xs', className)} {...p} />
}

/** A mono tag: `Garage · local`, `Cloudflare R2`; `ok` greens it (Active). */
export function Tag({ children, tone }: { children: ReactNode; tone?: 'ok' | 'warn' | 'err' }) {
  return (
    <span
      className={cn(
        // soft · 13.01: 3px × 9px chips; the mono label stays regular weight.
        'inline-flex h-5 w-max shrink-0 items-center rounded-full bg-track px-[9px] font-mono text-[11px] text-muted-foreground leading-[14px]',
        tone === 'ok' && 'bg-ok-bg text-ok-ink',
        tone === 'warn' && 'bg-warn-bg text-warn-ink',
        tone === 'err' && 'bg-err-bg text-err-ink',
      )}
    >
      {children}
    </span>
  )
}

/** A bordered card with an optional 40px header row. */
export function Card({
  title,
  aside,
  children,
  className,
  label,
}: {
  title?: ReactNode
  aside?: ReactNode
  children?: ReactNode
  className?: string
  label?: string
}) {
  return (
    <section aria-label={label} className={cn('flex flex-col overflow-clip rounded-2xl bg-card', className)}>
      {title != null && (
        <div className="flex min-h-11 items-center gap-2 border-line border-b px-4 py-2.5">
          <h3 className="flex-1 font-semibold text-[13px] leading-[18px]">{title}</h3>
          {aside}
        </div>
      )}
      {children}
    </section>
  )
}

/** A label / value row in a card (`Bucket  quiet-production`). */
export function KV({
  k,
  children,
  muted,
  width = 'w-[140px]',
  tone,
}: {
  k: ReactNode
  children: ReactNode
  muted?: boolean
  width?: string
  tone?: 'err'
}) {
  return (
    <div className="flex items-center gap-3">
      <span className={cn('shrink-0 text-xs leading-[18px]', width)}>{k}</span>
      <span
        className={cn(
          'min-w-0 break-all font-mono text-xs leading-[18px]',
          muted && 'text-muted-foreground',
          tone === 'err' && 'text-level-error',
        )}
      >
        {children}
      </span>
    </div>
  )
}

/** A card row with a top border: `Pending data   143 MB · 14,280 events`. */
export function Row({ k, children, width = 'w-[200px]' }: { k: ReactNode; children: ReactNode; width?: string }) {
  return (
    // A hairline only between rows; the card header already draws one above the first.
    <div className="flex items-center gap-3 border-line px-4 py-3 [&+&]:border-t">
      <span className={cn('shrink-0 text-xs leading-[18px]', width)}>{k}</span>
      <span className="min-w-0 flex-1 break-words font-mono text-muted-foreground text-xs leading-[18px]">
        {children}
      </span>
    </div>
  )
}

// soft · 13.01 (brand: tinted, radius 16, dot) · 13.05 (err / warn note: the light tint
// and a dot) · 13.14 / .15 / .18 (`banner`: the stronger fill at radius 11, an icon,
// white actions). err and warn titles take the tone's ink.
const CALLOUT = {
  brand: 'rounded-2xl bg-brand-tint',
  /** soft · 14.19–.20: a white strip at radius 11 with the brand dot (Search's banners). */
  plain: 'rounded-[11px] bg-card',
  err: 'rounded-[11px] bg-row-error',
  warn: 'rounded-[11px] bg-warn-tint',
} as const
const BANNER = {
  brand: 'rounded-2xl bg-brand-tint',
  plain: 'rounded-[11px] bg-card',
  err: 'rounded-[11px] bg-err-bg',
  warn: 'rounded-[11px] bg-warn-bg',
} as const

/** The boards' tinted note: brand (info), err, warn. */
export function Callout({
  tone = 'brand',
  title,
  children,
  action,
  role,
  icon,
  banner = false,
}: {
  tone?: keyof typeof CALLOUT
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
  role?: 'alert' | 'status'
  /** Replaces the tone dot (13.09 uses an info icon). */
  icon?: ReactNode
  /** The page-level alert: stronger fill, an icon, white actions (13.14). */
  banner?: boolean
}) {
  return (
    // soft · 13.01: tinted card at radius 16, a 6px tone dot, title, then the copy in ink-2.
    <div role={role} className={cn('flex items-center gap-3 px-4 py-3.5', (banner ? BANNER : CALLOUT)[tone])}>
      {icon || (banner && (tone === 'err' || tone === 'warn')) ? (
        <span aria-hidden className="mt-0.5 flex shrink-0 self-start [&_svg]:size-3.5">
          {icon ??
            (tone === 'err' ? (
              <CircleAlertIcon className="text-status-err" />
            ) : (
              <TriangleAlertIcon className="text-status-warn" />
            ))}
        </span>
      ) : (
        <span
          aria-hidden
          className={cn(
            'mt-1.5 size-1.5 shrink-0 self-start rounded-full',
            tone === 'brand' || tone === 'plain' ? 'bg-brand' : tone === 'err' ? 'bg-status-err' : 'bg-status-warn',
          )}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p
          className={cn(
            'text-[13px] leading-[18px]',
            tone === 'brand' || tone === 'plain' ? 'font-medium' : 'font-semibold',
            tone === 'err' && 'text-err-ink',
            tone === 'warn' && 'text-warn-ink',
          )}
        >
          {title}
        </p>
        {children && <div className="text-ink-2 text-xs leading-[18px]">{children}</div>}
      </div>
      {action && (
        <div
          className={cn(
            'flex shrink-0 gap-2',
            banner && (tone === 'err' || tone === 'warn') && '[&>*]:bg-surface [&>*]:hover:bg-hover',
          )}
        >
          {action}
        </div>
      )}
    </div>
  )
}

/** Dot + text: `● Up to date`. */
export function StatusLine({ tone, children }: { tone: 'ok' | 'warn' | 'err' | 'idle'; children: ReactNode }) {
  return (
    <span className="flex items-center gap-3 text-xs leading-[18px]">
      <Dot tone={tone} />
      {children}
    </span>
  )
}

export function Dot({ tone }: { tone: 'ok' | 'warn' | 'err' | 'idle' }) {
  return (
    <span
      aria-hidden
      className={cn(
        'size-1.5 shrink-0 rounded-full',
        tone === 'ok' && 'bg-status-ok',
        tone === 'warn' && 'bg-status-warn',
        tone === 'err' && 'bg-status-err',
        tone === 'idle' && 'bg-status-idle',
      )}
    />
  )
}

/** An 8px rounded meter on the track colour. */
export function Meter({ ratio, tone, label }: { ratio: number; tone?: 'warn' | 'err'; label: string }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: an 8px styled bar; <meter> cannot be styled to the board
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(ratio * 100)}
      className="flex h-2 shrink-0 overflow-clip rounded-full bg-track"
    >
      <div
        className={cn(
          'h-2 rounded-full',
          tone === 'warn' ? 'bg-status-warn' : tone === 'err' ? 'bg-status-err' : 'bg-chart-1',
        )}
        style={{ width: `${Math.min(100, Math.max(0, ratio * 100))}%` }}
      />
    </div>
  )
}

/** A form field: 12px label, 32px mono input on the card colour, hint. */
export function Field({
  label,
  hint,
  className,
  suffix,
  id,
  onCard,
  ...input
}: ComponentProps<'input'> & {
  label: ReactNode
  hint?: ReactNode
  suffix?: ReactNode
  /** Inside a white card the input is the grey well (13.10). */
  onCard?: boolean
}) {
  const auto = useId()
  const inputId = id ?? auto
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <label htmlFor={inputId} className="font-medium text-xs leading-4">
        {label}
      </label>
      {/* soft · 13.04: fields sit on the canvas, so the input is the white surface. */}
      <span
        className={cn(
          'flex h-8 items-center gap-3 rounded-[11px] px-3 focus-within:ring-2 focus-within:ring-ring/35',
          onCard ? 'bg-hover' : 'bg-surface',
        )}
      >
        <input
          id={inputId}
          aria-describedby={hint ? `${inputId}-hint` : undefined}
          className="min-w-0 flex-1 bg-transparent font-mono text-xs leading-[18px] outline-none placeholder:text-muted-foreground"
          {...input}
        />
        {suffix}
      </span>
      {hint && (
        <span id={`${inputId}-hint`} className="text-muted-foreground text-xs leading-4">
          {hint}
        </span>
      )}
    </div>
  )
}

/** Header for a storage screen: 20px title, subtitle, one action on the right. */
export function StorageHeader({ title, sub, action }: { title: ReactNode; sub: ReactNode; action?: ReactNode }) {
  return (
    <header className="flex items-start gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h2 className="font-semibold text-xl leading-6 tracking-tight">{title}</h2>
        <p className="text-[13px] text-muted-foreground leading-[18px]">{sub}</p>
      </div>
      {action}
    </header>
  )
}

export const KIND_NAME: Record<DestinationKind, string> = {
  garage: 'Garage',
  r2: 'Cloudflare R2',
  s3: 'Amazon S3',
  s3_compatible: 'S3-compatible',
}

/** `R2`, `S3`, `Garage` — the short provider name in dialogs and tags. */
export const KIND_SHORT: Record<DestinationKind, string> = {
  garage: 'Garage',
  r2: 'R2',
  s3: 'S3',
  s3_compatible: 'S3-compatible',
}

/** Garage that quiet set up next to itself ("this host"). */
export const isLocalGarage = (d: Pick<Destination, 'kind' | 'name'>) => d.kind === 'garage' && d.name === 'garage-local'

/** What a connector is called on screen: the bootstrap Garage reads `Garage`. */
export const connectorName = (d: Pick<Destination, 'kind' | 'name'>) => (isLocalGarage(d) ? 'Garage' : d.name)

/** `Garage · local`, `production-r2 · R2`. */
export const connectorTag = (d: Destination) =>
  isLocalGarage(d) ? 'Garage · local' : `${d.name} · ${KIND_SHORT[d.kind]}`

/** `23.8 GB`, `100 GB`, `1.90 GB`, `143 MB`. */
export function fmtSize(b: number): string {
  if (b < 1e6) return `${Math.max(0, Math.round(b / 1e3))} KB`
  if (b < 1e9) return `${Math.round(b / 1e6)} MB`
  const g = b / 1e9
  return `${g >= 100 ? Math.round(g) : g >= 10 ? g.toFixed(1) : g.toFixed(2)} GB`
}

/** The display timezone for Intl (`local` means the browser's own). */
const zone = () => {
  const tz = getDisplayTimeZone()
  return tz && tz !== 'local' ? tz : undefined
}

/** A limit as set: `5 GB`, `100 GB`, `2.5 GB`. */
export function fmtLimit(b: number): string {
  return b >= 1e9 ? `${+(b / 1e9).toFixed(2)} GB` : fmtSize(b)
}

const parts = (ts: number) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: zone(),
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })
      .formatToParts(ts)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>

/** `09 Nov`. */
export function fmtD(ts: number): string {
  const p = parts(ts)
  return `${p.day} ${p.month}`
}

/** `09 Nov 2026`. */
export function fmtDY(ts: number): string {
  const p = parts(ts)
  return `${p.day} ${p.month} ${p.year}`
}

/** `09 Nov 2026, 08:12`. */
export const fmtDYT = (ts: number) => `${fmtDY(ts)}, ${fmtClock(ts)}`

/** `21 Nov, 14:09`. */
export const fmtDT = (ts: number) => `${fmtD(ts)}, ${fmtClock(ts)}`

/** `09 Nov — now`, `09 Nov — 22 Nov, 14:07`. */
export function fmtRange(first: number, last: number | null, now = Date.now()): string {
  return `${fmtD(first)} — ${last == null || now - last < 2 * 3_600_000 ? 'now' : fmtDT(last)}`
}
