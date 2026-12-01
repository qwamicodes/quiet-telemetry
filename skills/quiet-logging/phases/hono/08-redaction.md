# quiet · Hono · Redaction

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13, Bun 1.4 and
pino 10.

## Goal
No secret ever reaches the line, wherever it was added: the request's query or
headers, `log.add` data, or error details. The request is read raw when it arrives
(and stays raw in `c.get('client')` for app code); redaction runs once on the whole line, just
before it is written. Any key whose words match `REDACT_KEYS` becomes `"[REDACTED]"`,
at any depth.

quiet also redacts credentials when it receives a line. That is a second line of
defence, not a reason to skip this one.

Not in this phase: sampling, jobs, request/response bodies.

## Step 1 — Look first
List any redaction already configured (pino `redact`, custom scrubbers), file:line.
Stop.

Redact keys are not a choice: this phase sets the standard credentials in Step 2. The
app's own secret names (a PIN, an OTP, a national id number…) are the user's to add to
`REDACT_KEYS` later; do not search the codebase for them.

## Step 2 — Constants
Update `REDACT_KEYS` in the constants file (it is already there from the layout phase):

```ts
// Standard credentials. Add the app's own secret names (pin, otp, national id…) here.
export const REDACT_KEYS = [
  'authorization', 'cookie', 'password', 'passwd', 'token', 'api_key', 'secret',
  'private_key', 'credential', 'credentials', 'card_number', 'cvv',
]
```

## Step 3 — Redaction
Add a redact file next to the request event file (propose the path if the Layout
doesn't list one):

```ts
import { REDACT_KEYS } from '<constants path>'

/** Split a key into lowercase words: "accessToken" → access, token; "x-api-key" → x, api, key. */
const words = (key: string) =>
  key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

const secrets = REDACT_KEYS.map(words)

/** A key is secret when its words contain one of REDACT_KEYS as whole words, in order. */
function isSecret(key: string): boolean {
  const keyWords = words(key)
  return secrets.some((secret) =>
    keyWords.some((_, start) => secret.every((word, i) => keyWords[start + i] === word)),
  )
}

/** Copy a value with every secret key's value replaced by "[REDACTED]", at any depth. */
export function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return '[CIRCULAR]'
  seen.add(value)
  if (Array.isArray(value)) return value.map((item) => redact(item, seen))
  const copy: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (isSecret(key)) copy[key] = '[REDACTED]'
    else copy[key] = redact(item, seen)
  }
  return copy
}
```

Keys match by whole words: `secret` redacts `client_secret` but not `secretary`, and
`token` redacts `refresh_token` (and also `token_count`). Its test, next to it:

```ts
import { expect, test } from 'bun:test'
import { redact } from '<redact path>'

const R = '[REDACTED]'

test('replaces secret keys at any depth', () => {
  expect(redact({ user: { id: 'u1', password: 'p', profile: { api_key: 'k', refresh_token: 't' } } })).toEqual({
    user: { id: 'u1', password: R, profile: { api_key: R, refresh_token: R } },
  })
})

test('matches key variants', () => {
  expect(redact({ accessToken: 'a', 'x-api-key': 'b', Authorization: 'c', client_secret: 'd', 'set-cookie': 'e' })).toEqual({
    accessToken: R, 'x-api-key': R, Authorization: R, client_secret: R, 'set-cookie': R,
  })
})

test('redacts inside arrays and leaves other values alone', () => {
  expect(redact({ list: [{ token: 't' }, { name: 'ok', count: 2 }] })).toEqual({ list: [{ token: R }, { name: 'ok', count: 2 }] })
})

test('survives circular objects', () => {
  const loop: Record<string, unknown> = { id: 'x' }
  loop.self = loop
  expect(redact(loop)).toEqual({ id: 'x', self: '[CIRCULAR]' })
})

test('matches whole words only', () => {
  expect(redact({ secretary: 'Ama', keyboard: 'qwerty', card_type: 'visa', secret_key: 's', card_number: 'n' })).toEqual({
    secretary: 'Ama', keyboard: 'qwerty', card_type: 'visa', secret_key: R, card_number: R,
  })
})
```

## Step 4 — The request event
The request event file after this phase, in full. Compared with before, it imports
`redact` and wraps the whole line in it before writing:

```ts
import type { Context } from 'hono'
import { every } from 'hono/combine'
import { createMiddleware } from 'hono/factory'
import { errorFields } from '<errors path>'
import { addFields } from '<fields path>'
import { levelFor } from '<level path>'
import { redact } from '<redact path>'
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
        logger[level](redact({ ...fields, request_id: id, method, path, request, status_code: status, duration_ms }))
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

Keep what earlier phases chose (the `flow` middleware and `setFlow`, `client_request_id`). Edit the
existing file to match; don't replace code the user added since.

Existing project: keep any existing logger redaction as well; this one covers the
whole line regardless of logger.

## Done when
- The redaction test passes.
- Show one line where the query, `log.add` data and error `details` all hold a
  secret-like key (such as `?token=…`, a `password`, a `secret_key`): every one shows
  `"[REDACTED]"`.
Stop. Show the diff and the lines.
