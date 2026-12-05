import { Link, useNavigate } from '@tanstack/react-router'
import { ChevronsUpDownIcon, PlugIcon, RefreshCwIcon } from 'lucide-react'
import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import type { LintCheck, LintReport } from '@/gen'
import { useSources } from '@/lib/api'
import { fmtCount } from '@/lib/format'
import { useLint } from '@/lib/lint-api'
import type { GuideTab } from '@/lib/search-params'
import { CHECK_INFO, PHASE_SHORT, PHASES, phaseProgress } from '@/lib/skill'
import { cn } from '@/lib/utils'
import { Command, Tag } from './kit'

/** The source the Guide reads (Set up logging, Verify): the one in the URL, or the first. */
export function useGuideSource(tab: GuideTab, source?: string) {
  const sources = useSources().data
  const visible = (sources ?? []).filter((s) => !s.hidden)
  const current = source ?? visible[0]?.name ?? null
  const navigate = useNavigate()
  useEffect(() => {
    if (!source && current) navigate({ to: '/guide', search: { tab, source: current }, replace: true })
  }, [tab, source, current, navigate])
  return { loaded: !!sources, visible, current }
}

/** Header: Re-check (11.4). */
export function RecheckButton({ source }: { source?: string }) {
  const lint = useLint(source ?? null)
  if (!source) return null
  return (
    <Button type="button" variant="outline" onClick={() => lint.refetch()} disabled={lint.isFetching}>
      <RefreshCwIcon className={cn(lint.isFetching && 'animate-spin')} /> Re-check
    </Button>
  )
}

// ---- 1 · before rollout --------------------------------------------------------------

const PROBES: [string, string][] = [
  ['No line, or two, for a request', 'request_event'],
  ['Line without request_id', 'request_id'],
  ["A 4xx that isn't level error", 'levels'],
  ['A 5xx without an error', 'errors'],
  ['A fake secret in the output', 'redaction'],
]

const OUTPUT: [boolean, string][] = [
  [true, 'list orders              GET  /orders?page=2   200  1 line'],
  [true, 'create order, invalid    POST /orders          400  error'],
  [true, 'unknown route            GET  /nope            404  error'],
  [false, 'list orders + secrets    a fake secret reached stderr:'],
]

function Stage({ n, title }: { n: 1 | 2; title: string }) {
  return (
    <h3 className="flex items-center gap-2.5 font-semibold text-sm leading-[18px]">
      <span className="flex h-[18px] items-center rounded-full bg-track px-1.5 font-mono font-normal text-[11px] text-muted-foreground leading-3">
        {n} · {n === 1 ? 'before' : 'after'} rollout
      </span>
      {title}
    </h3>
  )
}

function BeforeRollout() {
  const verification = PHASES.findIndex((p) => p.id === 'verification')
  return (
    // soft · 11.5: white cards at radius 16, no inner rules.
    <section aria-label="Before rollout" className="flex flex-col rounded-2xl bg-card">
      <div className="flex items-center justify-between gap-4 px-4 pt-4 pb-1">
        <Stage n={1} title="Run the verification script in your repo" />
        <span className="font-mono text-[11px] text-muted-foreground leading-3.5">
          phase {verification} · the agent sets it up
        </span>
      </div>
      <div className="flex flex-col xl:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-3 p-4">
          <p className="text-[13px] text-muted-foreground leading-5">
            It starts your app, sends every probe twice (the second time with fake secrets in headers, query and body)
            and reads stdout and stderr.
          </p>
          <div className="flex flex-col gap-1.5">
            <Command className="self-stretch" copy="bun verify-logging.ts logging-probes.json">
              bun verify-logging.ts logging-probes.json
            </Command>
            <Command className="self-stretch" copy="python verify_logging.py logging-probes.json">
              python verify_logging.py logging-probes.json
            </Command>
          </div>
          <pre className="overflow-x-auto rounded-[11px] bg-hover px-3.5 py-3 font-mono text-[11px] leading-[19px]">
            <span className="mb-1.5 block font-sans text-muted-foreground text-xs">Output</span>
            {OUTPUT.map(([ok, text]) => (
              <span key={text}>
                <span className={ok ? 'text-ok-ink' : 'text-err-ink'}>{ok ? 'ok  ' : 'FAIL'}</span> {text}
                {'\n'}
              </span>
            ))}
            {'       '}
            <span className="text-muted-foreground">"GET /orders?token=quietcanary7c1e HTTP/1.1" 200</span>
            {'\n'}
            <span className="text-muted-foreground">16 requests sent, 16 lines read, </span>
            <span className="text-err-ink">1 problem(s)</span>
          </pre>
        </div>
        <div className="flex shrink-0 flex-col p-4 xl:w-[400px] xl:pl-2">
          <p className="pb-2 text-muted-foreground text-xs leading-4">If it fails → run this phase again</p>
          <ul>
            {PROBES.map(([what, phase]) => (
              <li key={phase} className="flex gap-3 py-[9px]">
                <span className="flex-1 text-[13px] leading-[18px]">
                  {what}
                  {phase === 'redaction' && (
                    <span className="text-muted-foreground">
                      {' '}
                      (or a server access log printing the URL: turn it off)
                    </span>
                  )}
                </span>
                <span className="w-[120px] shrink-0 font-mono text-[11px] text-brand leading-[18px]">
                  {PHASE_SHORT[phase]}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}

// ---- 2 · after rollout ---------------------------------------------------------------

type Result = 'pass' | 'fail' | 'warn' | 'review' | 'optional' | 'na' | 'next'

const RESULT_TONE: Record<Result, 'ok' | 'err' | 'warn' | 'brand' | 'muted'> = {
  pass: 'ok',
  fail: 'err',
  warn: 'warn',
  review: 'warn',
  optional: 'muted',
  na: 'muted',
  next: 'brand',
}

const pct = (share: number | null) => (share == null ? '—' : `${Math.round(share * 100)}%`)

function CheckRow({ c, next, sampled }: { c: LintCheck; next: string | null; sampled: number }) {
  const info = CHECK_INFO[c.id]
  const phase = info?.phase ?? ''
  const missing = c.status === 'fail' || c.status === 'warn' || c.status === 'review'
  const result: Result = missing && phase === next ? 'next' : c.status
  const bar = result === 'pass' ? 'bg-status-ok' : result === 'fail' ? 'bg-status-err' : 'bg-status-warn'
  const showFix = missing && result !== 'next'
  return (
    <li
      aria-label={info?.title ?? c.title}
      className={cn(
        'flex min-h-[38px] items-center gap-3 rounded-[10px] px-2.5 py-1.5',
        result === 'fail' && 'bg-row-error',
        result === 'next' && 'bg-row-selected',
      )}
    >
      <span
        className={cn('w-[230px] shrink-0 text-[13px] leading-[18px]', c.status === 'na' && 'text-muted-foreground')}
      >
        {info?.title ?? c.title}
      </span>
      <span className="w-[120px] shrink-0 font-mono text-[11px] text-brand leading-3.5">
        {PHASE_SHORT[phase] ?? ''}
      </span>
      <span className="flex w-[130px] shrink-0 items-center gap-2 font-mono text-[11px] leading-3.5">
        {c.id === 'secrets' || c.share == null ? (
          <span className={cn(c.share == null ? 'text-muted-foreground' : 'text-foreground')}>
            {c.share == null ? '—' : `${fmtCount(Math.round((1 - c.share) * sampled))} lines`}
          </span>
        ) : (
          <>
            <span className="relative h-1 w-16 shrink-0 overflow-hidden rounded-full bg-track" aria-hidden>
              <span
                className={cn('absolute inset-y-0 left-0 rounded-full', bar)}
                style={{ width: `${c.share * 100}%` }}
              />
            </span>
            <span className={cn(c.share === 0 ? 'text-muted-foreground' : 'text-foreground')}>{pct(c.share)}</span>
          </>
        )}
      </span>
      <span className="flex w-[72px] shrink-0">
        <Tag tone={RESULT_TONE[result]}>{result === 'na' ? 'n/a' : result}</Tag>
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 font-mono text-[11px] leading-4">
        <span className={cn(showFix ? 'text-foreground' : 'text-muted-foreground')}>
          {result === 'next'
            ? "not set up yet: it's the next phase"
            : c.status === 'na'
              ? c.detail.replace(/^no (.*) in the sample$/, 'no $1 from this source yet')
              : c.detail}
        </span>
        {showFix && phase && (
          <span className="text-brand">
            → run {PHASE_SHORT[phase]} again{info?.fix ? `; ${info.fix}` : ''}
          </span>
        )}
      </span>
    </li>
  )
}

const JOB_CHECKS = ['job_id', 'job_scope', 'job_request_id', 'attempt', 'completion']
const order = (id: string) => {
  const i = PHASES.findIndex((p) => p.id === CHECK_INFO[id]?.phase)
  return i < 0 ? PHASES.length : i
}

/** The rows: every check that applied, in phase order; one n/a row stands in for jobs when there are none. */
function rows(r: LintReport) {
  const applied = r.checks.filter((c) => c.status !== 'na')
  const noJobs = r.checks.filter((c) => JOB_CHECKS.includes(c.id)).every((c) => c.status === 'na')
  const parent = r.checks.find((c) => c.id === 'job_request_id') ?? r.checks.find((c) => JOB_CHECKS.includes(c.id))
  return [...applied, ...(noJobs && parent ? [parent] : [])].sort((a, b) => order(a.id) - order(b.id))
}

function SourceSelect({ current, sampled }: { current: string; sampled?: number }) {
  const { visible } = useGuideSource('verify', current)
  const navigate = useNavigate()
  return (
    <label className="relative flex h-7 items-center gap-2 rounded-full bg-hover pr-7 pl-3">
      <span className="font-mono text-[11px] text-muted-foreground">source</span>
      <select
        aria-label="Source to check"
        value={current}
        onChange={(e) => navigate({ to: '/guide', search: { tab: 'verify', source: e.target.value } })}
        className="appearance-none bg-transparent font-medium text-xs outline-none"
      >
        {visible.map((s) => (
          <option key={s.name} value={s.name}>
            {s.display_name ?? s.name}
          </option>
        ))}
      </select>
      {sampled != null && (
        <span className="font-mono text-[11px] text-muted-foreground">· last {fmtCount(sampled)} lines</span>
      )}
      <ChevronsUpDownIcon className="pointer-events-none absolute right-2 size-3.5 text-muted-foreground" />
    </label>
  )
}

function AfterRollout({ source }: { source?: string }) {
  const { loaded, visible, current } = useGuideSource('verify', source)
  const lint = useLint(current)
  const r = lint.data

  if (loaded && visible.length === 0)
    return (
      <section aria-label="After rollout" className="flex flex-col items-start gap-3 rounded-2xl bg-card p-4">
        <Stage n={2} title="quiet checks the lines it receives" />
        <span className="text-muted-foreground text-sm">
          Connect a source, send a few requests, then check its lines.
        </span>
        <Link to="/connect">
          <Button type="button" size="sm">
            <PlugIcon /> Connect a source
          </Button>
        </Link>
      </section>
    )

  const next = r ? (phaseProgress(r.phases_seen).next?.id ?? null) : null
  return (
    <section aria-label="After rollout" className="flex flex-col rounded-2xl bg-card px-2 pb-2">
      <div className="flex items-center justify-between gap-4 px-2 pt-3.5 pb-2">
        <Stage n={2} title="quiet checks the lines it receives" />
        {current && <SourceSelect current={current} sampled={r?.sampled} />}
      </div>
      {!r ? (
        <p className="px-4 py-3 font-mono text-muted-foreground text-xs">
          {lint.isError ? `Could not check ${current}.` : `Checking ${current ?? ''}…`}
        </p>
      ) : r.sampled === 0 ? (
        <div className="flex items-center justify-between px-4 py-3 text-sm">
          <span>{current} has no lines in the window yet.</span>
          <Link to="/" search={{ source: current ?? undefined }} className="text-brand">
            Open stream →
          </Link>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <div className="flex h-7 min-w-[860px] items-center gap-3 px-2.5 text-muted-foreground text-xs">
            <span className="w-[230px] shrink-0">Check</span>
            <span className="w-[120px] shrink-0">Phase</span>
            <span className="w-[130px] shrink-0">In this sample</span>
            <span className="w-[72px] shrink-0">Result</span>
            <span className="flex-1">What quiet saw · fix</span>
          </div>
          <ul aria-label="Checks" className="min-w-[860px]">
            {rows(r).map((c) => (
              <CheckRow key={c.id} c={c} next={next} sampled={r.sampled} />
            ))}
          </ul>
        </div>
      )}
      <p className="mt-1 rounded-[11px] bg-hover px-3 py-2.5 text-muted-foreground text-xs leading-[18px]">
        quiet only sees lines that were written. It can't prove a request never lost its line, or that a secret never
        left the app: the script in your repo covers that.
      </p>
    </section>
  )
}

/** Verify your logs (v0.1.2-11.4): the script before rollout, quiet's checks after. */
export function VerifyLogs({ source }: { source?: string }) {
  return (
    <div className="flex flex-col gap-5">
      <BeforeRollout />
      <AfterRollout source={source} />
    </div>
  )
}
