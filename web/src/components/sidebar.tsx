import { Link, useRouterState } from '@tanstack/react-router'
import { KeyboardIcon, PlusIcon, SearchIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { UpdateCard } from '@/components/changelog/update-card'
import { Logo } from '@/components/logo'
import { SIDEBAR_ID, SidebarResizeHandle } from '@/components/sidebar-resize'
import { SourceGroupHeader } from '@/components/source-group-header'
import { SourceItem } from '@/components/source-item'
import { Kbd, KbdGroup } from '@/components/ui/kbd'
import { UserMenu } from '@/components/user-menu'
import { Marker, UnseenDot } from '@/components/whats-new/marker'
import { useHealth, useSources } from '@/lib/api'
import { useConnection } from '@/lib/connection'
import { useFlowSource } from '@/lib/flow-source'
import { fmtWindow } from '@/lib/format'
import { useNoSourcePasses } from '@/lib/lint-api'
import { openChangelog } from '@/lib/releases'
import { useSystem } from '@/lib/settings-api'
import { useSidebar } from '@/lib/sidebar'
import { groupSources, sidebarFlag, useCollapsedGroups } from '@/lib/source-groups'
import { useCustomGroups } from '@/lib/source-groups-api'
import { useRates } from '@/lib/use-rates'
import { cn } from '@/lib/utils'
import { type ChangeKind, RELEASE, useWhatsNew } from '@/lib/whats-new'

function NavItem({
  to,
  badge,
  dot,
  marker,
  current,
  children,
}: {
  to: '/' | '/search' | '/sources' | '/settings' | '/guide'
  badge?: string
  /** A small brand dot after the label (Guide, 11.6 A). */
  dot?: string
  /** `new` / `updated` from What's new, rolled up (00.4). */
  marker?: ChangeKind | null
  /** Where you are without being on the route itself: a flow belongs to Stream, a source page to Sources. */
  current?: boolean
  children: ReactNode
}) {
  return (
    <Link
      to={to}
      activeOptions={{ exact: to !== '/settings' && to !== '/guide', includeSearch: false }}
      // soft · sidebar: 34px items at radius 9 with no icons; the current page lifts onto white (500).
      aria-current={current ? 'page' : undefined}
      className={cn(
        'flex h-control items-center gap-2.5 rounded-md px-2.5 text-body text-ink-2 outline-none transition-colors hover:bg-sunken focus-visible:ring-2 focus-visible:ring-ring/35 data-[status=active]:bg-surface data-[status=active]:font-medium data-[status=active]:text-foreground',
        current && 'bg-surface font-medium text-foreground hover:bg-surface',
      )}
    >
      <span className="flex flex-1 items-center gap-2">
        {children}
        {dot && <span role="img" aria-label={dot} className="size-1.5 rounded-full bg-brand" />}
      </span>
      {marker && <Marker kind={marker} />}
      {badge && <span className="font-normal text-muted-foreground text-small">{badge}</span>}
    </Link>
  )
}

export function Sidebar({
  activeSource,
  onOpenPalette,
  onOpenShortcuts,
}: {
  activeSource: string | null
  onOpenPalette: () => void
  onOpenShortcuts?: () => void
}) {
  const health = useHealth().data
  // Server unreachable: rates would be stale, so they read "—" (design 08.7).
  const down = useConnection().down
  const sources = useSources().data
  const noPass = useNoSourcePasses((sources ?? []).filter((s) => !s.hidden).map((s) => s.name))
  const rates = useRates(sources)
  const system = useSystem().data
  const flagInput = {
    dockerDown: system?.docker.state === 'unavailable',
    rejected: system?.ingest.recent ?? [],
  }
  const onStream = useRouterState({ select: (s) => s.location.pathname === '/' })
  // A flow (or a line opened as one) lives under Stream, in the source it came from.
  const onFlow = useRouterState({ select: (s) => /^\/(flow|line)\//.test(s.location.pathname) })
  const flowSource = useFlowSource()
  // A source's own page (and its upgrade page) lives under Sources, on that source's row.
  const pageSource = useRouterState({
    select: (s) => {
      const m = /^\/sources\/([^/]+)/.exec(s.location.pathname)
      return m ? decodeURIComponent(m[1]) : null
    },
  })
  const here = onFlow ? flowSource : onStream ? activeSource : pageSource
  // Hidden sources stay under Sources and in search, not here (unless open now).
  const listed = sources?.filter(
    (s) => !s.hidden || s.name === activeSource || s.name === flowSource || s.name === pageSource,
  )
  // Custom groups first, in their order (06.9).
  const custom = useCustomGroups()
  const groups = groupSources(listed ?? [], listed ?? [], undefined, custom)
  // Grouping off: no headers, just the list. A single group (say, only
  // Ingest) keeps its header, like any other (06.7).
  const flat = groups.length === 0
  const { isCollapsed, toggle } = useCollapsedGroups()
  const { hidden } = useSidebar()
  const whatsNew = useWhatsNew()

  return (
    <aside
      id={SIDEBAR_ID}
      data-slot="app-sidebar"
      data-hidden={hidden ? '' : undefined}
      aria-label="Sidebar"
      // soft · sidebar: on the grey canvas, no border; the selected row is the only white.
      className="relative flex min-h-0 w-62 shrink-0 flex-col bg-sidebar text-sidebar-foreground"
    >
      <div className="flex h-14 items-center justify-between px-4">
        <Logo />
        <button
          type="button"
          onClick={() => openChangelog(RELEASE)}
          aria-label={
            whatsNew.unseen.length
              ? `v${health?.version ?? ''}, ${whatsNew.unseen.length} unseen changes · What's new`
              : `v${health?.version ?? ''} · What's new`
          }
          title="What's new"
          className="flex h-5 items-center gap-1.25 rounded-sm bg-track px-1.5 font-medium font-mono text-[11px] text-muted-foreground leading-3 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35"
        >
          v{health ? health.version : '…'}
          {whatsNew.unseen.length > 0 && <UnseenDot />}
        </button>
      </div>

      <div className="px-3">
        <button
          type="button"
          onClick={onOpenPalette}
          // soft · input · query: in the sidebar the command input sits sunken on the canvas (34, radius 9).
          className="flex h-control w-full items-center gap-2 rounded-md bg-sunken px-2.5 text-muted-foreground text-ui outline-none hover:bg-track focus-visible:ring-2 focus-visible:ring-ring/35"
        >
          <SearchIcon className="size-3.5 text-foreground" />
          <span className="flex-1 text-left">Jump to…</span>
          <KbdGroup>
            <Kbd>⌘</Kbd>
            <Kbd>K</Kbd>
          </KbdGroup>
        </button>
      </div>

      <nav className="mt-4 flex flex-col gap-0.5 px-3">
        <NavItem to="/" marker={whatsNew.marker('stream')} current={onFlow}>
          Stream
        </NavItem>
        <NavItem to="/search" badge={health ? fmtWindow(health.retention_ms) : undefined}>
          Search
        </NavItem>
        <NavItem
          to="/sources"
          marker={whatsNew.marker('sources')}
          current={pageSource !== null}
          badge={sources ? String(sources.length) : undefined}
        >
          Sources
        </NavItem>
        <NavItem to="/settings" marker={whatsNew.marker('settings')}>
          Settings
        </NavItem>
        <NavItem
          to="/guide"
          marker={whatsNew.marker('guide')}
          dot={noPass ? 'No source passes Check my logs yet' : undefined}
        >
          Guide
        </NavItem>
      </nav>

      <div className="mt-6 flex items-center justify-between px-5 pb-2 text-muted-foreground text-small">
        <span>Sources</span>
        <span className="flex items-center gap-1">{listed?.length ?? ''}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3">
        {sources?.length === 0 && (
          <div className="flex flex-col gap-1 rounded-lg bg-sunken/60 px-3 py-2.5">
            <span className="text-foreground text-ui">Nothing connected yet</span>
            <span className="text-muted-foreground text-small">Sources appear here as soon as they send a line.</span>
          </div>
        )}
        {(groups.length ? groups : [{ key: 'all', name: 'Sources', rows: listed ?? [] }]).map((g) => {
          // The open source stays visible even in a collapsed group.
          const collapsed = !flat && isCollapsed(g.key)
          const rows = collapsed ? g.rows.filter((s) => s.name === here) : g.rows
          return (
            <section key={g.key} aria-label={g.name} className="flex flex-col gap-0.5">
              {!flat && 'kind' in g && (
                <SourceGroupHeader group={g} collapsed={collapsed} onToggle={() => toggle(g.key)} compact />
              )}
              {rows.map((s) => (
                <SourceItem
                  key={s.name}
                  source={s}
                  active={s.name === here}
                  rate={down ? null : (rates[s.name] ?? null)}
                  nested={!flat}
                  group={flat ? undefined : g.name}
                  flag={sidebarFlag(s, flagInput)}
                />
              ))}
            </section>
          )
        })}
        <Link
          to="/connect"
          // soft · source list item: "Connect a source" is plain text, no dashed box.
          className="flex h-control shrink-0 items-center gap-1.5 rounded-md px-2.5 text-muted-foreground text-ui outline-none hover:bg-sunken hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35 [&_svg]:size-3.5"
        >
          <PlusIcon /> Connect a source
        </Link>
      </div>

      <UpdateCard />
      <div className="relative">
        <UserMenu />
        {onOpenShortcuts && (
          <button
            type="button"
            aria-label="Keyboard shortcuts (?)"
            title="Keyboard shortcuts (?)"
            onClick={onOpenShortcuts}
            className="absolute top-1/2 right-3 flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-foreground hover:bg-sunken [&_svg]:size-4"
          >
            <KeyboardIcon />
          </button>
        )}
      </div>
      <SidebarResizeHandle />
    </aside>
  )
}
