# quiet · Hono · Scheduled runs

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13 with `Bun.cron`
(Bun 1.4.4), croner 11 (Node 22) and Cron Triggers (Cloudflare Workers, wrangler 4).

## Goal
Every run of a schedule writes one line, like a job attempt: what the run did
(`log.add`), how it ended, and when it ran. A schedule's line uses the job event from
the job event phase:

| Field | What it says |
|---|---|
| `flow` | which schedule (`clean_temp_files`) |
| `queue` | `SCHEDULE_QUEUE`, so quiet groups scheduled runs apart from queue jobs |
| `job_id` | this run: the flow and the time it started |
| `attempt` | always 1: a scheduled run isn't retried |
| `final: true` | on a failed run, since nothing retries it |

This phase covers schedulers without a queue: `Bun.cron`, croner, `Deno.cron` and
Cloudflare Cron Triggers.
Repeatable BullMQ jobs and pg-boss schedules run through their queue's worker, so the
queue workers phase already covers them.

Not in this phase: request/response bodies.

## Step 1 — Look first
Skip this phase if the Layout's jobs answer has no scheduler (`Bun.cron`, croner,
`Deno.cron`, Cron Triggers) or is "none".

List (file:line) every schedule: its pattern, what it calls, and any logging inside it
or around it. Then propose a flow name for each, with the flow phase's naming rules
(`clean_temp_files`, `send_daily_report`).
Stop. The user reviews the names. Add them to the Flows section of `docs/logging.md`
(schedule, pattern, flow).

## Step 2 — Choose
Ask the user to select one:

**Clean runs**: schedules run far less often than requests.
1. **Keep every run**: every run writes its line, so quiet shows when each one ran.
2. **Sample like other lines**: clean runs are kept at `SAMPLE_RATE`; failed and slow
   runs are always kept.

Stop.

## Step 3 — Constants
Add to the constants file:

```ts
export const SCHEDULE_QUEUE = 'schedule' // the `queue` value on scheduled runs' lines
```

## Step 4 — Scheduled run helper
Add a schedule file next to the job event file (propose the path if the Layout doesn't
list one):

```ts
import { SCHEDULE_QUEUE } from '<constants path>'
import { runJob, type JobAttempt, type JobLog } from '<job event path>'

/** One run of a schedule, in quiet's job fields. A schedule doesn't retry, so a failed run is final. */
function scheduledRun(flow: string): JobAttempt {
  const startedAt = new Date().toISOString()
  return {
    flow,
    queue: SCHEDULE_QUEUE,
    jobId: `${flow}:${startedAt}`,
    attempt: 1,
    maxAttempts: 1,
  }
}

/**
 * Do one scheduled run and write its line. The error is not rethrown: the line already
 * has it, nothing retries a scheduled run, and the scheduler would only print it again
 * as a raw stack trace (Bun's docs also say an unhandled rejection can exit the process).
 */
export async function runScheduled(flow: string, work: (log: JobLog) => Promise<unknown>): Promise<void> {
  try {
    await runJob(scheduledRun(flow), (log) => {
      log.keep() // "keep every run" only
      return work(log)
    })
  } catch {
    // Already recorded on the run's line.
  }
}
```

With "sample like other lines", remove the `log.keep()` line.

## Step 5 — Use it
Wrap each schedule's body in `runScheduled`, with its reviewed flow name. The run gets
`log` and passes it to services, as controllers and job processors do:

```ts
// Bun.cron (Bun)
Bun.cron('0 * * * *', () => runScheduled('clean_temp_files', (log) => cleanTempFiles(log)))

// croner (Bun, Node, Deno)
new Cron('0 * * * *', () => runScheduled('clean_temp_files', (log) => cleanTempFiles(log)))

// Deno.cron (Deno; not tested here)
Deno.cron('clean temp files', '0 * * * *', () => runScheduled('clean_temp_files', (log) => cleanTempFiles(log)))

// Cron Triggers (Workers): the Worker's scheduled handler, next to `fetch`.
// One handler serves every cron in the wrangler config: pick the flow by `controller.cron`.
export default {
  fetch: app.fetch,
  async scheduled(controller: ScheduledController) {
    await runScheduled('clean_temp_files', (log) => cleanTempFiles(log))
  },
}
```

- Add breadcrumbs in the run and its services with `log.add`, following the Entities
  section of `docs/logging.md` (`log.add('cleanup', { removed: 3 })`). Handled errors use
  `log.capture`.
- A run that enqueues a job passes no `request_id`: there is no request.
- `Bun.cron` with a module path (an OS-level schedule) runs the module's `scheduled`
  handler in a new process; call `runScheduled` there the same way (not tested here:
  verify a line is written before the process exits).
- Workers: test a trigger locally with `wrangler dev --test-scheduled`, then
  `curl "http://localhost:8787/__scheduled?cron=0+*+*+*+*"`.

Existing project: remove logs inside or around the schedules from Step 1 that only
repeat what the line now has ("cleanup started", "cleanup done in 12ms"). Leave the rest.

## Done when
- A clean run prints one line with its `flow`, `"queue":"schedule"`, a `job_id` and
  (with "keep every run") `"sample_reason":"vital_operation_sampled"`.
- A run that throws prints one `error` line with the error and `final: true`, and the
  next run still happens.
- No raw stack trace from the scheduler appears for a failed run.
Stop. Show the diff and the lines.
