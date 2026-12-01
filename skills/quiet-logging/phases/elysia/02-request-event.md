# quiet · Elysia · Request event

Follow the style rules and run order in `SKILL.md`. Tested on Elysia 1.4.32, Bun 1.4
and pino 10.

## Goal
Every request produces exactly one line, including errors, 404s and unparsable
bodies. The line says what came in (method, path, route, params, query), read the
moment the request arrives, and how it ended (the status the client got, duration).
The plugin writes it once, after the response is sent. Writing it must never change
the response or crash the process.

Not in this phase: flow names and outgoing ids, business breadcrumbs (`log.add`),
error shape, levels, headers, redaction, sampling, jobs. Log everything at `info`.

## Step 1 — Look first
List (file:line): access-log plugins (logixlysia, `@bogeychan/elysia-logger`…),
per-route "request started/finished" logs, and any `onError` or `onAfterResponse`
hooks that log.
Stop.

## Step 2 — Request event
Three files, plus a test for the status helper.

**Request context plugin.** It reads what came in (method, path, route, params, query)
the moment the request arrives, and makes it available as `client` to every handler and
service, and to the logger:

```ts
import { Elysia } from 'elysia'

type Fields = Record<string, unknown>
type Arrival = { route?: string; params?: Fields; socketIp?: string }

/** The map, or undefined when it has no entries, so empty sections stay off the line. */
function nonEmpty(map: Fields | undefined): Fields | undefined {
  if (!map || Object.keys(map).length === 0) return undefined
  return map
}

/** Everything about the incoming request, read the moment it arrives. */
export function readRequest(request: Request, { route, params }: Arrival = {}) {
  const url = new URL(request.url)
  const query = Object.fromEntries(url.searchParams)
  return {
    method: request.method,
    path: url.pathname,
    route,
    params: nonEmpty(params),
    query: nonEmpty(query),
  }
}

export type Client = ReturnType<typeof readRequest>

/** Makes `client` available to every handler, service and the logger. */
export const requestContext = new Elysia({ name: 'request-context' })
  .derive({ as: 'global' }, ({ request, route, params, server }) => ({
    client: readRequest(request, { route, params, socketIp: server?.requestIP(request)?.address }),
  }))
```

Request id option 3 only (see the Layout): import `clientRequestId` from the request id
plugin and add `client_request_id: clientRequestId(request)` to what `readRequest`
returns. The request event's `write` takes it out next to `method` and `path`, so it
sits beside `request_id` on the line.

**Status helper.** The status the client actually received. A returned `Response`,
including `redirect()`, carries its own status that Elysia does not copy to
`set.status`; in testing a redirect was otherwise logged as 200 instead of 302. When the
status can't be known it stays unknown, and the line leaves it out instead of guessing:

```ts
import { StatusMap } from 'elysia'

type SetStatus = number | keyof typeof StatusMap | undefined

/**
 * The status the client actually received. A returned `Response` (including `redirect()`)
 * carries its own status, which Elysia does not copy to `set.status`.
 * Returns undefined when it can't be known, so the line omits it instead of guessing.
 */
export function responseStatus(setStatus: SetStatus, responseValue?: unknown): number | undefined {
  if (responseValue instanceof Response) return responseValue.status
  if (typeof setStatus === 'number') return setStatus
  if (typeof setStatus === 'string') return StatusMap[setStatus]
  return undefined
}

/** The status an error is answered with: its own `status`, otherwise 500, as Elysia answers any other thrown error. */
export function errorStatus(error: unknown): number {
  if (!error || typeof error !== 'object' || !('status' in error)) return 500
  const status = Number(error.status)
  if (!Number.isInteger(status)) return 500
  return status
}
```

```ts
import { expect, test } from 'bun:test'
import { errorStatus, responseStatus } from '<status path>'

test('a returned Response (or redirect) wins over set.status', () => {
  expect(responseStatus(200, new Response(null, { status: 302 }))).toBe(302)
  expect(responseStatus(200, new Response('x', { status: 207 }))).toBe(207)
})

test('set.status as a number or a name', () => {
  expect(responseStatus(418, 'body')).toBe(418)
  expect(responseStatus('Created')).toBe(201)
})

test('unknown status stays unknown', () => {
  expect(responseStatus(undefined)).toBeUndefined()
})

test("an error's own status, otherwise 500", () => {
  expect(errorStatus(Object.assign(new Error('x'), { status: 402 }))).toBe(402)
  expect(errorStatus(new Error('x'))).toBe(500)
  expect(errorStatus('boom')).toBe(500)
})
```

**Request event plugin.** It builds one `log` per request from `client`, and writes the
line once in `onAfterResponse`. `derive` does not run for unmatched routes or unparsable
bodies, so `onError` writes those lines itself (`writeUnroutedLine`). The plugin's own
fields come last so nothing added later can overwrite them:

```ts
import { Elysia, ValidationError } from 'elysia'
import { REQUEST_ID_HEADER } from '<constants path>'
import { errorStatus, responseStatus } from '<status path>'
import { logger } from '<logger path>'
import { requestId } from '<request id path>'
import { readRequest, requestContext, type Client } from '<request context path>'

type Fields = Record<string, unknown>

/**
 * A basic error for the line. The error shape phase replaces this with `errorFields`.
 * A validation error's message holds the submitted body (passwords included), so only
 * what failed is kept.
 */
function errorSummary(error: unknown) {
  if (error instanceof ValidationError) return { name: 'ValidationError', message: `invalid ${error.type}` }
  if (error instanceof Error) return { name: error.name, message: error.message }
  return { message: String(error) }
}

function createLog(id: string, client: Client) {
  const start = performance.now()
  const fields: Fields = {}
  let written = false

  return {
    /** Plugin only: record the error the request failed with. */
    fail(error: unknown) {
      fields.error = errorSummary(error)
    },
    /** Plugin only: write the line, once. */
    write(status: number | undefined) {
      if (written) return
      written = true
      try {
        const duration_ms = Math.round(performance.now() - start)
        const { method, path, ...request } = client
        logger.info({ ...fields, request_id: id, method, path, request, status_code: status, duration_ms })
      } catch {
        // A logging failure must never affect the response or the process.
      }
    },
  }
}

type RequestLog = ReturnType<typeof createLog>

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
  .onError({ as: 'global' }, (ctx) => {
    const log = logOf(ctx)
    if (log) log.fail(ctx.error) // the line is written in onAfterResponse
    else writeUnroutedLine(ctx)
  })
  .onAfterResponse({ as: 'global' }, ({ log, set, responseValue }) => {
    log?.write(responseStatus(set.status, responseValue))
  })
```

The request is read at arrival, never in `write`: `write` runs after the response is
sent, and by then Bun may have released the request. The query is read from the URL,
so a 404 still shows what was asked for.

If the chosen logger isn't pino, change only the `logger.info(...)` call.
Do not wrap `fetch`, clone responses or read bodies.

## Step 3 — Register it
Replace `.use(requestId)` in the entry file with `.use(logging)`, before other plugins;
it brings `requestId` and `requestContext` with it. Sub-apps may also `.use(logging)`
for typing; the plugin names keep it to one line per request.

**Register `logging` before any error handler that returns a response.** Elysia stops
at the first `onError` that returns one: if the app's own handler comes first, this
plugin's `onError` never runs and the line loses its error. Registered first, the line
records the error and the client still gets the app's own error response.

Handlers can read the request from `client`, the same data the line records:

```ts
.get('/orders', ({ client }) => {
  if (client.query?.include === 'items') { … }
  …
})
```

Existing project: remove the access-log plugins and "request started/finished" lines
from Step 1 that only repeat what this line now has (method, path, status, duration).
Leave lines that carry anything else: the breadcrumbs phase moves that into the line.

## Done when
- The status test passes.
- A 200, a redirect, a thrown error, a 404 and an unparsable JSON body each print
  exactly one line with `request_id` and the status the client got (302 for the
  redirect), and the response's `x-request-id` header matches it.
- If the app has its own error handler, a failing request's line still has its `error`.
- A validation failure's line says `invalid body` and contains nothing that was sent.
- `path` has no query string; the query is under `request.query`, and route params
  under `request.params`.
- A 404 line shows its path and query.
- Note any streaming routes (`duration_ms` only covers until the stream starts).
Stop. Show the diff and the lines.
