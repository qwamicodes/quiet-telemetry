import { toast } from '@/lib/toast'

/**
 * The quiet-logging skill (Guide → Set up logging, boards v0.1.2-11.x).
 * The phase list follows `skills/quiet-logging/SKILL.md`; Goals is on the
 * boards but not in the skill yet.
 */

export const INSTALL_COMMAND = 'npx skills add qwamicodes/quiet-telemetry --skill quiet-logging'
export const RUN_COMMAND = 'run quiet-logging'
export const PROGRESS_FILE = 'docs/logging.md'

/** Copy the install command; false (and a toast) when the clipboard refuses. */
export async function copyInstallCommand(): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(INSTALL_COMMAND)
    toast.success('Install command copied', {
      description: 'Run it in your repo, then ask your agent to run quiet-logging.',
    })
    return true
  } catch {
    toast.error('Could not copy', { description: INSTALL_COMMAND })
    return false
  }
}

/**
 * `seen` phases are read from a source's lines (`phases_seen` on the lint
 * report). `repo` runs in the app's repo, so quiet never sees it; `later`
 * isn't in the skill yet.
 */
export type PhaseKind = 'seen' | 'repo' | 'later'

export type Phase = { id: string; name: string; adds: string; kind: PhaseKind }

export const PHASES: Phase[] = [
  { id: 'layout', name: 'Layout, logger, constants', adds: 'service · env · version · commit_sha', kind: 'seen' },
  { id: 'request_id', name: 'Request id', adds: 'request_id · x-request-id on the response', kind: 'seen' },
  {
    id: 'request_event',
    name: 'Request event (1 line each)',
    adds: 'method · path · status_code · duration_ms',
    kind: 'seen',
  },
  { id: 'flow', name: 'Flows and outgoing ids', adds: 'flow · request_id passed to other services', kind: 'seen' },
  { id: 'breadcrumbs', name: 'Business breadcrumbs', adds: 'order · payment · user · what happened', kind: 'seen' },
  { id: 'errors', name: 'Error shape', adds: 'error { name · message · code · details · cause }', kind: 'seen' },
  { id: 'levels', name: 'Levels', adds: 'info · warn (handled, slow) · error (4xx, 5xx)', kind: 'seen' },
  { id: 'headers', name: 'Headers', adds: 'request.headers (all) · request.ip', kind: 'seen' },
  { id: 'redaction', name: 'Redaction', adds: 'passwords, tokens, cookies → [REDACTED]', kind: 'seen' },
  { id: 'tail_sampling', name: 'Tail sampling', adds: 'sample_reason · failures always kept', kind: 'seen' },
  { id: 'job_event', name: 'Job event (1 line each)', adds: 'queue · job_id · attempt · request_id', kind: 'seen' },
  { id: 'queue_workers', name: 'Queue workers', adds: 'retry { retries_left } · final · queue_wait_ms', kind: 'seen' },
  { id: 'scheduled_runs', name: 'Scheduled runs (cron)', adds: 'one line per run, with its flow', kind: 'seen' },
  { id: 'bodies', name: 'Bodies and response', adds: 'request.body · response { headers · body }', kind: 'seen' },
  { id: 'verification', name: 'Verification', adds: 'a script: one line per probe, no secrets', kind: 'repo' },
  { id: 'goals', name: 'Goals (SLOs)', adds: 'slower than its goal → warn, always kept', kind: 'later' },
]

export const phaseById = (id: string) => PHASES.find((p) => p.id === id)

/** Short phase names, as the Verify tables print them. */
export const PHASE_SHORT: Record<string, string> = {
  layout: 'Layout',
  request_id: 'Request id',
  request_event: 'Request event',
  flow: 'Flows',
  breadcrumbs: 'Breadcrumbs',
  errors: 'Error shape',
  levels: 'Levels',
  headers: 'Headers',
  redaction: 'Redaction',
  tail_sampling: 'Tail sampling',
  job_event: 'Job event',
  queue_workers: 'Queue workers',
  scheduled_runs: 'Scheduled runs',
  bodies: 'Bodies',
}

export type PhaseProgress = { seen: Set<string>; count: number; next: Phase | null }

/** How far a source got: seen phases, and the first one quiet can see that isn't. */
export function phaseProgress(seenIds: string[]): PhaseProgress {
  const seen = new Set(seenIds)
  return {
    seen,
    count: PHASES.filter((p) => seen.has(p.id)).length,
    next: PHASES.find((p) => p.kind === 'seen' && !seen.has(p.id)) ?? null,
  }
}

export type Framework = { name: string; runtime: string; status: 'ready' | 'next' }

export const FRAMEWORKS: Framework[] = [
  { name: 'Elysia', runtime: 'Bun', status: 'ready' },
  { name: 'Hono', runtime: 'Bun · Node · Workers', status: 'ready' },
  { name: 'Django + DRF', runtime: 'Celery · RQ', status: 'ready' },
  { name: 'Gin', runtime: 'Go', status: 'next' },
]

export const PLANNED_FRAMEWORKS = [
  'Express',
  'Fastify',
  'NestJS',
  'FastAPI',
  'Flask',
  'net/http',
  'Echo',
  'Spring Boot',
  'Laravel',
  'ASP.NET Core',
  'Axum',
]

/** What each lint check proves, the phase that fixes it, and the board's wording. */
export const CHECK_INFO: Record<string, { title: string; phase: string; fix?: string }> = {
  json: { title: 'JSON, one object per line', phase: 'layout', fix: 'print one JSON object per line' },
  timestamp: { title: 'One timestamp', phase: 'layout', fix: 'keep one UTC timestamp' },
  deployment: { title: 'service and version on every line', phase: 'layout', fix: 'set them once in the logger' },
  canonical: { title: 'One line per request', phase: 'request_event', fix: 'emit the line once, when it completes' },
  request_id: { title: 'request_id on every line', phase: 'request_id', fix: 'return it as x-request-id' },
  flow: { title: 'flow on matched routes', phase: 'flow', fix: 'name it' },
  level: { title: 'level on every line', phase: 'levels', fix: 'error for 4xx and 5xx' },
  error_object: { title: 'Typed error on every failure', phase: 'errors', fix: 'make error an object' },
  secrets: { title: 'No secret-looking values', phase: 'redaction', fix: 'add the key to the redacted keys' },
  sample_reason: { title: 'sample_reason on every line', phase: 'tail_sampling' },
  sample_rate: { title: 'sample_rate on sampled lines', phase: 'tail_sampling', fix: 'write the rate it was kept at' },
  job_id: { title: 'job_id on job lines', phase: 'job_event', fix: "log the queue's own id" },
  job_scope: { title: 'queue next to job_id', phase: 'job_event', fix: 'log queue and service' },
  job_request_id: { title: "Jobs carry the request's id", phase: 'job_event', fix: 'pass request_id in the job data' },
  attempt: { title: 'duration_ms and attempt on jobs', phase: 'job_event', fix: 'one line per attempt' },
  completion: { title: 'Every job finishes with a line', phase: 'queue_workers', fix: 'check it with the queue' },
  capture: { title: 'Request and response context', phase: 'headers', fix: 'optional: add headers' },
}
