import { getRouteApi, Link } from '@tanstack/react-router'
import {
  ArrowRightIcon,
  BoxIcon,
  CheckIcon,
  ClockIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  GripVerticalIcon,
  KeyRoundIcon,
  RefreshCwIcon,
} from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react'
import { Skeleton } from 'skullet/react'
import { CodeBlock } from '@/components/connect/code-block'
import { KindIcon } from '@/components/connect/kind-icon'
import { Live } from '@/components/connect/live'
import { CopyButton } from '@/components/copy-button'
import { LogBackdrop } from '@/components/log-backdrop'
import { Mark } from '@/components/logo'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { Health, SourceInfo } from '@/gen'
import { useHealth, useSources } from '@/lib/api'
import { isOwner, useMe } from '@/lib/auth-api'
import {
  asksName,
  bindsSource,
  CONNECT_KINDS,
  type ConnectKind,
  docsFor,
  firstArrival,
  KIND_INFO,
  maskIn,
  maskToken,
  snippets,
} from '@/lib/connect'
import { dockerEndpoint, dockerEngine } from '@/lib/docker'
import { fmtElapsed, fmtTime, publicOrigin } from '@/lib/format'
import { toast } from '@/lib/toast'
import { useCreateToken } from '@/lib/tokens-api'
import { cn } from '@/lib/utils'

const route = getRouteApi('/connect')

const ID_ORDER = ['request_id', 'job_id', 'trace_id', 'correlation_id']

function KindOption({ kind, selected }: { kind: ConnectKind; selected: boolean }) {
  const k = KIND_INFO[kind]
  return (
    <Link
      to="/connect"
      search={{ kind }}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'flex h-15 items-center gap-3 rounded-xl bg-card pr-4 pl-3 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/35',
        selected &&
          'bg-brand-tint shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--soft-brand)_35%,transparent)] hover:bg-brand-tint',
      )}
    >
      <KindIcon kind={kind} />
      <span className="flex flex-1 flex-col gap-0.5">
        <span className="font-semibold text-[13px] leading-[18px]">{k.title}</span>
        <span className="text-muted-foreground text-xs">{k.blurb}</span>
      </span>
      <span
        aria-hidden
        className={cn(
          'flex size-3.5 items-center justify-center rounded-full',
          selected ? 'bg-brand' : 'shadow-[inset_0_0_0_1px_var(--soft-faint)]',
        )}
      >
        {selected && <span className="size-1.5 rounded-full bg-card" />}
      </span>
    </Link>
  )
}

function StepHead({ n, title, state }: { n: number; title: string; state: 'active' | 'todo' | 'done' }) {
  return (
    <div className="flex items-center gap-2.5">
      <span
        className={cn(
          'flex size-5 shrink-0 items-center justify-center rounded-full font-mono font-semibold text-[11px]',
          state === 'done' && 'bg-ok-bg text-status-ok',
          state === 'active' && 'bg-brand-tint',
          state === 'todo' && 'bg-track text-muted-foreground',
        )}
      >
        {state === 'done' ? <CheckIcon className="size-3" /> : n}
      </span>
      <h3
        className={cn(
          'font-semibold text-[13px] leading-[18px]',
          state === 'done' && 'text-status-ok',
          state === 'todo' && 'text-muted-foreground',
        )}
      >
        {title}
      </h3>
    </div>
  )
}

/** Shown on every HTTP panel: what stands between a shipper and this server. */
function Reachability({ health }: { health: Health | undefined }) {
  if (!health) return null
  return (
    <div className="flex flex-col gap-1 text-muted-foreground text-xs">
      {health.ingest.loopback && (
        <p>
          quiet listens on loopback only. Shippers on other machines need{' '}
          <code className="font-mono text-foreground">QUIET_ADDR=0.0.0.0:7070</code>; ingest stays gated by tokens and
          the UI by sign-in.
        </p>
      )}
      {health.ingest.auth === 'open' && (
        <p className="text-level-warn">
          Ingest is open (<code className="font-mono">QUIET_INGEST_AUTH=open</code>): lines without a token are accepted
          too.
        </p>
      )}
    </div>
  )
}

function DockerSocket({ health, onCheck }: { health: Health | undefined; onCheck: () => void }) {
  const d = health?.docker
  const [label, tone] =
    d?.state === 'connected'
      ? [`readable · ${d.containers} containers`, 'text-status-ok']
      : d?.state === 'unavailable'
        ? ['not mounted yet', 'text-level-warn']
        : d?.state === 'disabled'
          ? ['off (QUIET_DOCKER=off)', 'text-muted-foreground']
          : ['checking…', 'text-muted-foreground']
  return (
    <div className="flex h-10 items-center gap-2.5 rounded-lg bg-accent pr-1.5 pl-3">
      <BoxIcon className="size-3.5 text-muted-foreground" />
      <span className="text-muted-foreground text-xs">Docker socket</span>
      <span className="font-mono text-[13px]">/var/run/docker.sock · read-only</span>
      <span className="flex-1" />
      <span className={cn('font-mono text-[11px]', tone)}>{label}</span>
      <Button size="sm" variant="outline" onClick={onCheck} className="dark:bg-card">
        <RefreshCwIcon /> Check again
      </Button>
    </div>
  )
}

function TokenRow({ token, revealed, onReveal }: { token: string; revealed: boolean; onReveal: () => void }) {
  return (
    <div className="flex h-10 items-center gap-2.5 rounded-lg bg-accent pr-1.5 pl-3" data-testid="token-row">
      <KeyRoundIcon className="size-3.5 text-muted-foreground" />
      <span className="text-muted-foreground text-xs">Ingest token</span>
      <span className="truncate font-mono text-[13px]">{revealed ? token : maskToken(token)}</span>
      <span className="flex-1" />
      <span className="font-mono text-[11px] text-muted-foreground">new</span>
      <Button size="sm" variant="ghost" onClick={onReveal}>
        {revealed ? <EyeOffIcon /> : <EyeIcon />} {revealed ? 'Hide' : 'Reveal'}
      </Button>
      <CopyButton text={token} what="Token" />
    </div>
  )
}

type Waiting = { since: number; baseline: Record<string, number> }

/** A finished check in the waiting box, with when it was seen. */
function CheckRow({ at, children }: { at: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <CheckIcon className="size-3 text-status-ok" />
      <span className="flex-1">{children}</span>
      <span className="text-muted-foreground">{at}</span>
    </div>
  )
}

/** Stand-ins for the first lines while the panel waits: only their shape shows. */
const WAITING_LINES = [
  '12:00:01.204  info  GET /api/v1/items → 200 · 42ms',
  '12:00:01.391  info  create_item → 201',
  '12:00:02.017  info  POST /api/v1/sessions → 200',
]

function Wait({
  kind,
  waiting,
  health,
  name,
  token,
  origin,
}: {
  kind: ConnectKind
  waiting: Waiting
  health: Health | undefined
  name: string
  token: string | null
  origin: string
}) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const elapsed = now - waiting.since
  const seen = fmtTime(waiting.since).slice(0, 8)
  const d = health?.docker
  const hint =
    kind === 'docker'
      ? 'no lines yet · is the container writing to stdout?'
      : `no lines yet · can the shipper reach ${origin}? A 401 in its log means the token is wrong.`
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-accent p-3.5 font-mono text-xs" role="status">
      <div className="flex items-center gap-2 text-level-warn">
        <StatusDot status="warn" pulse />
        <span>{kind === 'docker' ? 'watching /var/run/docker.sock …' : 'waiting for the first line …'}</span>
        <span className="flex-1" />
        <span className="text-muted-foreground">{fmtElapsed(elapsed)}</span>
      </div>
      {/* The first lines, still to come: sample lines drawn as skeleton bars. */}
      <Skeleton loading>
        <div className="flex flex-col gap-1.5">
          {WAITING_LINES.map((l) => (
            <p key={l} className="truncate">
              {l}
            </p>
          ))}
        </div>
      </Skeleton>
      {kind === 'docker' && d?.state === 'connected' && (
        <>
          <CheckRow at={seen}>
            {/* 02.3: "/var/run/docker.sock readable · engine 27.3" */}
            {dockerEndpoint(d)} readable{dockerEngine(d) && ` · ${dockerEngine(d)}`}
          </CheckRow>
          <CheckRow at={seen}>
            {d.containers} {d.containers === 1 ? 'container' : 'containers'} found on this host
          </CheckRow>
        </>
      )}
      {token && (
        <CheckRow at={seen}>
          token {maskToken(token)} ready
          {bindsSource(kind) && ` · sends to ${name}`}
        </CheckRow>
      )}
      {elapsed > 20_000 && (
        <div className="flex items-center gap-2 text-level-warn">
          <ClockIcon className="size-3" />
          <span className="flex-1">{hint}</span>
          <span>{fmtElapsed(elapsed)}</span>
        </div>
      )}
      <p className="font-sans text-muted-foreground">
        Tip: health checks usually arrive first. You can mute noisy paths like /api/v1/health with one click once lines
        arrive.
      </p>
    </div>
  )
}

type Arrival = { source: SourceInfo; at: number; baseline: number }

/** A finished step folded to one line; click to open it again (02.3). */
function Summary({ children, onOpen }: { children: ReactNode; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="pl-7.5 text-left font-mono text-muted-foreground text-xs hover:text-foreground"
      aria-label="Show this step"
    >
      {children}
    </button>
  )
}

function Panel({ kind, onArrived }: { kind: ConnectKind; onArrived: (a: Arrival) => void }) {
  const healthQ = useHealth()
  const health = healthQ.data
  const sources = useSources().data
  const create = useCreateToken()
  const owner = isOwner(useMe())
  const info = KIND_INFO[kind]
  const origin = publicOrigin()
  const [name, setName] = useState(kind === 'otlp' ? 'my-service' : 'my-app')
  const [token, setToken] = useState<string | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [tab, setTab] = useState(0)
  const [waiting, setWaiting] = useState<Waiting | null>(null)
  const [arrived, setArrived] = useState<Arrival | null>(null)
  const [open1, setOpen1] = useState(false)
  const [open2, setOpen2] = useState(false)

  const startWaiting = () =>
    setWaiting({ since: Date.now(), baseline: Object.fromEntries((sources ?? []).map((s) => [s.name, s.lines])) })

  // Docker needs no token: wait as soon as the panel opens.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when sources first load
  useEffect(() => {
    if (kind === 'docker' && !waiting && sources) startWaiting()
  }, [kind, sources == null])

  useEffect(() => {
    if (!waiting || arrived || !sources) return
    const s = firstArrival(kind, sources, waiting.baseline, asksName(kind) ? name : undefined)
    if (s) {
      const a = { source: s, at: Date.now(), baseline: waiting.baseline[s.name] ?? 0 }
      setArrived(a)
      onArrived(a)
      toast.success(`${s.name} is connected`, { description: 'Lines are flowing.' })
    }
  }, [sources, waiting, arrived, kind, name, onArrived])

  const generate = async () => {
    const source = name.trim()
    if (asksName(kind) && !source) return
    try {
      const r = await create.mutateAsync({
        name: asksName(kind) ? `${info.title.toLowerCase()} · ${source}` : info.title.toLowerCase(),
        source: bindsSource(kind) ? source : undefined,
      })
      setToken(r.secret)
      startWaiting()
    } catch (e) {
      toast.error('Could not create a token', { description: (e as Error).message })
    }
  }

  const snips = useMemo(
    () =>
      snippets(kind, {
        origin,
        token: token ?? 'qi_…',
        source: name.trim() || 'my-app',
        version: health?.version ?? '0.1.0',
      }),
    [kind, origin, token, name, health?.version],
  )
  const snip = snips[Math.min(tab, snips.length - 1)]
  // Docker is "shipped" once the socket is readable; the rest once there is a token.
  const dockerOk = health?.docker.state === 'connected'
  const shipped = kind === 'docker' ? dockerOk : token != null
  // Docker needs nothing more from step 1 or 2 once the socket reads: fold them (02.3).
  const fold1 = kind === 'docker' && dockerOk && !open1
  const fold2 = kind === 'docker' && dockerOk && !open2

  return (
    <section
      aria-label={`Connect ${info.title}`}
      className="flex min-w-0 flex-1 flex-col gap-5 rounded-xl bg-card p-6 xl:max-w-[724px]"
    >
      <div className="flex items-center justify-between">
        <h2 className="font-semibold text-xl tracking-tight">{info.title}</h2>
        <span className="flex items-center gap-4">
          <span className="font-mono text-[11px] text-muted-foreground">about 2 min</span>
          <a
            href={docsFor(kind)}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 font-medium text-[13px] hover:underline"
          >
            Docs <ExternalLinkIcon className="size-3.5" />
          </a>
        </span>
      </div>

      <div className="flex flex-col gap-2.5">
        <StepHead
          n={1}
          title={kind === 'docker' ? 'Give quiet read access to Docker' : 'Ship lines to quiet'}
          state={arrived || (kind === 'docker' && dockerOk) ? 'done' : 'active'}
        />
        {fold1 ? (
          <Summary onOpen={() => setOpen1(true)}>compose.yaml · /var/run/docker.sock:ro</Summary>
        ) : (
          <>
            {asksName(kind) && !token && (
              <div className="flex flex-col gap-1.5 text-xs">
                <label htmlFor="connect-name" className="text-muted-foreground">
                  {kind === 'otlp' ? 'Service name (becomes the source)' : 'Source name'}
                </label>
                <Input
                  id="connect-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="max-w-80 font-mono"
                  aria-label={kind === 'otlp' ? 'Service name' : 'Source name'}
                />
              </div>
            )}
            {kind !== 'docker' && !token ? (
              <div className="flex flex-col gap-2">
                <p className="text-muted-foreground text-xs">
                  {owner
                    ? 'quiet makes a send-only ingest token for this shipper and fills it into the config below.'
                    : 'Shippers need an ingest token, and only an owner can create one. Ask an owner to connect this source, or to create a token in Settings → Ingest tokens.'}
                </p>
                {owner && (
                  <div>
                    <Button onClick={generate} disabled={create.isPending || (asksName(kind) && !name.trim())}>
                      <KeyRoundIcon /> {create.isPending ? 'Creating…' : 'Generate token'}
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <>
                {snips.length > 1 && (
                  <div className="flex gap-1" role="tablist">
                    {snips.map((s, i) => (
                      <Button
                        key={s.file}
                        role="tab"
                        aria-selected={i === tab}
                        size="xs"
                        variant={i === tab ? 'secondary' : 'ghost'}
                        onClick={() => setTab(i)}
                      >
                        {s.file}
                      </Button>
                    ))}
                  </div>
                )}
                <CodeBlock
                  file={snip.file}
                  shown={revealed || !token ? snip.code : maskIn(snip.code, token)}
                  copy={snip.code}
                />
                <p className="text-muted-foreground text-xs">
                  {/* Notes mark field names with backticks; show them in mono as on 02.11. */}
                  {snip.note.split('`').map((part, i) =>
                    i % 2 ? (
                      // biome-ignore lint/suspicious/noArrayIndexKey: fixed split of one string
                      <code key={i} className="font-mono text-foreground">
                        {part}
                      </code>
                    ) : (
                      part
                    ),
                  )}
                </p>
                {kind === 'docker' ? (
                  <DockerSocket health={health} onCheck={() => healthQ.refetch()} />
                ) : (
                  token && <TokenRow token={token} revealed={revealed} onReveal={() => setRevealed((r) => !r)} />
                )}
                {kind !== 'docker' && <Reachability health={health} />}
              </>
            )}
          </>
        )}
      </div>

      <hr />
      <div className="flex flex-col gap-2.5">
        <StepHead n={2} title="Pick what counts as one flow" state={kind === 'docker' && dockerOk ? 'done' : 'todo'} />
        {fold2 ? (
          <Summary onOpen={() => setOpen2(true)}>{ID_ORDER.join(' → ')}</Summary>
        ) : (
          <>
            <p className="text-muted-foreground text-xs">
              quiet stitches lines that share an id, checked in this order. You can change it per source later.
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              {ID_ORDER.map((id, i) => (
                <span key={id} className="flex items-center gap-1">
                  <span className="font-mono text-[11px] text-muted-foreground">{i + 1}</span>
                  <span className="flex h-5 items-center rounded-sm bg-brand-tint px-1.5 font-mono text-[11px] text-brand">
                    {id}
                  </span>
                </span>
              ))}
              <Link
                to="/settings/flow-id-order"
                className="flex items-center gap-1 text-[13px] hover:underline [&_svg]:size-3.5"
              >
                <GripVerticalIcon className="text-muted-foreground" /> Reorder
              </Link>
            </div>
          </>
        )}
      </div>

      <hr />
      <div className="flex flex-col gap-2.5">
        <StepHead n={3} title="Wait for the first line" state={arrived ? 'done' : shipped ? 'active' : 'todo'} />
        {waiting && shipped && !arrived && (
          <Wait kind={kind} waiting={waiting} health={health} name={name.trim()} token={token} origin={origin} />
        )}
      </div>
    </section>
  )
}

/** `/connect?kind=` — pick a source kind, get a token and a config, watch for the first line. */
export function ConnectPage() {
  const { kind } = route.useSearch()
  const selected = kind ?? 'docker'
  const [live, setLive] = useState<(Arrival & { kind: ConnectKind }) | null>(null)
  const [round, setRound] = useState(0)
  const onArrived = useCallback((a: Arrival) => setLive({ ...a, kind: selected }), [selected])
  if (live) {
    return (
      <Live
        kind={live.kind}
        source={live.source}
        since={live.at}
        baseline={live.baseline}
        onAnother={() => {
          setLive(null)
          setRound((n) => n + 1)
        }}
      />
    )
  }
  return (
    <div className="relative isolate flex flex-1 flex-col gap-6 overflow-y-auto px-8 pt-7 pb-8">
      {/* 02.3, 02.11–02.14: faded log lines fill the space under the source list. */}
      <LogBackdrop fade="top" className="-z-10" />
      <header className="flex flex-col gap-1">
        <h1 className="font-semibold text-[28px] leading-[34px] tracking-tight">Connect a source</h1>
        <p className="text-muted-foreground text-sm">
          Anything that already ships logs. Lines show up here in about a second.
        </p>
      </header>
      <div className="flex items-start gap-6">
        <div className="flex w-95 shrink-0 flex-col gap-2">
          {CONNECT_KINDS.map((k) => (
            <KindOption key={k} kind={k} selected={k === selected} />
          ))}
          <div className="flex flex-col gap-1.5 px-1 pt-3.5">
            <span className="font-mono text-[11px] text-muted-foreground">Not sure?</span>
            <p className="text-muted-foreground text-xs">
              Running on Dokploy, Coolify or plain compose? Pick Docker. Already have a log pipeline? Point Vector or
              Fluent Bit at quiet.
            </p>
          </div>
        </div>
        {/* A new kind starts a fresh panel (its own token, its own wait). */}
        <Panel key={`${selected}-${round}`} kind={selected} onArrived={onArrived} />
      </div>
    </div>
  )
}

/** First run, nothing sending yet: what quiet reads and where to start. */
export function Welcome() {
  const health = useHealth().data
  const pipe = 'bun run start | quiet pipe --name my-app'
  return (
    <div className="relative isolate flex flex-1 flex-col overflow-y-auto px-18">
      {/* 02.1: faded log lines fill the empty right side. */}
      <LogBackdrop fade="left" className="-z-10" />
      <div className="flex flex-1 flex-col justify-center gap-10 py-10">
        <div className="flex flex-col gap-5">
          <Mark size={44} />
          <h1 className="font-semibold text-[40px] leading-11 tracking-tight">Nothing is sending lines yet.</h1>
          <p className="max-w-155 text-base text-muted-foreground">
            quiet reads anything that already ships logs. Pick how yours leave the box, choose one source, and watch it
            stream. Open any line to see its whole flow.
          </p>
        </div>
        <div className="flex flex-col gap-3">
          <span className="font-mono text-[11px] text-muted-foreground">Connect your first source</span>
          <div className="flex flex-wrap gap-3">
            {CONNECT_KINDS.map((k) => (
              <Link
                key={k}
                to="/connect"
                search={{ kind: k }}
                className="flex w-49 flex-col gap-3.5 rounded-xl bg-card p-4 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/35"
              >
                <span className="flex items-start justify-between">
                  <KindIcon kind={k} size="lg" />
                  <ArrowRightIcon className="size-3.5 text-muted-foreground" />
                </span>
                <span className="flex flex-col gap-1">
                  <span className="font-semibold text-sm">{KIND_INFO[k].title}</span>
                  <span className="text-muted-foreground text-xs">{KIND_INFO[k].blurb}</span>
                </span>
              </Link>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-2.5">
          <span className="font-mono text-[11px] text-muted-foreground">Or just pipe it</span>
          <div className="flex h-11 w-155 max-w-full items-center gap-3 rounded-lg bg-card pr-1.5 pl-3.5 font-mono text-[13px]">
            <span className="text-muted-foreground">$</span>
            <span className="flex-1 truncate">{pipe}</span>
            <CopyButton text={pipe} variant="ghost" what="Command" />
          </div>
        </div>
        <p className="text-muted-foreground text-xs">
          Logs are plain text or have no ids?{' '}
          <Link to="/guide" search={{ tab: 'setup' }} className="text-brand hover:underline">
            Set up logging →
          </Link>
        </p>
      </div>
      <p className="h-12 shrink-0 font-mono text-[11px] text-muted-foreground">
        self-hosted · {window.location.host} · {health ? `${Math.round(health.retention_ms / 3_600_000)}h` : '24h'}{' '}
        searchable window · no query language, promise
      </p>
    </div>
  )
}
