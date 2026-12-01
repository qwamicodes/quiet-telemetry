# quiet · Hono · Queue workers

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13 with Bun 1.4
(BullMQ 6.7, pg-boss 12.40, bunqueue 2.9) and Cloudflare Workers (wrangler 4, Queues).

## Goal
Each worker runs every attempt through `runJob` from the job event phase, so every
attempt writes its line. Jobs enqueued by a request carry its `request_id`, and quiet
shows the request and its jobs, retries included, as one flow.

Not in this phase: scheduled runs without a queue, request/response bodies.

## Step 1 — Look first
Skip this phase if the project has no queue (the Layout's jobs answer).
Read the Flows section of `docs/logging.md` for the job flow names, and list (file:line)
each worker and each place a job is enqueued, as the job event phase found them.
Stop.

## Step 2 — The queue's attempt
Add the selected queue's file next to the job event file. It reads the attempt from the
queue's own job fields. Only the selected one:

**BullMQ**

```ts
import { UnrecoverableError, type Job } from 'bullmq'
import { requestIdOf, type JobAttempt } from '<job event path>'

/**
 * How long the first attempt waited before it started. A retry's wait isn't known:
 * the job's timestamps then include the earlier attempts and their backoff.
 */
function firstAttemptWaitMs(job: Job, attempt: number): number | undefined {
  if (attempt !== 1 || !job.processedOn) return undefined
  const delay = job.opts.delay ?? 0
  return job.processedOn - job.timestamp - delay
}

/** One BullMQ attempt, in quiet's job fields. */
export function bullmqAttempt(job: Job, flow: string): JobAttempt {
  const attempt = job.attemptsMade + 1
  return {
    flow,
    queue: job.queueName,
    jobId: String(job.id),
    attempt,
    maxAttempts: Math.max(1, job.opts.attempts ?? 1),
    queueWaitMs: firstAttemptWaitMs(job, attempt),
    requestId: requestIdOf(job.data),
  }
}

/** BullMQ never retries an UnrecoverableError. */
export const isFinalBullmq = (error: unknown) => error instanceof UnrecoverableError
```

**pg-boss**

```ts
import type { JobWithMetadata } from 'pg-boss'
import { requestIdOf, type JobAttempt } from '<job event path>'

/** One pg-boss attempt, in quiet's job fields. Needs `includeMetadata: true` on `work`. */
export function pgBossAttempt(job: JobWithMetadata<unknown>, flow: string): JobAttempt {
  return {
    flow,
    queue: job.name,
    jobId: job.id,
    attempt: job.retryCount + 1,
    maxAttempts: job.retryLimit + 1,
    queueWaitMs: job.startedOn.getTime() - job.startAfter.getTime(),
    requestId: requestIdOf(job.data),
  }
}
```

**bunqueue**

```ts
import { UnrecoverableError, type Job } from 'bunqueue/client'
import { requestIdOf, type JobAttempt } from '<job event path>'

/**
 * How long the first attempt waited before it started. A retry's wait isn't known:
 * the job's timestamps then include the earlier attempts and their backoff.
 */
function firstAttemptWaitMs(job: Job, attempt: number): number | undefined {
  if (attempt !== 1 || !job.processedOn) return undefined
  const delay = job.opts.delay ?? 0
  return job.processedOn - job.timestamp - delay
}

/** One bunqueue attempt, in quiet's job fields. */
export function bunqueueAttempt(job: Job, flow: string): JobAttempt {
  const attempt = job.attemptsMade + 1
  return {
    flow,
    queue: job.queueName,
    jobId: String(job.id),
    attempt,
    maxAttempts: Math.max(1, job.opts.attempts ?? 1),
    queueWaitMs: firstAttemptWaitMs(job, attempt),
    requestId: requestIdOf(job.data),
  }
}

/** bunqueue never retries an UnrecoverableError. */
export const isFinalBunqueue = (error: unknown) => error instanceof UnrecoverableError
```

**Cloudflare Queues** (Workers). The queue doesn't tell the Worker its retry limit, so
it lives in the constants file, matching `max_retries` in the wrangler config:

```ts
export const QUEUE_MAX_RETRIES = 3 // the same as max_retries in the wrangler config (3 if not set)
```

```ts
import { QUEUE_MAX_RETRIES } from '<constants path>'
import { requestIdOf, type JobAttempt } from '<job event path>'

/** How long the first attempt waited before it started. A retry's wait includes its delay. */
function firstAttemptWaitMs(message: Message, attempt: number): number | undefined {
  if (attempt !== 1) return undefined
  return Date.now() - message.timestamp.getTime()
}

/** One Cloudflare Queues attempt, in quiet's job fields. */
export function cloudflareAttempt(message: Message, queue: string, flow: string): JobAttempt {
  return {
    flow,
    queue,
    jobId: message.id,
    attempt: message.attempts,
    maxAttempts: QUEUE_MAX_RETRIES + 1,
    queueWaitMs: firstAttemptWaitMs(message, message.attempts),
    requestId: requestIdOf(message.body),
  }
}
```

## Step 3 — Use it
**Enqueue with the request id.** Where a request enqueues a job, add its `requestId` to
the job's data as `request_id`. A job that enqueues another passes its own on.

```ts
// BullMQ and bunqueue
await payouts.add('settle', { dealer_id: dealer.id, request_id: c.get('requestId') })
// pg-boss
await boss.send('payouts', { dealer_id: dealer.id, request_id: c.get('requestId') })
// Cloudflare Queues
await c.env.PAYOUTS.send({ dealer_id: dealer.id, request_id: c.get('requestId') })
```

If the job's data is checked against a schema, add `request_id` to it as an optional
string. Nothing else in the job's data changes.

**Run each attempt through `runJob`.** In each worker, wrap the existing processor's body;
the processor gets `log` and passes it to services, as controllers do:

```ts
// BullMQ (bunqueue is the same, with bunqueueAttempt and isFinalBunqueue)
new Worker('payouts', (job) =>
  runJob(bullmqAttempt(job, 'settle_dealer_payout'), (log) => settlePayout(log, job.data), isFinalBullmq),
  { connection },
)

// pg-boss: includeMetadata gives the attempt count and timings
await boss.work('payouts', { includeMetadata: true }, ([job]) =>
  runJob(pgBossAttempt(job, 'settle_dealer_payout'), (log) => settlePayout(log, job.data)),
)
```

```ts
// Cloudflare Queues: the Worker's queue handler, next to `fetch`. Each message is acked
// or retried on its own, so one failure doesn't retry the whole batch.
export default {
  fetch: app.fetch,
  async queue(batch: MessageBatch<PayoutJob>) {
    for (const message of batch.messages) {
      try {
        await runJob(cloudflareAttempt(message, batch.queue, 'settle_dealer_payout'), (log) => settlePayout(log, message.body))
        message.ack()
      } catch {
        message.retry()
      }
    }
  },
}
```

- One worker handling several job names picks the flow by name:
  `bullmqAttempt(job, job.name === 'settle' ? 'settle_dealer_payout' : 'send_receipt_email')`.
- pg-boss with `batchSize` above 1: run each job of the batch through `runJob`
  separately, so each attempt gets its own line.
- Add breadcrumbs in the processor and services with `log.add`, following the Entities
  section of `docs/logging.md`. Handled errors use `log.capture`.

Existing project: remove `completed` / `failed` listeners and processor logs from
Step 1 that only repeat what the line now has. Leave the rest.

## Done when
- A request that enqueues a job prints its line, then the job's line with the same
  `request_id`.
- A job that fails twice then succeeds prints three lines with one `job_id`: attempts
  1 and 2 as `error` with `retry`, attempt 3 as `info` with
  `"sample_reason":"vital_operation_sampled"`.
- A job that fails every attempt prints `final: true` on its last line.
- BullMQ or bunqueue: an `UnrecoverableError` prints `final: true` on attempt 1.
Stop. Show the diff and the lines.
