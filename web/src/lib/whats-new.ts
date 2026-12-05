import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { z } from 'zod'
import type { WhatsNew, WhatsNewUpdate } from '@/gen'
import { fetchJson } from '@/lib/api'
import type { GuideTab } from '@/lib/search-params'

/**
 * What's new (v0.1.1-00.1 … 00.4): one list of changes per release feeds the
 * sheet, the version-chip dot, every `new` / `updated` marker and the
 * one-time banner. The server keeps what each account has seen.
 */
export type ChangeKind = 'new' | 'updated'
/**
 * Where a change shows: a screen, or a part of one (`guide.setup`). Parents
 * roll up as `updated`; visiting a screen clears the changes under it.
 */
export type Target =
  | 'stream'
  | 'flow'
  | 'flow.fieldcard'
  | 'search'
  | 'sources'
  | 'settings'
  | 'settings.appearance'
  | 'guide'
  | 'guide.setup'
  | 'guide.line'
  | 'guide.ids'
  | 'guide.verify'

export interface Change {
  id: string
  kind: ChangeKind
  target: Target
  /** "Changes to your logs" (what your code writes) or "Changes to quiet". */
  area: 'logs' | 'app'
  title: string
  /** Mono line: the fields that changed (logs only). */
  fields?: string
  /** One plain sentence under the title (logs only). */
  summary?: string
  /** Where the row opens (quiet changes): label and path. */
  open?: { label: string; to: '/' | '/guide' | '/search' | '/sources' | 'changelog'; tab?: GuideTab }
}

export const RELEASE = '0.1.6'
export const PREVIOUS = '0.1.5'
/** Release date, shown in the sheet header. */
export const RELEASED = '5 Dec 2026'
export const CHANGELOG_URL = 'https://github.com/qwamicodes/quiet-telemetry/blob/main/CHANGELOG.md'
/** The log format the upgrade screen (`/sources/$name/upgrade`) moves sources off. */
export const OLD_FORMAT = 'v0.1.0'

export const CHANGES: Change[] = [
  {
    id: 'column-resize',
    kind: 'new',
    target: 'stream',
    area: 'app',
    title: 'Drag the edge of any stream column to resize it',
    open: { label: 'Stream', to: '/' },
  },
  {
    id: 'password-checklist',
    kind: 'new',
    target: 'settings',
    area: 'app',
    title: 'Changing your password ticks each rule as you type',
  },
  {
    id: 'soft-settings',
    kind: 'updated',
    target: 'settings',
    area: 'app',
    title: 'Settings and muted lines in the soft look; include muted lines moved to Muted lines',
  },
  {
    id: 'soft-storage',
    kind: 'updated',
    target: 'settings',
    area: 'app',
    title: 'Storage, connectors and history search in the soft look',
    open: { label: 'Search', to: '/search' },
  },
  {
    id: 'soft-guide',
    kind: 'updated',
    target: 'guide',
    area: 'app',
    title: 'The guide in the soft look, with Copy on commands and snippets',
    open: { label: 'Guide', to: '/guide' },
  },
  {
    id: 'whats-new-changelog',
    kind: 'updated',
    target: 'stream',
    area: 'app',
    title: 'What’s new opens the changelog on your release',
    open: { label: 'Changelog', to: 'changelog' },
  },
]

// ---- server state --------------------------------------------------------------------

export const whatsNew = z.object({
  release: z.string(),
  eligible: z.boolean(),
  since: z.number(),
  seen: z.array(z.string()),
  banner_dismissed: z.boolean(),
}) satisfies z.ZodType<WhatsNew>

export const whatsNewQuery = queryOptions({
  queryKey: ['whats-new'],
  queryFn: ({ signal }) => fetchJson('/api/whats-new', whatsNew, { signal }),
  staleTime: 60_000,
})

const put = (body: WhatsNewUpdate) =>
  fetchJson('/api/whats-new', whatsNew, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

// ---- markers ---------------------------------------------------------------------------

const under = (target: string, parent: string) => target === parent || target.startsWith(`${parent}.`)

/**
 * The marker for a screen or part of one: its own unseen change's kind, else
 * `updated` when something under it is unseen (roll-up), else none. One
 * marker per item.
 */
export function markerFor(target: Target, unseen: Change[]): ChangeKind | null {
  const own = unseen.find((c) => c.target === target)
  if (own) return own.kind
  return unseen.some((c) => under(c.target, target)) ? 'updated' : null
}

export function useWhatsNew() {
  const qc = useQueryClient()
  const q = useQuery(whatsNewQuery)
  const m = useMutation({
    mutationFn: put,
    onSuccess: (d) => qc.setQueryData(whatsNewQuery.queryKey, d),
  })
  const state = q.data
  // Only accounts from before the upgrade see markers, and only for this list.
  const active = !!state && state.eligible && state.release === RELEASE
  const unseen = active ? CHANGES.filter((c) => !state.seen.includes(c.id)) : []
  const { mutate } = m
  const markSeen = useCallback(
    (ids: string[]) => {
      if (!active || !state) return
      const fresh = ids.filter((id) => !state.seen.includes(id))
      if (fresh.length) mutate({ seen: fresh })
    },
    [active, state, mutate],
  )
  return {
    active,
    unseen,
    showBanner: active && !state.banner_dismissed,
    marker: (target: Target) => markerFor(target, unseen),
    markSeen,
    markAllSeen: () => markSeen(CHANGES.map((c) => c.id)),
    dismissBanner: () => {
      if (active) mutate({ banner_dismissed: true })
    },
  }
}

/** Visiting a screen (or tab) marks the changes on it, and on its parts, as seen. */
export function useSeenOnVisit(target: Target | null) {
  const { unseen, markSeen } = useWhatsNew()
  const ids = target ? unseen.filter((c) => under(c.target, target)).map((c) => c.id) : []
  const key = ids.join(',')
  useEffect(() => {
    if (key) markSeen(key.split(','))
  }, [key, markSeen])
}

// ---- the sheet's open state (sidebar chip, banner, ⌘K) ------------------------------------

let sheetOpen = false
const listeners = new Set<() => void>()
const emit = () => {
  for (const l of listeners) l()
}
export function setWhatsNewOpen(open: boolean) {
  sheetOpen = open
  emit()
}
export function useWhatsNewOpen(): [boolean, (open: boolean) => void] {
  const open = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => sheetOpen,
    () => false,
  )
  return [open, setWhatsNewOpen]
}
