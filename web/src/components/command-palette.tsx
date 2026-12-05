import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  ArrowRightIcon,
  BotIcon,
  CopyIcon,
  CornerDownLeftIcon,
  EllipsisIcon,
  GaugeIcon,
  GitForkIcon,
  KeyboardIcon,
  ListIcon,
  MoonIcon,
  PauseIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
} from 'lucide-react'
import { useState } from 'react'
import { GroupIcon } from '@/components/source-group-header'
import { StatusDot } from '@/components/status-dot'
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command'
import { Kbd } from '@/components/ui/kbd'
import type { CorrId, SourceInfo } from '@/gen'
import { fetchJson, useSources } from '@/lib/api'
import { kindLabel } from '@/lib/connect'
import { useFlowSummaries } from '@/lib/flow-api'
import { fmtClock, isRecent } from '@/lib/format'
import { searchResponse } from '@/lib/schemas'
import { copyInstallCommand } from '@/lib/skill'
import { groupSources, KIND_TAG } from '@/lib/source-groups'
import { useCustomGroups } from '@/lib/source-groups-api'
import { useTheme } from '@/lib/theme'
import { useDebounced } from '@/lib/use-debounced'
import { useRates } from '@/lib/use-rates'

/** Shortcut keys as keycaps ("⌘ ⇧ C" → three boxes). */
function Keys({ k }: { k: string }) {
  return (
    <CommandShortcut className="tracking-normal">
      {k.split(' ').map((x) => (
        <Kbd key={x} className="h-[18px] min-w-[18px] font-mono text-[10px]">
          {x}
        </Kbd>
      ))}
    </CommandShortcut>
  )
}

/** ↵ on the highlighted row (03.9). */
function Enter() {
  return (
    <Kbd
      data-slot="command-shortcut"
      className="ml-auto hidden h-[18px] min-w-[18px] group-data-selected/command-item:inline-flex"
    >
      <CornerDownLeftIcon />
    </Kbd>
  )
}

/** The stream listens for this to pause/resume from the palette. */
export const TOGGLE_PAUSE = 'quiet:toggle-pause'

/** Ids seen in recent lines that start with (or contain) what was typed. */
function useIdMatches(q: string) {
  return useQuery({
    queryKey: ['palette-ids', q],
    enabled: q.length >= 3,
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      const r = await fetchJson(`/api/search?q=${encodeURIComponent(q)}&limit=200`, searchResponse, { signal })
      const seen = new Map<string, { id: CorrId; ts: number }>()
      for (const l of r.lines)
        for (const id of l.ids)
          if (id.value.toLowerCase().includes(q.toLowerCase()) && !seen.has(id.value))
            seen.set(id.value, { id, ts: l.ts })
      return [...seen.values()].slice(0, 5)
    },
  })
}

/** ⌘K: jump to a source, open a flow by id, or run an action (design 08.1). */
export function CommandPalette({
  open,
  onOpenChange,
  onOpenShortcuts,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onOpenShortcuts?: () => void
}) {
  const sources = useSources().data ?? []
  const rates = useRates(sources)
  const navigate = useNavigate()
  const { theme, toggle } = useTheme()
  const [query, setQuery] = useState('')
  /** Groups whose "N more" row was opened. */
  const [moreOpen, setMoreOpen] = useState<Record<string, boolean>>({})
  const id = query.trim()
  const settled = useDebounced(id, 200)
  const matches = useIdMatches(open ? settled : '').data ?? []
  const summaries = useFlowSummaries(matches.map((m) => m.id.value))
  const onStream = typeof window !== 'undefined' && window.location.pathname === '/'
  const currentSource = onStream ? new URLSearchParams(window.location.search).get('source') : null

  // Sources under their group (board v0.1-03.9); a group opens Sources filtered, it never streams.
  const custom = useCustomGroups()
  const grouped = groupSources(sources, sources, undefined, custom)
  // 03.9 counts: how many sources the query matches, overall and per group.
  const q = query.trim().toLowerCase()
  const hits = (names: { name: string }[]) => names.filter((s) => !q || s.name.toLowerCase().includes(q)).length
  const matchCount = hits(sources)
  const groupsHit = grouped.filter((g) => hits(g.rows) > 0).length
  const sourceItem = (s: SourceInfo) => {
    const rate = rates[s.name]
    const live = isRecent(s.last_ts)
    return (
      <CommandItem
        key={s.name}
        value={`source ${s.name} ${s.display_name ?? ''} ${s.kind} ${s.group ?? ''}`}
        onSelect={() => run(() => navigate({ to: '/', search: { source: s.name } }))}
      >
        <StatusDot status={s.paused ? 'warn' : live ? 'ok' : 'idle'} />
        <span className="font-medium font-sans">{s.display_name ?? s.name}</span>
        <span className="font-mono text-muted-foreground text-xs">
          {kindLabel(s.kind).toLowerCase()} ·{' '}
          {s.paused ? 'paused' : live && rate ? `${rate < 10 ? Number(rate.toFixed(1)) : Math.round(rate)}/s` : 'idle'}
          {s.id_key && ` · ${s.id_key}`}
        </span>
        <Enter />
      </CommandItem>
    )
  }

  const run = (fn: () => void) => {
    onOpenChange(false)
    setQuery('')
    fn()
  }
  const searchAll = () => run(() => navigate({ to: '/search', search: { q: id || undefined, range: '24h' } }))

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Jump to"
      description="Sources, flow ids and actions"
      className="top-[120px] translate-y-0 sm:max-w-[640px]"
    >
      <Command data-slot="palette">
        <div className="relative">
          <CommandInput
            placeholder="Jump to a source, paste an id…"
            value={query}
            onValueChange={setQuery}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault()
                searchAll()
              }
            }}
          />
          <span className="pointer-events-none absolute top-1/2 right-3.5 flex -translate-y-1/2 items-center gap-2.5 font-sans text-muted-foreground text-xs">
            sources, groups, flow ids, actions <Kbd className="font-mono">esc</Kbd>
          </span>
        </div>
        <CommandList className="max-h-[28rem]">
          <CommandEmpty>Nothing matches.</CommandEmpty>
          {grouped.length === 0 && sources.length > 0 && (
            <CommandGroup heading="Sources">{sources.map(sourceItem)}</CommandGroup>
          )}
          {grouped.map((g, i) => (
            <CommandGroup
              key={g.key}
              heading={
                <span className="flex w-full flex-col gap-1.5">
                  {/* 03.9: "Sources" with the match count, then each group with how many of its sources match. */}
                  {i === 0 && (
                    <span className="flex w-full items-center justify-between">
                      <span>Sources</span>
                      <span className="font-mono text-[11px]">
                        {matchCount} {matchCount === 1 ? 'match' : 'matches'} · {groupsHit}{' '}
                        {groupsHit === 1 ? 'group' : 'groups'}
                      </span>
                    </span>
                  )}
                  <span className="flex w-full items-center gap-1.5">
                    <GroupIcon kind={g.kind} className="size-3" />
                    <span className="font-mono normal-case tracking-normal">{g.name}</span>
                    <span className="ml-auto font-mono text-[11px]">
                      {hits(g.rows)} of {g.total}
                    </span>
                  </span>
                </span>
              }
            >
              {(() => {
                // 03.9: four per group, then one "N more" row that opens the rest.
                const rows = g.rows.filter((r) => !q || r.name.toLowerCase().includes(q))
                const extra = rows.slice(4)
                if (moreOpen[g.key] || extra.length === 0) return rows.map(sourceItem)
                return (
                  <>
                    {rows.slice(0, 4).map(sourceItem)}
                    <CommandItem
                      value={`more ${g.name} ${extra.map((r) => r.name).join(' ')}`}
                      onSelect={() => setMoreOpen((o) => ({ ...o, [g.key]: true }))}
                    >
                      <EllipsisIcon />
                      <span className="truncate text-muted-foreground">
                        {extra.length} more: {extra.map((r) => r.name).join(', ')}
                      </span>
                      <CommandShortcut className="tracking-normal">
                        <ArrowRightIcon />
                      </CommandShortcut>
                    </CommandItem>
                  </>
                )
              })()}
            </CommandGroup>
          ))}
          {grouped.length > 0 && (
            <CommandGroup heading="Groups">
              {grouped.map((g) => (
                <CommandItem
                  key={g.key}
                  value={`group ${g.name} ${g.rows.map((s) => s.name).join(' ')}`}
                  onSelect={() => run(() => navigate({ to: '/sources', search: { group: g.key } }))}
                >
                  <GroupIcon kind={g.kind} />
                  <span className="font-medium font-sans">{g.name}</span>
                  <span className="font-mono text-muted-foreground text-xs">
                    {KIND_TAG[g.kind]} · {g.sending}/{g.total} sending
                  </span>
                  <CommandShortcut className="tracking-normal">show on Sources</CommandShortcut>
                  <Enter />
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {id.length >= 3 && (
            <CommandGroup heading="Flows by id" forceMount>
              {matches
                .filter((m) => m.id.value !== id)
                .map((m) => {
                  const f = summaries.get(m.id.value)
                  return (
                    <CommandItem
                      key={m.id.value}
                      value={`flow ${m.id.value} ${id}`}
                      forceMount
                      onSelect={() => run(() => navigate({ to: '/flow/$id', params: { id: m.id.value } }))}
                    >
                      <GitForkIcon />
                      <span className="font-mono">{m.id.value}</span>
                      <span className="truncate text-muted-foreground text-xs">
                        {f ? `${f.title} · ${f.status === 'error' ? 'failed' : f.status} · ` : ''}
                        {fmtClock(m.ts)}
                      </span>
                      <CommandShortcut className="rounded-xs bg-canvas px-1 font-mono text-[10px] tracking-normal dark:bg-sunken">
                        {m.id.key}
                      </CommandShortcut>
                    </CommandItem>
                  )
                })}
              <CommandItem
                value={`flow ${id}`}
                forceMount
                onSelect={() => run(() => navigate({ to: '/flow/$id', params: { id } }))}
              >
                <GitForkIcon />
                <span className="font-mono">{id}</span>
                <CommandShortcut>open flow</CommandShortcut>
              </CommandItem>
            </CommandGroup>
          )}
          <CommandGroup heading="Actions">
            <CommandItem value={`search last 24h ${id}`} forceMount={id.length > 0} onSelect={searchAll}>
              <SearchIcon />
              {id ? <>Search last 24h for “{id}”</> : 'Search last 24h'}
              <Keys k="⌘ ↵" />
            </CommandItem>
            {id.length > 0 &&
              grouped
                .filter((g) => g.kind !== 'ingest' && g.kind !== 'standalone')
                .map((g) => (
                  <CommandItem
                    key={`search-${g.key}`}
                    value={`search group ${g.name} ${g.rows.map((s) => s.name).join(' ')}`}
                    onSelect={() =>
                      run(() =>
                        navigate({
                          to: '/search',
                          search: { source: g.rows.map((s) => s.name).join(','), range: '24h' },
                        }),
                      )
                    }
                  >
                    <SearchIcon />
                    Search {g.name} · 24h
                    <span className="font-mono text-muted-foreground text-xs">
                      {g.total} {g.total === 1 ? 'source' : 'sources'}
                    </span>
                  </CommandItem>
                ))}
            {onStream && (
              <CommandItem
                value="pause stream resume"
                onSelect={() => run(() => window.dispatchEvent(new Event(TOGGLE_PAUSE)))}
              >
                <PauseIcon />
                Pause stream
                <Keys k="space" />
              </CommandItem>
            )}
            <CommandItem value="connect a source" onSelect={() => run(() => navigate({ to: '/connect' }))}>
              <PlusIcon />
              Connect a source
              <Enter />
            </CommandItem>
            <CommandItem value="switch theme light dark" onSelect={() => run(toggle)}>
              {theme === 'dark' ? <SunIcon /> : <MoonIcon />}
              Switch to {theme === 'dark' ? 'light' : 'dark'} theme
              <Keys k="T" />
            </CommandItem>
            {onOpenShortcuts && (
              <CommandItem value="keyboard shortcuts help" onSelect={() => run(onOpenShortcuts)}>
                <KeyboardIcon />
                Keyboard shortcuts
                <Keys k="?" />
              </CommandItem>
            )}
            <CommandItem value="settings" onSelect={() => run(() => navigate({ to: '/settings' }))}>
              <SettingsIcon />
              Settings
              <Enter />
            </CommandItem>
          </CommandGroup>
          {/* Guide entry points (11.6 B). */}
          <CommandGroup heading="Guide">
            <CommandItem
              value="copy install command quiet-logging skill agent logging instrument"
              onSelect={() => run(() => void copyInstallCommand())}
            >
              <CopyIcon />
              Copy install command
              <span className="font-mono text-muted-foreground text-xs">quiet-logging skill</span>
              <Keys k="⌘ ⇧ C" />
            </CommandItem>
            <CommandItem
              value="open guide set up logging skill phases instrument agent"
              onSelect={() => run(() => navigate({ to: '/guide', search: { tab: 'setup' } }))}
            >
              <BotIcon />
              Open guide · Set up logging
              <Enter />
            </CommandItem>
            <CommandItem
              value="verify my logs check lint scorecard guide"
              onSelect={() =>
                run(() => navigate({ to: '/guide', search: { tab: 'verify', source: currentSource ?? undefined } }))
              }
            >
              <GaugeIcon />
              Verify my logs
              {currentSource && <span className="font-mono text-muted-foreground text-xs">{currentSource}</span>}
              <Keys k="G L" />
            </CommandItem>
            <CommandItem
              value="open guide the line canonical fields how to use quiet help docs"
              onSelect={() => run(() => navigate({ to: '/guide', search: { tab: 'line' } }))}
            >
              <ListIcon />
              Open guide · The line
              <Keys k="G H" />
            </CommandItem>
          </CommandGroup>
        </CommandList>
        <div className="flex h-9 items-center justify-between border-t px-3.5 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> move{' '}
            <Kbd className="ml-2">
              <CornerDownLeftIcon />
            </Kbd>{' '}
            stream source
          </span>
          <span className="font-mono">sources stream one at a time</span>
        </div>
      </Command>
    </CommandDialog>
  )
}
