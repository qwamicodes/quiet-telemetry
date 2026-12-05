import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import {
  ArrowRightIcon,
  BotIcon,
  ChevronRightIcon,
  GaugeIcon,
  HashIcon,
  KeyboardIcon,
  ListIcon,
  PlugIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { GUIDE_TARGET, GuideTabs } from '@/components/guide/guide-tabs'
import { IdsFlows } from '@/components/guide/ids-flows'
import { Command, CopyInstallButton, Tag } from '@/components/guide/kit'
import { SetupLogging } from '@/components/guide/setup-logging'
import { TheLine } from '@/components/guide/the-line'
import { RecheckButton, VerifyLogs } from '@/components/guide/verify-logs'
import { Caps } from '@/components/settings/kit'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { WhatsNewBanner } from '@/components/whats-new/whats-new-banner'
import type { GuideTab } from '@/lib/search-params'
import { FRAMEWORKS, INSTALL_COMMAND, PHASES } from '@/lib/skill'
import { cn } from '@/lib/utils'
import { useSeenOnVisit } from '@/lib/whats-new'

const TITLES: Record<GuideTab, [string, string]> = {
  overview: [
    'How to use quiet',
    'From a running container to a request you can follow end to end, in about ten minutes.',
  ],
  setup: [
    'Set up logging',
    'Install the skill once. Your coding agent then adds the logging one phase at a time, and you review each one.',
  ],
  line: ['The line', 'One JSON line per request, job attempt or scheduled run. Every framework writes the same shape.'],
  ids: [
    'Ids & flows',
    'quiet joins lines that share an id. Get the ids right and a request, the job it enqueued and every retry open as one flow.',
  ],
  verify: [
    'Verify your logs',
    'Before rollout, a script in your repo. After rollout, quiet checks the live lines. Every failure names the phase to run again.',
  ],
}

/** `/guide` (boards v0.1.0-11.x, v0.1.2-11.1 … 11.4). */
export function GuidePage() {
  const search = useSearch({ from: '/guide' })
  const tab: GuideTab = search.tab ?? 'overview'
  useSeenOnVisit(GUIDE_TARGET[tab])
  const navigate = useNavigate()
  const [title, sub] = TITLES[tab]

  return (
    <div className="min-h-0 flex-1 overflow-auto" data-guide-scroll>
      <div className="mx-auto flex max-w-[1192px] flex-col px-8 pt-7 pb-10">
        <header className="flex items-end justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            <h1 className="font-semibold text-xl leading-6 tracking-tight">{title}</h1>
            <p className="text-[13px] text-muted-foreground leading-[18px]">{sub}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {tab === 'verify' ? (
              <RecheckButton source={search.source} />
            ) : (
              <Button
                type="button"
                variant="outline"
                className="h-8 text-xs"
                onClick={() => navigate({ to: '/guide', search: { tab: 'verify', source: search.source } })}
              >
                <GaugeIcon /> Verify my logs
              </Button>
            )}
            <CopyInstallButton />
          </div>
        </header>
        <div className="mt-4 mb-6">
          <GuideTabs active={tab} search={search} />
        </div>
        {tab === 'overview' && <WhatsNewBanner className="mb-5" />}
        {tab === 'overview' && <Overview />}
        {tab === 'setup' && <SetupLogging source={search.source} />}
        {tab === 'line' && <TheLine />}
        {tab === 'ids' && <IdsFlows />}
        {tab === 'verify' && <VerifyLogs source={search.source} />}
      </div>
    </div>
  )
}

// ---- Overview (11.1) ------------------------------------------------------------

function StepCard({
  n,
  title,
  body,
  link,
  children,
}: {
  n: number
  title: string
  body: string
  link: ReactNode
  children: ReactNode
}) {
  return (
    // soft · 11.1: a white card at radius 16; the number sits in a round track chip.
    <section className="flex min-w-0 flex-col gap-3 overflow-clip rounded-2xl bg-card p-4" aria-label={title}>
      <h3 className="flex items-center gap-2.5 font-semibold text-[14px] leading-5">
        <span className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-track font-mono font-semibold text-[11px]">
          {n}
        </span>
        {title}
      </h3>
      <div className="flex h-24 shrink-0 flex-col justify-center gap-2">{children}</div>
      <p className="text-muted-foreground text-xs leading-[18px]">{body}</p>
      <span className="flex-1" />
      <div className="font-medium text-brand text-xs">{link}</div>
    </section>
  )
}

const linkCls = 'inline-flex items-center gap-1 hover:underline [&_svg]:size-3'

function Overview() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <Caps>How quiet works</Caps>
        <div className="grid grid-cols-4 gap-3">
          <StepCard
            n={1}
            title="Connect a source"
            body="Mount docker.sock read-only, or point Vector, Fluent Bit, OTLP or a pipe at quiet. No agent on v0.1."
            link={
              <Link to="/connect" className={linkCls}>
                Connect a source <ArrowRightIcon className="size-3.5" />
              </Link>
            }
          >
            <div className="flex gap-1.5 font-mono font-semibold text-[11px]">
              {['D', 'V', 'F', 'O', 'S'].map((k, i) => (
                <span
                  key={k}
                  className={cn(
                    'flex size-[26px] items-center justify-center rounded-lg',
                    i === 0 ? 'bg-brand-tint' : 'bg-track',
                  )}
                >
                  {k}
                </span>
              ))}
            </div>
            <p className="font-mono text-[11px] text-muted-foreground leading-[14px]">
              docker.sock first; 4 more kinds
            </p>
          </StepCard>
          <StepCard
            n={2}
            title="Watch the stream"
            body="Every JSON line, live, newest at the bottom. Filter by level or any key:value; space pauses."
            link={
              <Link to="/" className={linkCls}>
                Open the stream <ArrowRightIcon className="size-3.5" />
              </Link>
            }
          >
            <div className="flex flex-col overflow-clip rounded-[11px] bg-hover font-mono text-[11px] leading-[14px]">
              {[
                ['07:33', 'error', 'POST /charge', '402'],
                ['07:34', 'info', 'POST /orders', '201'],
                ['07:35', 'error', 'GET /reports', '500'],
              ].map(([t, l, f, s]) => (
                <div
                  key={t}
                  className={cn('flex h-[22px] items-center gap-2 rounded-md px-1.5', t === '07:35' && 'bg-row-error')}
                >
                  <span className="text-muted-foreground">{t}</span>
                  <span
                    className={cn(
                      'flex h-5 items-center gap-[5px] rounded-full px-1.5 font-medium leading-3',
                      l === 'info' ? 'bg-level-info-muted text-level-info' : 'bg-level-error-muted text-level-error',
                    )}
                  >
                    <span className={cn('size-1.5 rounded-full', l === 'info' ? 'bg-brand' : 'bg-status-err')} />
                    {l}
                  </span>
                  <span className="flex-1 truncate">{f}</span>
                  <span className={l === 'error' ? 'text-level-error' : 'text-muted-foreground'}>{s}</span>
                </div>
              ))}
            </div>
          </StepCard>
          <StepCard
            n={3}
            title="Open a line as a flow"
            body="Lines that share request_id or job_id join one flow: the request, the job it enqueued, every retry."
            link={
              <Link to="/guide" search={{ tab: 'ids' }} className={linkCls}>
                Open a sample flow <ArrowRightIcon className="size-3.5" />
              </Link>
            }
          >
            <div className="flex flex-col gap-1 font-medium font-mono text-[11px] leading-[14px]">
              <span className="flex h-6 items-center gap-1.5 self-stretch rounded-full bg-background px-2">
                <StatusDot status="ok" /> POST /payouts
              </span>
              <span className="flex items-center gap-1.5 pl-3 font-normal text-[10px] text-brand leading-3">
                <span className="h-3 w-px bg-brand" />
                request_id
              </span>
              <span className="flex gap-1.5">
                <span className="flex h-6 items-center gap-1.5 rounded-full bg-[#FDF6E4] px-2 dark:bg-warn-tint">
                  <StatusDot status="warn" /> payout-88-1300
                </span>
                <span className="flex h-6 items-center gap-1.5 rounded-full bg-row-error px-2">
                  <StatusDot status="err" /> try 2
                </span>
              </span>
            </div>
          </StepCard>
          <StepCard
            n={4}
            title="Read the field card"
            body="Open a record: request, response, context and typed errors. JSON and Raw show sanitized data; redacted values cannot be revealed."
            link={
              <Link to="/guide" search={{ tab: 'line' }} className={linkCls}>
                How fields are read <ArrowRightIcon className="size-3.5" />
              </Link>
            }
          >
            <dl className="flex flex-col font-mono text-[11px] leading-[14px]">
              {[
                ['status_code', '500'],
                ['duration_ms', '3412'],
                ['error.code', 'REPORT_BUILD_FAILED'],
              ].map(([k, v]) => (
                <div key={k} className="flex h-[22px] items-center gap-2">
                  <dt className="w-[84px] shrink-0 text-syntax-key">{k}</dt>
                  <dd className={k === 'error.code' ? 'text-level-error' : 'text-syntax-number'}>{v}</dd>
                </div>
              ))}
            </dl>
          </StepCard>
        </div>
      </div>

      <SkillCallout />

      <div className="flex flex-col gap-3">
        <Caps>Quick links</Caps>
        <div className="grid grid-cols-3 gap-3">
          <QuickLink
            icon={<BotIcon />}
            title="Set up logging"
            sub={`install the skill, run ${PHASES.length} phases`}
            to={{ to: '/guide', search: { tab: 'setup' } }}
          />
          <QuickLink
            icon={<ListIcon />}
            title="The line"
            sub="every field, level and sample_reason"
            to={{ to: '/guide', search: { tab: 'line' } }}
          />
          <QuickLink
            icon={<HashIcon />}
            title="Ids & flows"
            sub="request → job → retries, x-request-id"
            to={{ to: '/guide', search: { tab: 'ids' } }}
          />
          <QuickLink
            icon={<GaugeIcon />}
            title="Verify my logs"
            sub="script in your repo, checks in quiet"
            to={{ to: '/guide', search: { tab: 'verify' } }}
          />
          <QuickLink
            icon={<PlugIcon />}
            title="Connect a source"
            sub="Docker, Vector, Fluent Bit, OTLP, stdin"
            to={{ to: '/connect' }}
          />
          <QuickLink
            icon={<KeyboardIcon />}
            title="Keyboard shortcuts"
            sub="press ? anywhere"
            onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' }))}
          />
        </div>
      </div>
    </div>
  )
}

const BEFORE: [string, string][] = [
  ['14:07:34.101', '"start create order"'],
  ['14:07:34.118', '"user ok"'],
  ['14:07:34.160', '"charging..."'],
  ['14:07:34.231', '"done" 201'],
]

/** Set up logging with the skill (11.1): install, then before and after. */
function SkillCallout() {
  const ready = FRAMEWORKS.filter((f) => f.status === 'ready').map((f) => f.name)
  const next = FRAMEWORKS.filter((f) => f.status === 'next').map((f) => f.name)
  return (
    <section
      aria-label="Set up logging with the skill"
      className="flex flex-col gap-6 rounded-2xl bg-row-selected px-6 py-5 xl:flex-row xl:gap-8"
    >
      <div className="flex shrink-0 flex-col gap-2.5 xl:w-[470px]">
        <h2 className="flex items-center gap-2 font-semibold text-base leading-5 tracking-[-0.01em]">
          <BotIcon className="size-4 text-brand" /> Set up logging with the skill
          <Tag tone="brand">{PHASES.length} phases</Tag>
        </h2>
        <p className="text-[13px] text-muted-foreground leading-5">
          Install the quiet-logging skill, then ask your coding agent to run it. It adds the logging one reviewed phase
          at a time: request id, flows, errors, redaction, sampling, jobs and goals. It stops at every choice and lets
          you pick.
        </p>
        <Command className="self-stretch">{INSTALL_COMMAND}</Command>
        <div className="mt-1 flex gap-2">
          <CopyInstallButton />
          <Link to="/guide" search={{ tab: 'setup' }}>
            <Button type="button" variant="outline" className="h-8 text-xs">
              See the phases <ArrowRightIcon />
            </Button>
          </Link>
        </div>
        <span className="font-mono text-[11px] text-muted-foreground leading-3.5">
          {ready.join(' · ')} ready{next.length > 0 && ` · ${next.join(' · ')} next`}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 gap-5 overflow-x-auto rounded-[11px] bg-hover px-4 py-3.5 font-mono text-[11px] leading-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Caps className="font-medium">Before</Caps>
          {BEFORE.map(([t, m]) => (
            <span key={t} className="flex h-5 items-center gap-2">
              <span className="text-muted-foreground">{t}</span> {m}
            </span>
          ))}
          <span className="text-warn-ink">4 lines, no ids, no timing</span>
        </div>
        <span className="w-px shrink-0 self-stretch bg-line" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 whitespace-pre">
          <Caps className="font-medium">After</Caps>
          <span>{'{ "flow": "create_order",'}</span>
          <span>{'  "request_id": "req_8f2a8c",'}</span>
          <span className="text-warn-ink">{'  "status_code":201,"duration_ms":142,'}</span>
          <span>{'  "sample_reason": "sampled", "sample_rate": 0.1 }'}</span>
          <span className="whitespace-normal text-ok-ink">1 line per request → a flow with timing</span>
        </div>
      </div>
    </section>
  )
}

function QuickLink({
  icon,
  title,
  sub,
  to,
  onClick,
}: {
  icon: ReactNode
  title: string
  sub: string
  to?: { to: '/guide'; search: { tab: GuideTab } } | { to: '/connect' }
  onClick?: () => void
}) {
  const inner = (
    <>
      <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
        <span className="font-medium text-[13px] leading-[18px]">{title}</span>
        <span className="font-mono text-[11px] text-muted-foreground">{sub}</span>
      </span>
      <ChevronRightIcon className="size-3.5 text-muted-foreground" />
    </>
  )
  const cls = 'flex h-14 min-w-0 items-center gap-3 rounded-2xl bg-card px-3.5 hover:bg-hover'
  if (onClick)
    return (
      <button type="button" className={cls} onClick={onClick}>
        {inner}
      </button>
    )
  return (
    // biome-ignore lint/suspicious/noExplicitAny: the two link shapes are both valid routes
    <Link {...(to as any)} className={cls}>
      {inner}
    </Link>
  )
}
