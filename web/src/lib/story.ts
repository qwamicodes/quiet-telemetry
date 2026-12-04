import type { LogLine } from '@/gen'

/**
 * The expanded row's story (DS "expanded row · 5 states", portal 03.5): how one
 * line ended, what it recorded in the order it recorded it, what came in and
 * went out, and the job it belongs to. Pure, so it is unit tested; the row
 * (`row-story.tsx`) only draws it.
 *
 * Field names follow the quiet-logging line: identity (`service`, `env`, …),
 * request (`method`, `path`, `request{…}`, `status_code`, `response{…}`), job
 * (`queue`, `job_id`, `attempt`, `retry{retries_left}`, `final`), `error{…}`,
 * and the business entities `log.add` puts at the top level.
 */

type Fields = Record<string, unknown>

/** Added by quiet to every line (the "Line" group). */
export const LINE_KEYS = [
  'timestamp',
  'ts',
  'time',
  '@timestamp',
  'level',
  'service',
  'env',
  'version',
  'commit_sha',
  'flow',
  'sample_reason',
  'msg',
  'message',
  'source',
  'trace_id',
  'span_id',
  'parent_span_id',
]
/** What came in and went out (the "In and out" group). */
export const IO_KEYS = ['request_id', 'method', 'path', 'request', 'status_code', 'response']
/** Added by the queue worker (the "Job" group). */
export const JOB_KEYS = ['queue', 'job_id', 'job_name', 'attempt', 'queue_wait_ms', 'retry', 'final']
const ERROR_KEYS = ['error', 'err']
const KNOWN = new Set([...LINE_KEYS, ...IO_KEYS, ...JOB_KEYS, ...ERROR_KEYS])

const isObj = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v)

/** HTTP reason phrases for the status pill (`500 Internal Server Error`). */
const REASON: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  304: 'Not Modified',
  400: 'Bad Request',
  401: 'Unauthorized',
  402: 'Payment Required',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
}

export type Tone = 'ok' | 'warn' | 'err' | 'muted'

export interface Entity {
  /** The top-level key `log.add` wrote (`order`, `payment`). */
  name: string
  /** Its fields in the order the line holds them. */
  values: [string, unknown][]
}

export interface StoryError {
  name?: string
  message?: string
  code?: string
  details?: unknown
  cause?: { name?: string; message?: string }
}

export interface Story {
  /** The pill at the head of the open row. */
  pill: { label: string; tone: Tone } | null
  flow?: string
  duration?: number
  /** `kept: error`. */
  kept?: string
  /** A slow success (`warn` with a good status). */
  slow: boolean
  /** A speed goal the line carries (`goal_ms`), when it does. */
  goal?: number
  /** Business entities in line order; the last one moves into `failedAt` when the line failed. */
  recorded: Entity[]
  failedAt: Entity | null
  error: StoryError | null
  http: Http | null
  job: Job | null
  /** Every field, grouped for "All N fields". */
  groups: FieldGroup[]
  count: number
}

export interface Http {
  method?: string
  path?: string
  route?: string
  params?: unknown
  query?: unknown
  reqHeaders: Fields | null
  reqBody: unknown
  ip?: string
  status?: number
  resHeaders: Fields | null
  resBody: unknown
}

export interface Job {
  queue?: string
  jobId?: string
  attempt?: number
  waitMs?: number
  retriesLeft?: number
  final: boolean
  /** Attempts in all, when retries_left says so (`attempt + retries_left`). */
  total?: number
  requestId?: string
}

export interface FieldGroup {
  title: 'Line' | 'In and out' | 'Job' | 'Recorded' | 'Error' | 'Other'
  hint: string
  fields: [string, unknown][]
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : undefined)
const num = (v: unknown) =>
  typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : undefined

/** A redacted value as quiet writes it. */
export const isRedacted = (v: unknown) => typeof v === 'string' && /^\[?redacted\]?$/i.test(v)

/** Count the leaves of a value, so "All 27 fields" counts nested fields too. */
function leaves(v: unknown): number {
  if (isObj(v)) {
    const ks = Object.keys(v)
    return ks.length ? ks.reduce((n, k) => n + leaves(v[k]), 0) : 1
  }
  return 1
}

function errorOf(f: Fields): StoryError | null {
  const e = f.error ?? f.err
  if (typeof e === 'string') return { message: e }
  if (!isObj(e)) return null
  const cause = isObj(e.cause) ? { name: str(e.cause.name), message: str(e.cause.message) } : undefined
  return {
    name: str(e.name) ?? str(e.type),
    message: str(e.message) ?? str(e.reason),
    code: str(e.code),
    details: e.details,
    cause: cause && (cause.name || cause.message) ? cause : undefined,
  }
}

/** Read one line into its story. */
export function storyOf(l: LogLine): Story | null {
  const f = l.fields
  if (!f) return null
  const status = num(f.status_code)
  const error = errorOf(f)
  const failed = l.level === 'error' || l.level === 'fatal' || error != null || (status ?? 0) >= 400
  const req = isObj(f.request) ? f.request : null
  const res = isObj(f.response) ? f.response : null
  const method = str(f.method) ?? str(req?.method)
  const path = str(f.path) ?? str(req?.path) ?? str(req?.route)

  const retry = isObj(f.retry) ? f.retry : null
  const attempt = num(f.attempt)
  const retriesLeft = num(retry?.retries_left) ?? num(f.retries_left)
  const isJob = !method && (f.queue != null || f.job_id != null || attempt != null)
  const job: Job | null = isJob
    ? {
        queue: str(f.queue),
        jobId: str(f.job_id),
        attempt,
        waitMs: num(f.queue_wait_ms),
        retriesLeft,
        final: f.final === true || isObj(f.final) || retriesLeft === 0,
        total: attempt != null && retriesLeft != null ? attempt + retriesLeft : undefined,
        requestId: str(f.request_id),
      }
    : null

  const http: Http | null =
    method || path || status != null
      ? {
          method,
          path,
          route: str(req?.route),
          params: req?.params,
          query: req?.query,
          reqHeaders: isObj(req?.headers) ? (req.headers as Fields) : null,
          reqBody: req?.body,
          ip: str(req?.ip),
          status,
          resHeaders: isObj(res?.headers) ? (res.headers as Fields) : null,
          resBody: res?.body,
        }
      : null

  const recorded: Entity[] = []
  const other: [string, unknown][] = []
  for (const [k, v] of Object.entries(f)) {
    if (KNOWN.has(k)) continue
    if (isObj(v)) recorded.push({ name: k, values: Object.entries(v) })
    else if (k !== 'duration_ms') other.push([k, v])
  }
  const failedAt = failed && recorded.length > 0 ? (recorded.pop() ?? null) : null

  const warn = l.level === 'warn'
  const slow = warn && !failed && (f.sample_reason === 'slow_request' || (status != null && status < 400) || isJob)

  let pill: Story['pill'] = null
  if (status != null) {
    pill = {
      label: `${status}${REASON[status] ? ` ${REASON[status]}` : ''}`,
      tone: status >= 400 ? 'err' : 'ok',
    }
  } else if (job) {
    const n = job.attempt != null ? `Attempt ${job.attempt}` : 'Job'
    pill = failed
      ? { label: `${n} failed${job.final ? ' · final' : ''}`, tone: 'err' }
      : { label: `${n} done`, tone: slow ? 'warn' : 'ok' }
  } else if (failed) pill = { label: 'Failed', tone: 'err' }

  const groups: FieldGroup[] = [
    {
      title: 'Line',
      hint: 'added by quiet to every line',
      fields: LINE_KEYS.filter((k) => k in f).map((k) => [k, f[k]]),
    },
    {
      title: 'In and out',
      hint: 'what came in and went out',
      fields: IO_KEYS.filter((k) => k in f && !(isJob && k === 'request_id')).map((k) => [k, f[k]]),
    },
    {
      title: 'Job',
      hint: 'added by the queue worker',
      fields: isJob ? [...JOB_KEYS, 'request_id'].filter((k) => k in f).map((k) => [k, f[k]] as [string, unknown]) : [],
    },
    {
      title: 'Recorded',
      hint: 'from log.add, in the order it was added',
      fields: [...recorded, ...(failedAt ? [failedAt] : [])].map((e) => [e.name, f[e.name]]),
    },
    {
      title: 'Error',
      hint: failed && job ? 'what the attempt failed with' : 'what went wrong',
      fields: ERROR_KEYS.filter((k) => k in f).map((k) => [k, f[k]]),
    },
    {
      title: 'Other',
      hint: 'everything else on the line',
      fields: [...(f.duration_ms != null ? [['duration_ms', f.duration_ms] as [string, unknown]] : []), ...other],
    },
  ].filter((g) => g.fields.length > 0) as FieldGroup[]

  return {
    pill,
    flow: str(f.flow),
    duration: num(f.duration_ms),
    kept: str(f.sample_reason),
    slow,
    goal: num(f.goal_ms),
    recorded,
    failedAt,
    error,
    http,
    job,
    groups,
    count: Object.values(f).reduce<number>((n, v) => n + leaves(v), 0),
  }
}

/** Money next to its currency: `amount_minor 380000` + `currency GHS` → `GHS 3,800.00`. */
export function money(values: [string, unknown][]): string | null {
  const cur = values.find(([k]) => k === 'currency')?.[1]
  const minor = values.find(([k]) => /(^|_)(amount|total|price)_minor$|^minor$/.test(k))?.[1]
  if (typeof cur !== 'string' || typeof minor !== 'number') return null
  try {
    return `${cur} ${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  } catch {
    return null
  }
}

/** Values worth copying exactly: ids, codes, references, paths. Words, numbers and enums are not. */
export function copyable(key: string, v: unknown): boolean {
  if (typeof v !== 'string' || !v) return false
  return (
    /(^|_)(id|ids|code|reference|ref|key|sha|token|path|route|url|email)$/.test(key) ||
    /^(req|job|ord|usr|po|dlr|chk|rpt|inv|psk|txn|cus)_[\w-]+$/i.test(v) ||
    key === 'flow' ||
    key === 'service' ||
    key === 'event'
  )
}

const OK_WORDS = new Set(['success', 'succeeded', 'ok', 'completed', 'complete', 'paid', 'approved', 'active', 'done'])
const BAD_WORDS = new Set([
  'failed',
  'failure',
  'declined',
  'error',
  'timed_out',
  'timeout',
  'rejected',
  'cancelled',
  'canceled',
  'not_found',
  'denied',
])

/** How a value reads in a chip: numbers amber, good states green, bad ones red. */
export function valueTone(key: string, v: unknown): 'number' | 'ok' | 'err' | 'literal' | 'plain' {
  if (typeof v === 'number') return 'number'
  if (typeof v === 'boolean' || v === null) return 'literal'
  if (typeof v === 'string') {
    const w = v.toLowerCase()
    if (BAD_WORDS.has(w)) return 'err'
    if (OK_WORDS.has(w)) return 'ok'
    if (key === 'role' || key === 'plan' || key === 'tier') return 'ok'
  }
  return 'plain'
}

/** One line for a body or params preview: `{ items: [3], pickup: true }`. */
export function inline(v: unknown, depth = 0): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return depth > 0 ? `[${v.length}]` : `[${v.map((x) => inline(x, 1)).join(', ')}]`
  if (isObj(v)) {
    const ks = Object.keys(v)
    if (!ks.length) return '{ }'
    if (depth > 0) return '{…}'
    return `{ ${ks
      .slice(0, 4)
      .map((k) => `${k}: ${inline(v[k], 1)}`)
      .join(', ')}${ks.length > 4 ? ', …' : ''} }`
  }
  if (typeof v === 'string') return isRedacted(v) ? '[REDACTED]' : `"${v}"`
  return String(v)
}

/** Redacted headers in a set. */
export const redactedIn = (h: Fields | null) => (h ? Object.values(h).filter(isRedacted).length : 0)

/**
 * Two lines are the same repeat when everything but their time matches
 * (DS "Identical repeats fold into one row with a count").
 */
export function repeatKey(l: LogLine): string {
  if (!l.fields) return `${l.source}|${l.level}|${l.raw.replace(/^\S*\d{2}:\d{2}:\d{2}\S*\s*/, '')}`
  const rest: Fields = {}
  for (const [k, v] of Object.entries(l.fields)) if (!['timestamp', 'ts', 'time', '@timestamp'].includes(k)) rest[k] = v
  return `${l.source}|${l.level}|${JSON.stringify(rest)}`
}
