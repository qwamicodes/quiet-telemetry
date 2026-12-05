# quiet · Hono · Job event

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13, Bun 1.4 and
pino 10.

## Goal
Every job attempt writes one line, like a request does: what the job was working on
(`log.add`), how the attempt ended, and whether the queue will try again. A job enqueued
by a request carries that request's `request_id`, so quiet shows the request and its
jobs as one flow, retries included:

| Field | What it says |
|---|---|
| `flow`, `queue`, `job_id` | which job; one `job_id` for all its attempts |
| `attempt` | 1 for the first try, as the queue counts it |
| `request_id` | the request that enqueued it (none for a job nothing enqueued) |
| `queue_wait_ms` | how long it waited before starting |
| `retry: { retries_left }` | it failed and the queue will retry it |
| `final: true` | it failed and the queue will not retry it |

The level and sampling rules are the same as for requests: a failed attempt is
`error`, and is always kept. A success after a retry is always kept too, so the line
shows how the job recovered.

Services written for requests take `log: Log`; a job's log has the same `add`,
`capture` and `keep`, so the same services work in jobs unchanged.

This phase builds the job line; the queue workers phase connects it to the queue.

Not in this phase: connecting the queue's workers, scheduled runs without a queue
(`Bun.cron`, croner, `Deno.cron`, Cron Triggers), request/response bodies.

## Step 1 — Jobs in this project
Read the jobs answer in the Layout section of `docs/logging.md`.

- **A queue is in use** (BullMQ, pg-boss, bunqueue, Cloudflare Queues): use it. Do not
  suggest switching.
- **Only a scheduler** (`Bun.cron`, croner, `Deno.cron`, Cloudflare Cron Triggers): this
  phase still runs, because the scheduled runs phase uses the job event; skip only Step
  2's queue questions. The queue workers phase is skipped.
- **"none"**: stop here and tell the user this phase, the queue workers phase and the
  scheduled runs phase are skipped.
- **"planned"**: ask the user to select one, offering only those that run on the
  Layout's runtime, then stop:

  Queues (work triggered by requests, with retries):
  1. **BullMQ** (Bun, Node): Redis-backed, the most widely used. Needs `ioredis`
     installed with it.
  2. **pg-boss** (Bun, Node): Postgres-backed, no Redis needed.
  3. **bunqueue** (Bun only): SQLite-backed, no external service, BullMQ-like API; newer.
  4. **Cloudflare Queues** (Workers only): a queue binding with a consumer Worker.

  Schedules only (no queue):
  5. **Bun.cron** (Bun): built into Bun.
  6. **croner** (Bun, Node, Deno): a small scheduler library with no dependencies.
  7. **Deno.cron** (Deno): built into Deno.
  8. **Cron Triggers** (Workers): schedules in the wrangler config, run by the Worker's
     `scheduled` handler.

  Installing the selected system is the user's call: confirm before adding it.
  Record the choice in the Layout section.

If the Layout has no jobs answer (the layout phase ran before this step existed),
ask the layout phase's jobs question first.

## Step 2 — Look first
List (file:line):
- every queue and its worker, with the job names each worker handles;
- each queue's retry settings (`attempts`, `retryLimit`, backoff);
- every place a job is enqueued, and whether it runs inside a request, a job or neither;
- existing job logging (`completed` / `failed` listeners, logs inside processors).
Then propose a flow name for each job, with the flow phase's naming rules
(`settle_dealer_payout`, `send_receipt_email`).
Stop. The user reviews the names. Add them to the Flows section of `docs/logging.md`
(queue, job name, flow).

## Step 3 — Choose
Ask the user to select one:

**Slow jobs**: jobs usually run longer than requests, so a job has its own threshold
for `warn` and for always keeping it.
1. **Same as requests** (`SLOW_MS`).
2. **Its own** (the user picks the time, such as 30 seconds).

Stop.

## Step 4 — Constants
Add to the constants file:

```ts
export const JOB_SLOW_MS = 30_000 // "same as requests": SLOW_MS
```

## Step 5 — Slow threshold and failures in the level and sampling helpers
Jobs have no HTTP status, and their own slow threshold. Change the level helper so a
failed attempt is an `error` and the threshold can be passed in:

```ts
type LevelInput = {
  status?: number
  /** The work failed without an HTTP status (a job attempt that threw). */
  failed?: boolean
  durationMs: number
  handledError: boolean
  /** Slow threshold; requests use SLOW_MS, jobs their own. */
  slowMs?: number
}

export function levelFor({ status, failed = false, durationMs, handledError, slowMs = SLOW_MS }: LevelInput): Level {
  if (failed || (status !== undefined && status >= 400)) return 'error'
  if (handledError) return 'warn'
  if (durationMs >= slowMs) return 'warn'
  return 'info'
}
```

And in the sampling helper, add the same `slowMs?: number` to `SampleInput`, take
`slowMs = SLOW_MS` in `evaluateSampling`, and compare `durationMs >= slowMs`.
Requests pass neither, so they behave exactly as before. Add these tests next to the
existing ones:

```ts
test('a failed job attempt is an error', () =>
  expect(levelFor({ failed: true, durationMs: 5, handledError: false })).toBe('error'))

test('jobs use their own slow threshold', () => {
  expect(levelFor({ durationMs: SLOW_MS, handledError: false, slowMs: SLOW_MS * 10 })).toBe('info')
  expect(levelFor({ durationMs: SLOW_MS * 10, handledError: false, slowMs: SLOW_MS * 10 })).toBe('warn')
})
```

```ts
test('jobs use their own slow threshold', () => {
  expect(evaluateSampling({ ...clean, durationMs: SLOW_MS * 10, slowMs: SLOW_MS * 10 }, unlucky)).toBe('slow_request')
  expect(evaluateSampling({ ...clean, durationMs: SLOW_MS, slowMs: SLOW_MS * 10 }, lucky)).toBe('sampled')
})
```

## Step 6 — Job event
Add a job event file next to the request event file (propose the path if the Layout
doesn't list one). It is the job's version of the request event: one log per attempt,
written once when the attempt ends:

```ts
import { JOB_SLOW_MS } from '<constants path>'
import { errorFields } from '<errors path>'
import { addFields } from '<fields path>'
import { levelFor } from '<level path>'
import { logger } from '<logger path>'
import { redact } from '<redact path>'
import { evaluateSampling, sampleRateFor } from '<sampling path>'

type Fields = Record<string, unknown>

/** What the job system says about one attempt. */
export type JobAttempt = {
  flow: string
  queue: string
  jobId: string
  /** 1 for the first attempt. */
  attempt: number
  /** How many attempts the queue allows in total. */
  maxAttempts: number
  /** How long the attempt waited in the queue before it started. */
  queueWaitMs?: number
  /** The request that enqueued the job, if one did. */
  requestId?: string
}

/** A plain object, such as a job's data. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The id of the request that enqueued the job, if the job's data carries one. */
export function requestIdOf(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined
  const id = data.request_id
  if (typeof id !== 'string' || id === '') return undefined
  return id
}

function createJobLog(job: JobAttempt) {
  const start = performance.now()
  const fields: Fields = {}
  let handled = false
  let kept = false
  let failed = false

  return {
    /** Add to an entity on this attempt's line; a second add merges into it. */
    add(entity: string, data: unknown) {
      return addFields(fields, entity, data)
    },
    /** Record an error you handled; the attempt can still succeed. */
    capture(error: unknown) {
      fields.error = errorFields(error)
      handled = true
    },
    /** Always keep this line, whatever the sample rate. */
    keep() {
      kept = true
    },
    /** Helper only: record the error the attempt failed with, and whether the queue will retry it. */
    fail(error: unknown, final: boolean) {
      fields.error = errorFields(error)
      failed = true
      const retriesLeft = Math.max(0, job.maxAttempts - job.attempt)
      if (final || retriesLeft === 0) fields.final = true
      else fields.retry = { retries_left: retriesLeft }
    },
    /** Helper only: write the attempt's line. */
    write() {
      try {
        const duration_ms = Math.round(performance.now() - start)
        const level = levelFor({ failed, durationMs: duration_ms, handledError: handled, slowMs: JOB_SLOW_MS })
        const sample_reason = evaluateSampling({
          durationMs: duration_ms,
          hasError: 'error' in fields,
          unmatched: false,
          forced: kept || job.attempt > 1, // a success after a retry is always kept
          slowMs: JOB_SLOW_MS,
        })
        if (sample_reason === 'dropped') return
        logger[level](redact({
          ...fields,
          request_id: job.requestId,
          flow: job.flow,
          queue: job.queue,
          job_id: job.jobId,
          attempt: job.attempt,
          queue_wait_ms: job.queueWaitMs,
          duration_ms,
          sample_reason,
          sample_rate: sampleRateFor(sample_reason, false),
        }))
      } catch {
        // A logging failure must never affect the job.
      }
    },
  }
}

export type JobLog = Pick<ReturnType<typeof createJobLog>, 'add' | 'capture' | 'keep'>

/**
 * Run one attempt and write its line, whatever happens. The error is rethrown, so the
 * queue still retries or fails the job exactly as before.
 */
export async function runJob<T>(
  job: JobAttempt,
  work: (log: JobLog) => Promise<T>,
  isFinal: (error: unknown) => boolean = () => false,
): Promise<T> {
  const log = createJobLog(job)
  try {
    return await work(log)
  } catch (error) {
    log.fail(error, isFinal(error))
    throw error
  } finally {
    log.write()
  }
}
```

Pass `evaluateSampling` only the inputs the sampling helper has: if the sampling phase
removed `unmatched` or `forced`, leave them out here too (without `forced`, `keep` and
the "success after a retry" rule go too).

Its test, next to it:

```ts
import { afterEach, expect, spyOn, test } from 'bun:test'
import { logger } from '<logger path>'
import { runJob, type JobAttempt } from '<job event path>'

const attempt = (n: number, max = 3): JobAttempt => ({
  flow: 'settle_dealer_payout', queue: 'payouts', jobId: 'job-1', attempt: n, maxAttempts: max, requestId: 'req-1',
})
const info = spyOn(logger, 'info').mockImplementation(() => {})
const error = spyOn(logger, 'error').mockImplementation(() => {})
const lineOf = (spy: typeof info) => spy.mock.calls[0]?.[0] as unknown as Record<string, unknown>
afterEach(() => { info.mockClear(); error.mockClear() })

test('a failed attempt with retries left says a retry is coming, and rethrows', async () => {
  const run = runJob(attempt(1), async () => { throw new Error('paystack timeout') })
  await expect(run).rejects.toThrow('paystack timeout')
  expect(lineOf(error)).toMatchObject({
    flow: 'settle_dealer_payout', queue: 'payouts', job_id: 'job-1', attempt: 1, request_id: 'req-1',
    error: { message: 'paystack timeout' }, retry: { retries_left: 2 }, sample_reason: 'error',
  })
})

test('the last attempt is final', async () => {
  await runJob(attempt(3), async () => { throw new Error('x') }).catch(() => {})
  expect(lineOf(error)).toMatchObject({ attempt: 3, final: true })
  expect(lineOf(error).retry).toBeUndefined()
})

test('an error the queue never retries is final on any attempt', async () => {
  await runJob(attempt(1), async () => { throw new Error('dealer closed') }, () => true).catch(() => {})
  expect(lineOf(error)).toMatchObject({ attempt: 1, final: true })
})

test('a success after a retry is always kept, with its breadcrumbs', async () => {
  const result = await runJob(attempt(2), async (log) => { log.add('payout', { status: 'sent' }); return 'ok' })
  expect(result).toBe('ok')
  expect(lineOf(info)).toMatchObject({ attempt: 2, payout: { status: 'sent' }, sample_reason: 'vital_operation_sampled' })
})

test('one line per attempt', async () => {
  await runJob(attempt(2), async () => 'ok')
  expect(info).toHaveBeenCalledTimes(1)
})
```

## Done when
- The level, sampling and job event tests pass.
- Requests still print the same lines as before (their level and sampling are unchanged).
Stop. Show the diff and the test output.
