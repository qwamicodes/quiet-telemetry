import { VolumeXIcon, XIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Skeleton } from 'skullet/react'
import { TrendBars } from '@/components/metrics/trend-bars'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

/** What the panel shows as evidence: the top stack frames, or the line's own error fields when there is no stack. */
export type GroupEvidence =
  | { kind: 'frames'; title: string; frames: string }
  | { kind: 'fields'; title: string; fields: [string, ReactNode][]; note?: ReactNode }

export type ErrorGroup = {
  /** "error", or the status a group without an error object is keyed by ("503"). */
  badge: string
  /** "fp_3e91c0 · 41 events · since 09:12" */
  meta: string
  title: string
  /** Events per step over the window. */
  histogram: number[]
  /** Where the window starts and ends: "yesterday 14:00", "now". */
  window: [string, string]
  evidence: GroupEvidence
  /** Routes and shared fields: [what, count]. */
  affected: [string, string][]
  latest: { at: string; id: string; note?: string }
  /** Muted (03.2): who and why, and the events per bar that bring it back. */
  muted?: { note: ReactNode; reopenAt?: number }
}

/**
 * portal · soft · v0.2 03 → the error group panel beside the groups table:
 * what the group is, when it happened, the evidence, what it touched, the
 * latest line, then Open latest flow / Filter stream / Mute group.
 */
export function ErrorGroupPanel({
  group,
  onClose,
  onOpenLatest,
  onOpenId,
  onFilterStream,
  onToggleMute,
  loading,
  className,
}: {
  group: ErrorGroup
  onClose?: () => void
  onOpenLatest?: () => void
  /** The latest line's id, as a link into its flow. */
  onOpenId?: () => void
  onFilterStream?: () => void
  onToggleMute?: () => void
  /** skullet draws the panel from `group` (pass a sample) while this is set. */
  loading?: boolean
  className?: string
}) {
  const g = group
  return (
    <aside
      aria-label={`Error group: ${g.title}`}
      aria-busy={loading || undefined}
      className={cn('flex w-103 shrink-0 flex-col gap-3.5 rounded-card bg-surface px-4.5 pt-4 pb-4.5', className)}
    >
      <header className="flex items-center justify-between gap-2">
        <Skeleton id="metrics-error-group-head" loading={loading} className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={cn(
                'flex h-5 shrink-0 items-center rounded-full px-[7px] font-medium font-mono text-micro',
                g.muted ? 'bg-sunken text-muted-foreground' : 'bg-err-bg text-err-ink',
              )}
            >
              {g.muted ? 'muted' : g.badge}
            </span>
            <span className="truncate font-mono text-micro text-muted-foreground">{g.meta}</span>
          </div>
        </Skeleton>
        {onClose && (
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35"
          >
            <XIcon className="size-3.5" />
          </button>
        )}
      </header>

      <Skeleton id="metrics-error-group" loading={loading} label="Loading error group">
        <div className="flex flex-col gap-3.5">
          <h3 className="font-medium font-mono text-[15px] text-ink leading-[21px]">{g.title}</h3>

          {g.muted && (
            <p className="flex items-start gap-2.5 rounded-row bg-sunken px-3 py-2.5 text-ink-2 text-small leading-[18px]">
              <VolumeXIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span>{g.muted.note}</span>
            </p>
          )}

          <div className="flex flex-col gap-1.5">
            {g.muted?.reopenAt != null && (
              <div className="flex flex-col items-end gap-0.5">
                <span className="font-mono text-[9px] text-faint">unmutes at 2× rate</span>
                <span aria-hidden className="w-full border-faint border-t border-dashed" />
              </div>
            )}
            <TrendBars
              size="panel"
              tone={g.muted ? 'muted' : 'err'}
              ceiling={g.muted?.reopenAt}
              values={g.histogram}
              label={`${g.title}, events over the window`}
            />
            <div className="flex justify-between font-mono text-faint text-micro">
              <span>{g.window[0]}</span>
              <span>{g.window[1]}</span>
            </div>
          </div>

          <Evidence evidence={g.evidence} />

          <section aria-label="Affected" className="flex flex-col gap-2">
            <h4 className="text-micro text-muted-foreground">Affected</h4>
            {g.affected.map(([what, n]) => (
              <div key={what} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate font-mono text-ink text-small">{what}</span>
                <span className="shrink-0 font-mono text-micro text-muted-foreground">{n}</span>
              </div>
            ))}
          </section>

          <section aria-label="Latest" className="flex flex-col gap-1.5">
            <h4 className="text-micro text-muted-foreground">Latest</h4>
            <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
              <span className="font-mono text-ink-2 text-small">{g.latest.at}</span>
              {onOpenId ? (
                <button
                  type="button"
                  onClick={onOpenId}
                  className="font-mono text-brand text-small underline-offset-4 outline-none hover:underline focus-visible:underline"
                >
                  {g.latest.id}
                </button>
              ) : (
                <span className="font-mono text-brand text-small">{g.latest.id}</span>
              )}
              {g.latest.note && (
                <span className="truncate font-mono text-micro text-muted-foreground">{g.latest.note}</span>
              )}
            </div>
          </section>
        </div>
      </Skeleton>

      <div className="flex flex-col gap-2">
        <Button className="h-8 rounded-full font-medium text-small" onClick={onOpenLatest} disabled={loading}>
          Open latest flow
        </Button>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            className="h-7.5 flex-1 rounded-full bg-hover font-medium text-small hover:bg-track"
            onClick={onFilterStream}
            disabled={loading}
          >
            Filter stream
          </Button>
          <Button
            variant="secondary"
            className="h-7.5 flex-1 rounded-full bg-hover font-medium text-small hover:bg-track"
            onClick={onToggleMute}
            disabled={loading}
          >
            {g.muted ? 'Unmute' : 'Mute group'}
          </Button>
        </div>
      </div>
    </aside>
  )
}

/** The grey box: stack frames as written, or the error fields in two columns with why it's grouped this way. */
function Evidence({ evidence }: { evidence: GroupEvidence }) {
  return (
    <section aria-label={evidence.title} className="flex flex-col gap-1.5 rounded-row bg-hover px-3 py-2.5">
      <h4 className="text-micro text-muted-foreground">{evidence.title}</h4>
      {evidence.kind === 'frames' ? (
        <pre className="overflow-x-auto font-mono text-ink text-small leading-[18px]">{evidence.frames}</pre>
      ) : (
        <>
          <dl className="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1.5 font-mono text-small">
            {evidence.fields.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted-foreground">{k}</dt>
                <dd className="text-ink">{v}</dd>
              </div>
            ))}
          </dl>
          {evidence.note && <p className="pt-1 text-micro text-muted-foreground">{evidence.note}</p>}
        </>
      )}
    </section>
  )
}
