# quiet · Hono · Levels

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13, Bun 1.4 and
pino 10.

## Goal
Each line's `level` says how the request went, so quiet can show failures first and
nobody has to read the status codes to find them.

The levels are the same in every project:

| Level | Meaning | Examples |
|---|---|---|
| `error` | The request didn't do what was asked | any 4xx or 5xx: 401, 404, 422, 500 |
| `warn` | It worked, but not cleanly | an error was handled with `log.capture`, or it was slow |
| `info` | It worked cleanly | everything else |

A failure is always `error`, even if it was also slow. Noise from expected 4xx (bots
probing for pages, expired tokens) is handled by sampling, not by lowering the level.

Not in this phase: headers, redaction, sampling, jobs, request/response bodies.

## Step 1 — Look first
The levels are not a choice. Check that `SLOW_MS` is in the constants file (the layout
phase added it) and tell the user its value; they can change it there.
Stop.

## Step 2 — Level helper
Add a level file next to the request event file:

```ts
import { SLOW_MS } from '<constants path>'

export type Level = 'info' | 'warn' | 'error'

type LevelInput = { status?: number; durationMs: number; handledError: boolean }

/**
 * How did this request go?
 * - error: it didn't do what was asked (any 4xx or 5xx)
 * - warn:  it worked, but not cleanly (an error was handled, or it was slow)
 * - info:  it worked cleanly
 */
export function levelFor({ status, durationMs, handledError }: LevelInput): Level {
  if (status !== undefined && status >= 400) return 'error'
  if (handledError) return 'warn'
  if (durationMs >= SLOW_MS) return 'warn'
  return 'info'
}
```

And its test, next to it, following the codebase's test naming:

```ts
import { expect, test } from 'bun:test'
import { SLOW_MS } from '<constants path>'
import { levelFor } from '<level path>'

const cases = [
  { status: 200, durationMs: 5, handledError: false, expected: 'info', why: 'clean success' },
  { status: 302, durationMs: 5, handledError: false, expected: 'info', why: 'redirect' },
  { status: 200, durationMs: SLOW_MS, handledError: false, expected: 'warn', why: 'slow (at threshold)' },
  { status: 200, durationMs: 5, handledError: true, expected: 'warn', why: 'handled error' },
  { status: 404, durationMs: 5, handledError: false, expected: 'error', why: 'not found' },
  { status: 422, durationMs: 5, handledError: false, expected: 'error', why: 'validation' },
  { status: 402, durationMs: SLOW_MS * 2, handledError: true, expected: 'error', why: 'failure wins over slow and handled' },
  { status: 500, durationMs: 5, handledError: false, expected: 'error', why: 'server error' },
  { status: undefined, durationMs: 5, handledError: false, expected: 'info', why: 'status unknown' },
] as const

for (const { expected, why, ...input } of cases) {
  test(`${input.status} ${why} → ${expected}`, () => expect(levelFor(input)).toBe(expected))
}
```

## Step 3 — Use it in the request event
The request event file after this phase, in full. Compared with before, it imports
`levelFor`, adds a `handled` flag that `capture` sets, and picks the level in `write`
(`logger[level]` instead of `logger.info`):

```ts
import type { Context } from 'hono'
import { every } from 'hono/combine'
import { createMiddleware } from 'hono/factory'
import { errorFields } from '<errors path>'
import { addFields } from '<fields path>'
import { levelFor } from '<level path>'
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
        const { method, path, ...arrived } = client
        const request = { ...matched, ...arrived }
        logger[level]({ ...fields, request_id: id, method, path, request, status_code: status, duration_ms })
      } catch {
        // A logging failure must never affect the response or the process.
      }
    },
  }
}

type RequestLog = ReturnType<typeof createLog>
export type Log = Pick<RequestLog, 'add' | 'capture'>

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

Keep what earlier phases chose:
- the `flow` middleware and `setFlow` (and `setFlow` in `Log` if the flow phase chose
  option 2);
- `client_request_id` (read in `readRequest`, written next to `request_id`) if the
  request id phase chose option 3.

Edit the existing file to match; don't replace code the user added since.
The request context middleware does not change in this phase.

## Done when
- The level test passes, and each line's level matches the table in the Goal.
- Show one line each for: a success (`info`), a slow success (`warn`), a handled error
  on a successful request (`warn`), an unknown route (`error`), a rejected input
  (`error`) and a thrown error (`error`).
Stop. Show the diff and the lines.
