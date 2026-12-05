import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { useLint } from '@/lib/lint-api'
import {
  FRAMEWORKS,
  INSTALL_COMMAND,
  PHASES,
  type Phase,
  PLANNED_FRAMEWORKS,
  PROGRESS_FILE,
  phaseProgress,
  RUN_COMMAND,
} from '@/lib/skill'
import { cn } from '@/lib/utils'
import { Command, Tag } from './kit'
import { useGuideSource } from './verify-logs'

const mono = 'font-mono text-foreground text-xs'

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    // soft · 11.2: steps inside one white card, split by an inset hairline.
    <section
      aria-label={title}
      className="relative flex flex-col gap-2.5 px-[18px] py-4 [&+&]:before:absolute [&+&]:before:inset-x-[18px] [&+&]:before:top-0 [&+&]:before:h-px [&+&]:before:bg-line"
    >
      <h3 className="flex items-center gap-2.5 font-semibold text-sm leading-[18px]">
        <span className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-canvas font-mono font-normal text-[11px] leading-3">
          {n}
        </span>
        {title}
      </h3>
      {children}
    </section>
  )
}

type RowState = 'seen' | 'next' | 'not_seen' | 'repo' | 'later' | 'unknown'

function PhaseStatus({ state }: { state: RowState }) {
  const label = {
    seen: 'seen',
    next: 'next',
    not_seen: 'not seen',
    repo: 'in your repo',
    later: 'not yet',
    unknown: '—',
  }[state]
  return (
    <span className="flex w-[118px] shrink-0 items-center gap-1.5 font-mono text-[11px] leading-3.5">
      {state !== 'unknown' && (
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0',
            state === 'seen' && 'rounded-full bg-status-ok',
            state === 'next' && 'rounded-full bg-brand',
            (state === 'not_seen' || state === 'later') && 'rounded-full border border-status-idle',
            state === 'repo' && 'rounded-[2px] border border-status-idle border-dashed',
          )}
        />
      )}
      <span
        className={cn(
          state === 'seen' && 'text-foreground',
          state === 'next' && 'font-medium text-brand',
          !['seen', 'next'].includes(state) && 'text-muted-foreground',
        )}
      >
        {label}
      </span>
    </span>
  )
}

function PhaseRow({ i, p, state }: { i: number; p: Phase; state: RowState }) {
  const done = state === 'seen' || state === 'unknown'
  return (
    <li
      aria-current={state === 'next' ? 'step' : undefined}
      className={cn('flex h-9 items-center gap-3 rounded-[10px] px-2.5', state === 'next' && 'bg-row-selected')}
    >
      <span
        className={cn(
          'w-6 shrink-0 font-mono text-[11px] leading-3.5',
          state === 'next' ? 'text-brand' : 'text-muted-foreground',
        )}
      >
        {String(i).padStart(2, '0')}
      </span>
      <span
        className={cn(
          'w-[196px] shrink-0 truncate text-[13px] leading-[18px]',
          state === 'next' && 'font-semibold',
          !done && state !== 'next' && 'text-muted-foreground',
        )}
      >
        {p.name}
      </span>
      <span
        className={cn(
          'min-w-0 flex-1 truncate font-mono text-[11px] leading-3.5',
          state === 'next' ? 'text-brand' : done ? 'text-syntax-key' : 'text-muted-foreground',
        )}
      >
        {p.adds}
      </span>
      <PhaseStatus state={state} />
    </li>
  )
}

/** The source card: how many phases its lines show, and what's next. */
function SourceProgress({
  source,
  loaded,
  seen,
}: {
  source: string | null
  loaded: boolean
  seen: string[] | undefined
}) {
  if (loaded && !source)
    return (
      <section className="flex flex-col gap-3 rounded-2xl bg-card p-4" aria-label="Your progress">
        <h3 className="font-semibold text-sm leading-[18px]">Your progress</h3>
        <p className="text-[13px] text-muted-foreground leading-5">
          Connect a source and quiet shows which phases its lines already have.
        </p>
        <Link to="/connect" className="text-brand text-sm hover:underline">
          Connect a source →
        </Link>
      </section>
    )
  const { count, next } = phaseProgress(seen ?? [])
  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-card p-4" aria-label="Your progress">
      <div className="flex items-center justify-between gap-3">
        <h3 className="truncate font-semibold text-sm leading-[18px]">{source ?? '…'}</h3>
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground leading-3.5">from its lines</span>
      </div>
      {seen ? (
        <>
          <p className="flex items-baseline gap-2">
            <span className="font-medium font-mono text-[28px] leading-8 tracking-tight">
              {count} of {PHASES.length}
            </span>
            <span className="text-[13px] text-muted-foreground leading-[18px]">phases seen</span>
          </p>
          <div
            className="flex h-1.5 gap-0.5 *:basis-0 [&>*:first-child]:rounded-l-full [&>*:last-child]:rounded-r-full"
            aria-hidden
          >
            {count > 0 && <span className="bg-status-ok" style={{ flexGrow: count }} />}
            {next && <span className="flex-1 bg-brand" />}
            <span className="bg-track" style={{ flexGrow: PHASES.length - count - (next ? 1 : 0) }} />
          </div>
          <p className="text-[13px] text-muted-foreground leading-5">
            {next ? (
              <>
                Next is <span className="font-medium text-foreground">{next.name}</span>. The setup isn't complete until
                every phase is done: later phases add sampling, jobs, bodies and goals.
              </>
            ) : (
              <>
                Every phase quiet can see is in its lines. Run <span className="text-foreground">Verification</span> in
                your repo before rollout.
              </>
            )}
          </p>
        </>
      ) : (
        <p className="font-mono text-muted-foreground text-xs">Reading its lines…</p>
      )}
    </section>
  )
}

function Frameworks() {
  return (
    <section className="flex flex-col rounded-2xl bg-card px-2 pb-2" aria-label="Frameworks">
      <div className="flex items-center justify-between px-2 pt-3.5 pb-2">
        <h3 className="font-semibold text-sm leading-[18px]">Frameworks</h3>
        <span className="font-mono text-[11px] text-muted-foreground leading-3.5">the agent detects yours</span>
      </div>
      <ul>
        {FRAMEWORKS.map((f) => (
          <li key={f.name} className="flex h-9 items-center gap-2.5 px-2">
            <span className="flex-1 text-[13px] leading-[18px]">
              {f.name} <span className="font-mono text-[11px] text-muted-foreground">{f.runtime}</span>
            </span>
            <Tag tone={f.status === 'ready' ? 'ok' : 'brand'}>{f.status}</Tag>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-1 px-2 pt-2">
        <p className="font-mono text-[11px] text-muted-foreground leading-4">
          planned: {PLANNED_FRAMEWORKS.join(' · ')}
        </p>
        <p className="text-muted-foreground text-xs leading-[18px]">
          Not listed? The agent can draft your framework's phases from Elysia's, marked untested, for you to review.
        </p>
      </div>
    </section>
  )
}

const RUNS: [string, ReactNode][] = [
  [
    'Look',
    <>
      It lists what's already there, file by file. <span className="text-foreground">Stop.</span>
    </>,
  ],
  [
    'Choose',
    <>
      It lists the options; you pick. No defaults. <span className="text-foreground">Stop.</span>
    </>,
  ],
  ['Build', 'Your folders, your logger, values in one constants file, with tests.'],
  [
    'Done',
    <>
      It shows the diff and sample lines, then records the phase in <span className={mono}>{PROGRESS_FILE}</span>.{' '}
      <span className="text-foreground">Stop.</span>
    </>,
  ],
]

function HowAPhaseRuns() {
  return (
    <section className="flex flex-col gap-2.5 rounded-2xl bg-card p-4" aria-label="How a phase runs">
      <h3 className="font-semibold text-sm leading-[18px]">How a phase runs</h3>
      <dl className="flex flex-col gap-2.5">
        {RUNS.map(([k, v]) => (
          <div key={k} className="flex gap-2.5">
            <dt className="w-[52px] shrink-0 font-mono text-[11px] text-brand leading-[18px]">{k}</dt>
            <dd className="text-[13px] text-muted-foreground leading-[18px]">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** Set up logging (v0.1.2-11.2): install the skill, run it, and the phases this source shows. */
export function SetupLogging({ source }: { source?: string }) {
  const { loaded, current } = useGuideSource('setup', source)
  const lint = useLint(current)
  const seen = lint.data?.phases_seen
  const { seen: seenSet, next } = phaseProgress(seen ?? [])
  const stateOf = (p: Phase): RowState => {
    if (p.kind === 'repo') return 'repo'
    if (p.kind === 'later') return 'later'
    if (!seen) return 'unknown'
    if (seenSet.has(p.id)) return 'seen'
    return p.id === next?.id ? 'next' : 'not_seen'
  }

  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_376px]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col rounded-2xl bg-card py-1">
          <Step n={1} title="Install the skill">
            <Command className="self-stretch" copy={INSTALL_COMMAND}>
              {INSTALL_COMMAND}
            </Command>
            <p className="text-[13px] text-muted-foreground leading-5">
              Or copy <span className={mono}>skills/quiet-logging</span> into{' '}
              <span className={mono}>.claude/skills/</span>. Once per repo.
            </p>
          </Step>
          <Step n={2} title="Ask your agent to run it">
            <Command sign=">" className="self-stretch" copy={RUN_COMMAND}>
              {RUN_COMMAND}
            </Command>
            <p className="text-[13px] text-muted-foreground leading-5">
              It runs the next phase, stops for your review, and records it in{' '}
              <span className={mono}>{PROGRESS_FILE}</span>. Run it again for the next one.
            </p>
          </Step>
        </div>
        <section aria-label="The phases" className="flex flex-col rounded-2xl bg-card px-2 pb-2">
          <div className="flex items-center justify-between gap-4 px-2.5 pt-3.5 pb-3">
            <div className="flex flex-col gap-0.5">
              <h3 className="font-semibold text-sm leading-[18px]">The {PHASES.length} phases</h3>
              <span className="font-mono text-[11px] text-muted-foreground leading-3.5">
                in order · each builds on the ones before it
              </span>
            </div>
            {current && (
              <span className="truncate font-mono text-[11px] text-muted-foreground leading-3.5">
                seen in {current}'s lines
              </span>
            )}
          </div>
          <div className="flex h-7 items-center gap-3 px-2.5 text-muted-foreground text-xs">
            <span className="w-6 shrink-0">#</span>
            <span className="w-[196px] shrink-0">Phase</span>
            <span className="flex-1">Adds to the line</span>
            <span className="w-[118px] shrink-0">Status</span>
          </div>
          <ol>
            {PHASES.map((p, i) => (
              <PhaseRow key={p.id} i={i} p={p} state={stateOf(p)} />
            ))}
          </ol>
        </section>
      </div>
      <aside className="flex flex-col gap-4">
        <SourceProgress source={current} loaded={loaded} seen={seen} />
        <Frameworks />
        <HowAPhaseRuns />
      </aside>
    </div>
  )
}
