# quiet · Hono · Tail sampling

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13, Bun 1.4 and
pino 10.

## Goal
Busy apps write fewer lines without losing the ones that matter. The decision is made
when the request ends (tail sampling), once its status, duration and errors are known:

| Line | Kept | `sample_reason` |
|---|---|---|
| Failed (any 4xx or 5xx) or has an error, including one handled with `log.capture` | always | `error` |
| Slow (`duration_ms` ≥ `SLOW_MS`) | always | `slow_request` |
| A vital operation (the route's `keep()`, or `log.keep()`) | always | `vital_operation_sampled` |
| A clean, ordinary success | at `SAMPLE_RATE` | `sampled`, with `sample_rate` |
| No route matched (bots probing `/wp-admin`, `/.env`) | always, or at its own rate | `error`, or `sampled` with `sample_rate` |

A line that isn't kept is not written (`dropped`). Every written line says why it was
kept in `sample_reason`, which quiet shows with the line.

A `sampled` line also carries `sample_rate`: the share it was kept at (`0.1` keeps 10%).
quiet counts it as 1 ÷ `sample_rate` lines, so request counts and error rates stay true
however many lines are dropped.

Dropped lines are gone: quiet can't show, search or count them. Only clean successes
(and, if chosen, unmatched routes) can be dropped, so anything worth investigating is
always there.

Not in this phase: jobs, request/response bodies.

## Step 1 — Look first
List (file:line):
- any sampling already in place (a sample rate, a "skip logging" flag, log filters);
- the busiest routes, if the codebase or its docs show them (health checks, polling,
  webhooks);
- the flows from the Flows section of `docs/logging.md`.
Stop.

## Step 2 — Choose
Ask the user to select one for each:

**Clean successes**: what share of ordinary, clean successes to keep.
100% (keep every line: sampling is off) · 50% · 25% · 10% · 5% · 1%

**No route matched**: these are 404s from scanners and bots, often most of an
internet-facing app's errors.
1. **Keep all**: they stay errors like any other 404. quiet can mute them in the
   stream (still stored, hidden from view).
2. **Keep a share**: write them at their own rate (the user picks the %). A 404 thrown
   by a matched route, such as an order that doesn't exist, is still always kept.

**Always kept**: operations that must never be sampled away, even when clean.
1. **None**: only failures and slow requests are always kept.
2. **`keep()` and `log.keep()`**: a route gets the `keep()` middleware, next to its
   `flow()`, when it always matters (a refund, an admin change). A handler calls
   `log.keep()` when it only knows while running (a payment above a set amount).

Stop.

## Step 3 — Constants
Update `SAMPLE_RATE` (it is already there from the layout phase), and add
`UNMATCHED_SAMPLE_RATE` if "keep a share" was selected:

```ts
export const SAMPLE_RATE = 0.1            // share of clean successes kept, 1 = every line
export const UNMATCHED_SAMPLE_RATE = 0.05 // "keep a share" only
```

## Step 4 — Sampling helper
Add a sampling file next to the request event file (propose the path if the Layout
doesn't list one):

```ts
import { SAMPLE_RATE, SLOW_MS, UNMATCHED_SAMPLE_RATE } from '<constants path>'

export type SampleReason = 'error' | 'slow_request' | 'vital_operation_sampled' | 'sampled' | 'dropped'

type SampleInput = {
  status?: number
  durationMs: number
  /** The line has an error: the request failed, or an error was captured. */
  hasError: boolean
  /** No route matched: scanners and bots probing for pages (`/wp-admin`, `/.env`). */
  unmatched: boolean
  /** Kept on purpose: the route's `keep()`, or `log.keep()`. */
  forced: boolean
}

/** Keep a line at this rate: `sampled`, or `dropped`. */
function draw(random: () => number, rate: number): SampleReason {
  if (random() < rate) return 'sampled'
  return 'dropped'
}

/**
 * Write this line, and why? Decided when the request ends (tail sampling), so every
 * failure, slow request and vital operation is kept, and only ordinary clean
 * successes are thinned out. `dropped` means the line is not written.
 */
export function evaluateSampling(
  { status, durationMs, hasError, unmatched, forced }: SampleInput,
  random: () => number = Math.random,
): SampleReason {
  if (unmatched) return draw(random, UNMATCHED_SAMPLE_RATE)
  if (hasError || (status !== undefined && status >= 400)) return 'error'
  if (durationMs >= SLOW_MS) return 'slow_request'
  if (forced) return 'vital_operation_sampled'
  return draw(random, SAMPLE_RATE)
}

/** The share a `sampled` line was kept at, written as its `sample_rate`; other lines were never drawn. */
export function sampleRateFor(reason: SampleReason, unmatched: boolean): number | undefined {
  if (reason !== 'sampled') return undefined
  return unmatched ? UNMATCHED_SAMPLE_RATE : SAMPLE_RATE
}
```

Keep only what was selected: with "keep all" unmatched routes, remove `unmatched` and
its line (they then reach the `error` rule), and `sampleRateFor` returns `SAMPLE_RATE`
for every `sampled` line; with "none" always kept, remove `forced` and its line.

Its test, next to it. `random` is passed in so the test controls the draw:

```ts
import { expect, test } from 'bun:test'
import { SAMPLE_RATE, SLOW_MS, UNMATCHED_SAMPLE_RATE } from '<constants path>'
import { evaluateSampling, sampleRateFor } from '<sampling path>'

const clean = { status: 200, durationMs: 5, hasError: false, unmatched: false, forced: false }
const lucky = () => 0           // a draw that is always kept
const unlucky = () => 0.999999  // a draw that is kept only at 100%

test('failures are always kept', () => {
  expect(evaluateSampling({ ...clean, status: 500 }, unlucky)).toBe('error')
  expect(evaluateSampling({ ...clean, status: 404 }, unlucky)).toBe('error')
  expect(evaluateSampling({ ...clean, hasError: true }, unlucky)).toBe('error')
})

test('slow requests are always kept', () => {
  expect(evaluateSampling({ ...clean, durationMs: SLOW_MS }, unlucky)).toBe('slow_request')
})

test('vital operations are always kept', () => {
  expect(evaluateSampling({ ...clean, forced: true }, unlucky)).toBe('vital_operation_sampled')
})

test('a clean success is kept at SAMPLE_RATE', () => {
  expect(evaluateSampling(clean, lucky)).toBe('sampled')
})

test.if(SAMPLE_RATE < 1)('a clean success can be dropped', () => {
  expect(evaluateSampling(clean, unlucky)).toBe('dropped')
})

// Unmatched routes at their own rate (option 2 only)
test('an unmatched route is kept at UNMATCHED_SAMPLE_RATE', () => {
  expect(evaluateSampling({ ...clean, status: 404, unmatched: true }, lucky)).toBe('sampled')
})
test.if(UNMATCHED_SAMPLE_RATE < 1)('an unmatched route can be dropped', () => {
  expect(evaluateSampling({ ...clean, status: 404, unmatched: true }, unlucky)).toBe('dropped')
})

test('a sampled line carries the rate it was kept at', () => {
  expect(sampleRateFor('sampled', false)).toBe(SAMPLE_RATE)
  expect(sampleRateFor('sampled', true)).toBe(UNMATCHED_SAMPLE_RATE)
  expect(sampleRateFor('error', false)).toBeUndefined()
})
```

## Step 5 — Use it in the request event
The request event file after this phase, in full. Compared with before, it imports
`evaluateSampling`, adds `keep` with a `kept` flag and a `keep()` route middleware next to
`flow()`, and in `write` decides whether to write the line, adding `sample_reason` to it (and `sample_rate` to a drawn line):

```ts
import type { Context } from 'hono'
import { every } from 'hono/combine'
import { createMiddleware } from 'hono/factory'
import { errorFields } from '<errors path>'
import { addFields } from '<fields path>'
import { levelFor } from '<level path>'
import { redact } from '<redact path>'
import { evaluateSampling, sampleRateFor } from '<sampling path>'
import { logger } from '<logger path>'
import { requestId, type RequestIdEnv } from '<request id path>'
import { matchedRoute, requestContext, type Client, type RequestContextEnv } from '<request context path>'

type Fields = Record<string, unknown>
type Matched = ReturnType<typeof matchedRoute>

function createLog(id: string, client: Client) {
  const start = performance.now()
  const fields: Fields = {}
  let written = false
  let handled = false
  let kept = false

  return {
    /** Add to an entity on this request's line; a second add merges into it. */
    add(entity: string, data: unknown) {
      return addFields(fields, entity, data)
    },
    /** Record an error you handled; the request can still succeed. */
    capture(error: unknown) {
      fields.error = errorFields(error)
      handled = true
    },
    /** Always keep this line, whatever the sample rate (from the route's `keep` middleware, or in a handler). */
    keep() {
      kept = true
    },
    /** Middleware only: name the flow (from the route's `flow` middleware). */
    setFlow(name: string) {
      fields.flow = name
    },
    /** Middleware only: record the error the request failed with. */
    fail(error: unknown) {
      fields.error = errorFields(error)
    },
    /** Middleware only: write the line, once. */
    write(status: number, matched: Matched) {
      if (written) return
      written = true
      try {
        const duration_ms = Math.round(performance.now() - start)
        const level = levelFor({ status, durationMs: duration_ms, handledError: handled })
        const unmatched = status === 404 && matched.route === undefined
        const sample_reason = evaluateSampling({
          status,
          durationMs: duration_ms,
          hasError: 'error' in fields,
          unmatched,
          forced: kept,
        })
        if (sample_reason === 'dropped') return
        const sample_rate = sampleRateFor(sample_reason, unmatched)
        const { method, path, ...arrived } = client
        const request = { ...matched, ...arrived }
        logger[level](redact({ ...fields, request_id: id, method, path, request, status_code: status, duration_ms, sample_reason, sample_rate }))
      } catch {
        // A logging failure must never affect the response or the process.
      }
    },
  }
}

type RequestLog = ReturnType<typeof createLog>
export type Log = Pick<RequestLog, 'add' | 'capture' | 'keep'>

export type LoggingEnv = RequestIdEnv & RequestContextEnv & { Variables: { log: RequestLog } }

/** One line per request, written once the response is ready, whatever happened. */
export const requestEvent = createMiddleware<LoggingEnv>(async (c, next) => {
  const log = createLog(c.get('requestId'), c.get('client'))
  c.set('log', log)
  try {
    await next()
  } catch (error) {
    // Only a thrown non-Error gets here: Hono answers every Error itself. The runtime answers 500.
    log.fail(error)
    log.write(500, matchedRoute(c))
    throw error
  }
  if (c.error) log.fail(c.error)
  log.write(c.res.status, matchedRoute(c))
})

/** Request id, request context and the request event, in that order. */
export const logging = every(requestId, requestContext, requestEvent)

/** Names the route's flow. Put it first in the route, before validators, so a failed validation still has it. */
export function flow(name: string) {
  return createMiddleware<LoggingEnv>(async (c, next) => {
    c.get('log').setFlow(name)
    await next()
  })
}

/** Always keeps the route's lines, whatever the sample rate. Put it next to `flow`. */
export function keep() {
  return createMiddleware<LoggingEnv>(async (c, next) => {
    c.get('log').keep()
    await next()
  })
}

/**
 * A validator hook that records why the input was rejected. The validator still sends
 * its own 400: `zValidator('json', schema, recordInvalid)`.
 */
export function recordInvalid(result: { success: boolean; error?: unknown }, c: Context) {
  if (result.success) return
  const log: Log = c.get('log')
  log.capture(result.error)
}
```

The decision runs after `levelFor` and before `redact`, so a dropped line costs no
redaction work. Unmatched routes are told apart by `matchedRoute`: it returns no route
when only `app.use(logging)` matched, so a 404 thrown by a handler is never treated as
noise.

Put `keep()` after `flow()` and before validators, so a route marked with it is kept
even when its input is rejected (as an `error`).

Keep what earlier phases chose (`setFlow`, `client_request_id`). If the flow phase chose
"in the handler" there is no `flow` middleware: add `keep` on its own. Edit the existing
file to match; don't replace code the user added since. With "none" always kept, leave
out `keep`, the `kept` flag and the `keep()` middleware, and pass `forced: false`.

## Step 6 — Use it in the routes
"`keep()` and `log.keep()`" only. List the routes to give `keep()` and the
handlers that should call `log.keep()`, each with why.
Stop. The user confirms the list.

Then add them. A route that always matters:

```ts
payments.post('/refunds', flow('refund_payment'), keep(), zValidator('json', refundSchema, recordInvalid), (c) => {
  …
})
```

A handler that only knows while running:

```ts
payments.post('/', flow('create_payment'), async (c) => {
  const log = c.get('log')
  const payment = await charge(log, await c.req.json())
  if (payment.amount_minor >= LARGE_PAYMENT_MINOR) log.keep() // the threshold lives in the constants file
  return c.json(payment)
})
```

Record the choices in a **Sampling** section in `docs/logging.md`: the rates, how
unmatched routes are handled, and the routes and handlers that keep their lines.

## Done when
- The sampling test passes.
- Send 200 requests to a clean route: about `SAMPLE_RATE` of them print a line, each
  with `"sample_reason":"sampled"` and `"sample_rate"` set to `SAMPLE_RATE`.
- A failing request, a handled error and (if selected) a `keep()` route and a
  `log.keep()` handler print a line every time, with `error` or
  `vital_operation_sampled`. A `keep()` route whose input is rejected prints as `error`.
- "Keep a share" only: 200 requests to an unknown path print about
  `UNMATCHED_SAMPLE_RATE` of them; a 404 thrown by a handler prints every time.
Stop. Show the diff, the counts and one line of each kind.
