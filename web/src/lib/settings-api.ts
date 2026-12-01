import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { z } from 'zod'
import type {
  BuiltinIdKey,
  DiskStatus,
  FlowIdSettings,
  GeneralSettings,
  GlobalOff,
  GroupingPreview,
  GroupingSettings,
  HourUsage,
  IdCoverageReport,
  IngestHealth,
  Issue,
  KeyCoverage,
  MutedSearch,
  MuteRule,
  MuteShape,
  PausedSource,
  PiiKind,
  Purged,
  PurgeRequest,
  Rejection,
  RemovedSource,
  RemoveSource,
  SettingsResponse,
  SourceActivity,
  SourceSettings,
  SourceVolume,
  StorageReport,
  StorageSettings,
  StoreStatus,
  SystemStatus,
  UpdateGrouping,
  UpdateStorage,
} from '@/gen'
import { fetchJson, sendJson } from '@/lib/api'
import { AUTH_KEY } from '@/lib/auth-api'
import { BUILTIN_ID_KEYS, dockerStatus, idKey, ingestToken, level, groupKind as sharedGroupKind } from '@/lib/schemas'

// ---- schemas (each satisfies its generated type) ----------------------------

export { idKey }
export const ID_KEYS: BuiltinIdKey[] = [...BUILTIN_ID_KEYS]
/** At most this many custom id fields per order (the server checks too). */
export const MAX_CUSTOM_ID_KEYS = 8
export const isBuiltinIdKey = (k: string): k is BuiltinIdKey => (BUILTIN_ID_KEYS as readonly string[]).includes(k)
/** Same rule as the server: letters, digits and . _ - : @, no empty path segment, ≤ 64. */
export const validCustomIdKey = (k: string) =>
  k.length > 0 && k.length <= 64 && /^[A-Za-z0-9._\-:@]+$/.test(k) && k.split('.').every((seg) => seg.length > 0)

export const keyCoverage = z.object({
  key: idKey,
  coverage: z.number(),
  sources: z.array(z.string()),
}) satisfies z.ZodType<KeyCoverage>
export const idCoverageReport = z.object({
  sampled: z.number(),
  keys: z.array(keyCoverage),
}) satisfies z.ZodType<IdCoverageReport>
export const piiKind = z.enum(['email', 'phone', 'name', 'ip', 'user_agent']) satisfies z.ZodType<PiiKind>
export const PII_KINDS = piiKind.options

const origin = z.enum(['setting', 'flag', 'default'])

export const generalSettings = z.object({
  instance_name: z.string(),
  stream_direction: z.enum(['bottom', 'top']),
  timezone: z.string(),
  public_url: z.string().nullable().catch(null),
  timestamps: z.enum(['seconds', 'millis', 'relative']).catch('millis'),
  max_line_bytes: z.number().catch(65_536),
  keep_non_json: z.boolean().catch(true),
  check_updates: z.boolean().catch(false),
  search_include_muted: z.boolean().nullable().catch(null),
}) satisfies z.ZodType<GeneralSettings>

/** Whether search includes muted lines instance-wide, in effect now. */
export const mutedSearch = z.object({
  include: z.boolean(),
  origin,
  flag: z.boolean(),
}) satisfies z.ZodType<MutedSearch>

export const storageSettings = z.object({
  retention_ms: z.number(),
  retention_origin: origin,
  max_disk: z.number(),
  max_disk_origin: origin,
  flag_retention_ms: z.number(),
  flag_max_disk: z.number(),
  at_cap: z.literal('drop_oldest_hour'),
}) satisfies z.ZodType<StorageSettings>

export const flowIdSettings = z.object({
  order: z.array(idKey),
  match_by: z.enum(['value', 'key']),
}) satisfies z.ZodType<FlowIdSettings>

export const muteShape = z.enum(['route', 'method_route', 'message', 'field', 'text']) satisfies z.ZodType<MuteShape>
/** A muted-lines rule; rules saved before shapes read as field / text rules. */
export const muteRule = z.object({
  id: z.string().catch(''),
  scope: z.enum(['source', 'global']).catch('source'),
  enabled: z.boolean().catch(true),
  shape: muteShape.catch('field'),
  field: z.string().nullable().catch(null),
  value: z.string(),
  method: z.string().nullable().catch(null),
  created_by: z.string().nullable().catch(null),
  created_at: z.number().nullable().catch(null),
  origin: z.enum(['manual', 'hover']).catch('manual'),
}) satisfies z.ZodType<MuteRule>
export const globalOffSchema = z.object({
  id: z.string(),
  by: z.string().nullable().catch(null),
  at: z.number().nullable().catch(null),
}) satisfies z.ZodType<GlobalOff>

export const sourceSettings = z.object({
  display_name: z.string().nullable(),
  hidden: z.boolean(),
  paused: z.boolean(),
  retention_ms: z.number().nullable(),
  id_keys: z.array(idKey).nullable(),
  default_level: level.nullable(),
  mask_fields: z.array(z.string()),
  unmasked: z.array(piiKind),
  // Redaction before storage (06.3); older servers omit them.
  redact_fields: z.array(z.string()).default([]),
  redact_pii: z.array(piiKind).default([]),
  // Left out of retained history (Phase 5a); absent = included.
  exclude_history: z.boolean().optional(),
  muted: z.array(muteRule).catch([]),
  search_include_muted: z.boolean().nullable().catch(null),
  muted_global_off: z.array(globalOffSchema).catch([]),
}) satisfies z.ZodType<SourceSettings>

export const groupMode = z.enum(['auto', 'label', 'off'])
export const groupingSettings = z.object({
  mode: groupMode,
  label: z.string(),
  origin: z.enum(['setting', 'flag', 'default']),
  locked: z.boolean(),
}) satisfies z.ZodType<GroupingSettings>
const groupKind = sharedGroupKind
export const groupingPreview = z.object({
  groups: z.array(z.object({ name: z.string(), kind: groupKind, sources: z.array(z.string()) })),
  found: z.number(),
  docker: z.number(),
  total: z.number(),
}) satisfies z.ZodType<GroupingPreview>

export const settingsResponse = z.object({
  general: generalSettings,
  storage: storageSettings,
  muted_search: mutedSearch.catch({ include: false, origin: 'default', flag: false }),
  grouping: groupingSettings.catch({ mode: 'auto', label: 'quiet.group', origin: 'default', locked: false }),
  flow_ids: flowIdSettings,
  sources: z.record(z.string(), sourceSettings),
  muted_global: z.array(muteRule).catch([]),
}) satisfies z.ZodType<SettingsResponse>

const hourUsage = z.object({ start: z.number(), lines: z.number(), bytes: z.number() }) satisfies z.ZodType<HourUsage>
const sourceVolume = z.object({
  source: z.string(),
  lines: z.number(),
  bytes: z.number(),
  disk: z.number(),
  share: z.number(),
}) satisfies z.ZodType<SourceVolume>

export const storageReport = z.object({
  settings: storageSettings,
  store: z.string(),
  path: z.string().nullable(),
  used: z.number(),
  ratio: z.number(),
  lines: z.number(),
  oldest: z.number().nullable(),
  fs_free: z.number().nullable(),
  hours: z.array(hourUsage),
  sources: z.array(sourceVolume),
  bytes_per_hour: z.number().nullable(),
  steady_bytes: z.number().nullable(),
  cap_in_ms: z.number().nullable(),
  now: z.number(),
}) satisfies z.ZodType<StorageReport>

const rejection = z.object({
  minute: z.number(),
  endpoint: z.string(),
  status: z.number(),
  reason: z.string(),
  source: z.string().nullable(),
  token: z.string().nullable(),
  count: z.number(),
}) satisfies z.ZodType<Rejection>

const issue = z.object({
  kind: z.enum([
    'docker_unavailable',
    'docker_none_enabled',
    'disk_near_cap',
    'disk_at_cap',
    'disk_low',
    'store_errors',
    'ingest_rejected',
    'history_unavailable',
    'history_at_capacity',
    'history_cleanup_blocked',
  ]),
  severity: z.enum(['warn', 'error']),
  title: z.string(),
  detail: z.string(),
}) satisfies z.ZodType<Issue>

const diskStatus = z.object({
  state: z.enum(['ok', 'near', 'full']),
  used: z.number(),
  cap: z.number(),
  ratio: z.number(),
  fs_free: z.number().nullable(),
  fs_total: z.number().nullable(),
  fs_low: z.boolean(),
  window_ms: z.number(),
  reaches_ms: z.number().nullable(),
  capped_lines: z.number(),
  capped_at: z.number().nullable(),
}) satisfies z.ZodType<DiskStatus>

const pausedSource = z.object({ source: z.string(), dropped: z.number() }) satisfies z.ZodType<PausedSource>
const ingestHealth = z.object({
  rejected_15m: z.number(),
  rejected_24h: z.number(),
  recent: z.array(rejection),
  paused: z.array(pausedSource),
}) satisfies z.ZodType<IngestHealth>

const storeStatus = z.object({
  kind: z.string(),
  write_errors: z.number(),
  last_error: z.string().nullable(),
  last_error_at: z.number().nullable(),
  disk_full: z.boolean(),
}) satisfies z.ZodType<StoreStatus>

export const systemStatus = z.object({
  ok: z.boolean(),
  issues: z.array(issue),
  docker: dockerStatus,
  disk: diskStatus,
  ingest: ingestHealth,
  store: storeStatus,
  now: z.number(),
}) satisfies z.ZodType<SystemStatus>

export const sourceActivity = z.object({
  source: z.string(),
  rejections: z.array(rejection),
  rejected_15m: z.number(),
  paused_dropped: z.number(),
  // 06.6 Dropped records; older servers send none.
  dropped: z
    .array(
      z.object({
        minute: z.number(),
        source: z.string(),
        reason: z.enum(['text_policy', 'parse_limit', 'size_limit', 'duplicate_key']),
        stored: z.boolean(),
        count: z.number(),
        bytes: z.number(),
      }),
    )
    .default([]),
  dropped_24h: z.number().default(0),
}) satisfies z.ZodType<SourceActivity>

const purged = z.object({ lines: z.number(), source: z.string().nullable() }) satisfies z.ZodType<Purged>

// ---- queries --------------------------------------------------------------------

export const SETTINGS_KEY = ['settings'] as const

export const settingsQuery = queryOptions({
  queryKey: SETTINGS_KEY,
  queryFn: () => fetchJson('/api/settings', settingsResponse),
  staleTime: 30_000,
})

export const storageQuery = queryOptions({
  queryKey: ['storage'],
  queryFn: () => fetchJson('/api/storage', storageReport),
  refetchInterval: 15_000,
})

/** What the banners show. Polled gently; a failure shows nothing (the server-unreachable page covers that). */
export const systemQuery = queryOptions({
  queryKey: ['system'],
  queryFn: () => fetchJson('/api/system', systemStatus),
  refetchInterval: 15_000,
  retry: false,
})

export const activityQuery = (source: string) =>
  queryOptions({
    queryKey: ['activity', source],
    queryFn: () => fetchJson(`/api/sources/${encodeURIComponent(source)}/activity`, sourceActivity),
    refetchInterval: 15_000,
  })

export const useSettings = () => useQuery(settingsQuery)
export const useStorage = () => useQuery(storageQuery)
export const useSystem = () => useQuery(systemQuery)
export const useActivity = (source: string) => useQuery(activityQuery(source))

/** The settings of one source, all-default when it has none. */
export const DEFAULT_SOURCE_SETTINGS: SourceSettings = {
  display_name: null,
  hidden: false,
  paused: false,
  retention_ms: null,
  id_keys: null,
  default_level: null,
  mask_fields: [],
  unmasked: [],
  redact_fields: [],
  redact_pii: [],
  muted: [],
  search_include_muted: null,
  muted_global_off: [],
}

export function useSourceSettings(name: string | null): SourceSettings {
  const all = useSettings().data
  return (name && all?.sources[name]) || DEFAULT_SOURCE_SETTINGS
}

// ---- mutations ------------------------------------------------------------------

export const put = (body: unknown, method = 'PUT'): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/** After a write: settings and everything derived from them. */
function useRefresh() {
  const qc = useQueryClient()
  return (also: readonly (readonly string[])[] = []) => {
    qc.invalidateQueries({ queryKey: SETTINGS_KEY })
    for (const k of also) qc.invalidateQueries({ queryKey: k })
  }
}

export function useSaveGeneral() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (g: GeneralSettings) => fetchJson('/api/settings/general', generalSettings, put(g)),
    // The name shows signed out too (auth state carries it).
    onSuccess: () => refresh([AUTH_KEY]),
  })
}

export function useSaveGrouping() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (g: UpdateGrouping | null) => fetchJson('/api/settings/grouping', groupingSettings, put(g)),
    onSuccess: () => refresh([['sources']]),
  })
}

/** How sources would group with a draft mode / label (Settings → General preview). */
export function useGroupingPreview(mode: string, label: string, enabled: boolean) {
  return useQuery({
    queryKey: ['grouping-preview', mode, label],
    queryFn: ({ signal }) =>
      fetchJson(`/api/sources/grouping-preview?${new URLSearchParams({ mode, label })}`, groupingPreview, { signal }),
    enabled,
    placeholderData: (prev) => prev,
  })
}

/** Ignore several sources at once: pause ingest and hide them (each stays reversible in its settings). */
export function useIgnoreSources() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: async (items: { name: string; settings: SourceSettings }[]) => {
      for (const { name, settings } of items) {
        await fetchJson(
          `/api/settings/sources/${encodeURIComponent(name)}`,
          sourceSettings,
          put({ ...settings, paused: true, hidden: true }),
        )
      }
    },
    onSuccess: () => refresh([['sources'], ['storage']]),
  })
}

export function useSaveStorage() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (u: UpdateStorage) => fetchJson('/api/settings/storage', storageSettings, put(u)),
    onSuccess: () => refresh([['storage'], ['health'], ['system']]),
  })
}

/** How often each key (built-in or custom) appears in recent lines across every source. */
export function useIdCoverage(keys: string[]) {
  const list = [...keys].sort().join(',')
  return useQuery({
    queryKey: ['id-coverage', list],
    queryFn: ({ signal }) =>
      fetchJson(`/api/id-coverage?${new URLSearchParams({ keys: list })}`, idCoverageReport, { signal }),
    enabled: list.length > 0,
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  })
}

export function useSaveFlowIds() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (f: FlowIdSettings) => fetchJson('/api/settings/flow-ids', flowIdSettings, put(f)),
    onSuccess: () => refresh(),
  })
}

export function useSaveSource(name: string) {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (s: SourceSettings) =>
      fetchJson(`/api/settings/sources/${encodeURIComponent(name)}`, sourceSettings, put(s)),
    onSuccess: () => refresh([['sources'], ['storage']]),
  })
}

export function useResetSource(name: string) {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: () => sendJson(`/api/settings/sources/${encodeURIComponent(name)}`, { method: 'DELETE' }),
    onSuccess: () => refresh([['sources']]),
  })
}

export const removedSource = z.object({
  lines: z.number(),
  revoked: z.array(ingestToken),
  previous: sourceSettings,
}) satisfies z.ZodType<RemovedSource>

/**
 * Remove a source in one step (06.4): pause + hide, purge its lines and,
 * when asked, revoke the tokens bound to it.
 */
export function useRemoveSource(name: string) {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (body: RemoveSource) =>
      fetchJson(`/api/sources/${encodeURIComponent(name)}/remove`, removedSource, put(body, 'POST')),
    onSuccess: () => refresh([['storage'], ['health'], ['sources'], ['system'], ['ingest-tokens']]),
  })
}

export function usePurge() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (r: PurgeRequest) => fetchJson('/api/storage/purge', purged, put(r, 'POST')),
    onSuccess: () => refresh([['storage'], ['health'], ['sources'], ['system']]),
  })
}

// ---- helpers --------------------------------------------------------------------

export const HOUR = 3_600_000
/** The searchable window choices (Settings → Storage). */
export const WINDOWS = [
  { label: '1h', ms: HOUR },
  { label: '24h', ms: 24 * HOUR },
  { label: '3d', ms: 72 * HOUR },
  { label: '7d', ms: 168 * HOUR },
] as const

export const ORIGIN_LABEL = { setting: 'set here', flag: 'from flag', default: 'default' } as const

export const PII_LABEL: Record<PiiKind, { label: string; keys: string; sample: string }> = {
  email: { label: 'email', keys: 'email · customer.email · user.email', sample: 'k•••••@legivent.com' },
  phone: { label: 'phone', keys: 'phone · mobile · msisdn', sample: '+233 •• ••• 4417' },
  name: { label: 'name', keys: 'first_name · last_name · customer_name', sample: 'K••••• O•••••' },
  ip: { label: 'ip', keys: 'ip_address · x-forwarded-for', sample: '102.176.•••.•••' },
  user_agent: { label: 'user_agent', keys: 'user_agent', sample: 'okhttp/•••' },
}
