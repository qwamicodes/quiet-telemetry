# quiet · Elysia · Redaction

Follow the style rules and run order in `SKILL.md`. Tested on Elysia 1.4.32, Bun 1.4
and pino 10.

## Goal
No secret ever reaches the line, wherever it was added: the request's query or
headers, `log.add` data, or error details. The request is read raw when it arrives
(and stays raw in `client` for app code); redaction runs once on the whole line, just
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
import { Elysia } from 'elysia'
import { REQUEST_ID_HEADER } from '<constants path>'
import { errorFields } from '<errors path>'
import { addFields } from '<fields path>'
import { levelFor } from '<level path>'
import { redact } from '<redact path>'
import { errorStatus, responseStatus } from '<status path>'
import { logger } from '<logger path>'
import { requestId } from '<request id path>'
import { readRequest, requestContext, type Client } from '<request context path>'

type Fields = Record<string, unknown>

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
    /** Plugin only: name the flow (from the route's `flow` option). */
    setFlow(name: string) {
      fields.flow = name
    },
    /** Plugin only: record the error the request failed with. */
    fail(error: unknown) {
      fields.error = errorFields(error)
    },
    /** Plugin only: write the line, once. */
    write(status: number | undefined) {
      if (written) return
      written = true
      try {
        const duration_ms = Math.round(performance.now() - start)
        const level = levelFor({ status, durationMs: duration_ms, handledError: handled })
        const { method, path, ...request } = client
        logger[level](redact({ ...fields, request_id: id, method, path, request, status_code: status, duration_ms }))
      } catch {
        // A logging failure must never affect the response or the process.
      }
    },
  }
}

type RequestLog = ReturnType<typeof createLog>
export type Log = Pick<RequestLog, 'add' | 'capture'>

/** The request's log, if `derive` ran for it. */
function logOf(ctx: object): RequestLog | undefined {
  if (!('log' in ctx)) return undefined
  return ctx.log as RequestLog
}

/** What `writeUnroutedLine` needs from Elysia's error context. */
type UnroutedContext = {
  request: Request
  error: unknown
  set: { headers: Record<string, unknown> }
  server: { requestIP(request: Request): { address: string } | null } | null
}

/** `derive` never ran (unmatched route, unparsable body): read the request and write its line now. */
function writeUnroutedLine({ request, error, set, server }: UnroutedContext) {
  const client = readRequest(request, { socketIp: server?.requestIP(request)?.address })
  const log = createLog(String(set.headers[REQUEST_ID_HEADER]), client)
  log.fail(error)
  log.write(errorStatus(error))
}

export const logging = new Elysia({ name: 'logging' })
  .use(requestId)
  .use(requestContext)
  .derive({ as: 'global' }, ({ requestId, client }) => ({ log: createLog(requestId, client) }))
  .macro({
    flow: (name: string) => ({
      transform({ log }) {
        log.setFlow(name)
      },
    }),
  })
  .onError({ as: 'global' }, (ctx) => {
    const log = logOf(ctx)
    if (log) log.fail(ctx.error) // the line is written in onAfterResponse
    else writeUnroutedLine(ctx)
  })
  .onAfterResponse({ as: 'global' }, ({ log, set, responseValue }) => {
    log?.write(responseStatus(set.status, responseValue))
  })
```

Keep what earlier phases chose (the `flow` macro and `setFlow`, `client_request_id`). Edit the
existing file to match; don't replace code the user added since.

Existing project: keep any existing logger redaction as well; this one covers the
whole line regardless of logger.

## Done when
- The redaction test passes.
- Show one line where the query, `log.add` data and error `details` all hold a
  secret-like key (such as `?token=…`, a `password`, a `secret_key`): every one shows
  `"[REDACTED]"`.
Stop. Show the diff and the lines.
