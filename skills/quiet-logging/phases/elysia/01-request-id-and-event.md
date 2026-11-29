# quiet · Elysia · Request id and request event

Follow the style rules and run order in `SKILL.md`. Tested on Elysia 1.4.32, Bun 1.4
and pino 10.

## Goal
Every request gets one id and produces exactly one line, including errors, 404s and
unparsable bodies. The line says what came in (method, path, route, params, query),
read the moment the request arrives, and how it ended (status, duration). App code
adds to it with `log.add`; the plugin writes it once when the response is sent.
Writing it must never change the response or crash the process.

Not in this phase: flow names and outgoing ids, business breadcrumbs, levels and
error shape, headers, redaction, sampling, jobs. Log everything at `info`.

## Step 1 — Look first
List (file:line): any existing request-id plugin, access-log plugins, per-route
"request started/finished" logs, and anything that reads or sets `x-request-id`.
If a request-id plugin already exists and does what Step 2 does, keep it and make
the request event read the id from it.
Stop.

## Step 2 — Request id
Ask the user to select one:

1. **Server only**: every request gets a new id. Client-sent ids are ignored.
2. **Accept client id**: use the client's `x-request-id` if it is valid, otherwise
   generate one. Client and server logs share one id.
3. **Keep both**: always generate the server id, and log a valid client id separately
   as `client_request_id`. Clients can't reuse another request's id.

Stop. Write only the selected option.

Add to the constants file (options 2 and 3 only):

```ts
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/ // blocks oversized or unsafe ids
```

Request id plugin:

```ts
import { Elysia } from 'elysia'
import { REQUEST_ID_HEADER, REQUEST_ID_PATTERN } from '<constants path>'

// Options 2 and 3 only
export const clientRequestId = (request: Request) => {
  const id = request.headers.get(REQUEST_ID_HEADER)
  return id && REQUEST_ID_PATTERN.test(id) ? id : undefined
}

export const requestId = new Elysia({ name: 'request-id' })
  .onRequest(({ request, set }) => {
    set.headers[REQUEST_ID_HEADER] = crypto.randomUUID()                            // options 1 and 3
    // set.headers[REQUEST_ID_HEADER] = clientRequestId(request) ?? crypto.randomUUID() // option 2
  })
  .derive({ as: 'global' }, ({ set }) => ({
    requestId: set.headers[REQUEST_ID_HEADER] as string,
  }))
```

Option 3 only: in the request context's `readRequest`, add
`client_request_id: clientRequestId(request)` to what it returns, and in the request
event's `write`, take it out next to `method` and `path` so it sits beside `request_id`.

## Step 3 — Request event
Four files, plus a test for each helper.

**Request context plugin.** It reads what came in (method, path, route, params, query)
the moment the request arrives, and makes it available as `client` to every handler and
service, and to the logger:

```ts
import { Elysia } from 'elysia'

type Fields = Record<string, unknown>
type Arrival = { route?: string; params?: Fields; socketIp?: string }

/** Everything about the incoming request, read the moment it arrives. */
export function readRequest(request: Request, { route, params }: Arrival = {}) {
  const url = new URL(request.url)
  const query = Object.fromEntries(url.searchParams)
  return {
    method: request.method,
    path: url.pathname,
    route,
    params: params && Object.keys(params).length ? params : undefined,
    query: Object.keys(query).length ? query : undefined,
  }
}

export type Client = ReturnType<typeof readRequest>

/** Makes `client` available to every handler, service and the logger. */
export const requestContext = new Elysia({ name: 'request-context' })
  .derive({ as: 'global' }, ({ request, route, params, server }) => ({
    client: readRequest(request, { route, params, socketIp: server?.requestIP(request)?.address }),
  }))
```

**Fields helper.** What `log.add` does: merge into an entity at any depth, turn Dates,
Maps, Sets, BigInts and Errors into plain JSON, drop `undefined`, survive circular data,
and refuse the keys the plugin owns:

```ts
type Fields = Record<string, unknown>

/** Keys the plugin owns. `log.add` can't overwrite them: flow comes from the route, errors from `capture`. */
const RESERVED = new Set([
  'timestamp', 'level', 'service', 'env', 'version', 'commit_sha',
  'request_id', 'client_request_id', 'method', 'path', 'request', 'status_code', 'duration_ms',
  'flow', 'error',
])

const isPlainObject = (value: unknown): value is Fields =>
  Object.prototype.toString.call(value) === '[object Object]'

/** Make a value safe for a JSON line: drop undefined, turn Dates, Maps, Sets, BigInts and Errors into plain JSON. */
function clean(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'bigint') return value.toString()
  if (!value || typeof value !== 'object') return value
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Error) return { name: value.name, message: value.message }
  if (seen.has(value)) return '[CIRCULAR]'
  seen.add(value)
  if (value instanceof Map) return clean(Object.fromEntries(value), seen)
  if (value instanceof Set || Array.isArray(value)) return [...value].map((item) => clean(item, seen))
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, clean(item, seen)]),
  )
}

/** Merge `next` into `current`: objects merge key by key, at any depth; anything else replaces. */
function merge(current: unknown, next: unknown): unknown {
  if (!isPlainObject(current) || !isPlainObject(next)) return next
  const merged: Fields = { ...current }
  for (const [key, value] of Object.entries(next)) merged[key] = merge(current[key], value)
  return merged
}

/**
 * Add `data` under `entity` on the line. A second add for the same entity merges into it.
 * Returns false, and changes nothing, when the entity is empty or reserved, or data is undefined.
 */
export function addFields(fields: Fields, entity: string, data: unknown): boolean {
  const key = entity.trim()
  if (!key || RESERVED.has(key) || data === undefined) return false
  fields[key] = merge(fields[key], clean(data))
  return true
}
```

```ts
import { expect, test } from 'bun:test'
import { addFields } from '<fields path>'

test('a second add merges into the entity, at any depth', () => {
  const fields: Record<string, unknown> = {}
  addFields(fields, 'payment', { provider: 'paystack', attempt: { n: 1 } })
  addFields(fields, 'payment', { status: 'success', attempt: { at: 'now' } })
  expect(fields).toEqual({ payment: { provider: 'paystack', status: 'success', attempt: { n: 1, at: 'now' } } })
})

test('arrays and plain values replace instead of merging', () => {
  const fields: Record<string, unknown> = {}
  addFields(fields, 'cart', { ids: ['a', 'b'] })
  addFields(fields, 'cart', { ids: ['c'] })
  addFields(fields, 'cache', 'miss')
  addFields(fields, 'cache', 'hit')
  expect(fields).toEqual({ cart: { ids: ['c'] }, cache: 'hit' })
})

test('values become plain JSON and undefined is dropped', () => {
  const fields: Record<string, unknown> = {}
  addFields(fields, 'order', {
    at: new Date('2026-11-29T00:00:00Z'), fees: new Map([['momo', 50n]]), tags: new Set(['a']), note: undefined,
    failure: new Error('x'),
  })
  expect(fields).toEqual({ order: { at: '2026-11-29T00:00:00.000Z', fees: { momo: '50' }, tags: ['a'], failure: { name: 'Error', message: 'x' } } })
})

test('survives circular data', () => {
  const loop: Record<string, unknown> = { id: 'l' }
  loop.self = loop
  const fields: Record<string, unknown> = {}
  addFields(fields, 'loop', loop)
  expect(fields).toEqual({ loop: { id: 'l', self: '[CIRCULAR]' } })
})

test('refuses reserved or empty entities and undefined data', () => {
  const fields: Record<string, unknown> = {}
  expect(addFields(fields, 'status_code', 1)).toBe(false)
  expect(addFields(fields, 'flow', 'x')).toBe(false)
  expect(addFields(fields, 'error', {})).toBe(false)
  expect(addFields(fields, '  ', {})).toBe(false)
  expect(addFields(fields, 'cart', undefined)).toBe(false)
  expect(fields).toEqual({})
})
```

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
  const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : Number.NaN
  return Number.isInteger(status) ? status : 500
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
fields come last so app code can't overwrite them:

```ts
import { Elysia } from 'elysia'
import { REQUEST_ID_HEADER } from '<constants path>'
import { addFields } from '<fields path>'
import { errorStatus, responseStatus } from '<status path>'
import { logger } from '<logger path>'
import { requestId } from '<request id path>'
import { readRequest, requestContext, type Client } from '<request context path>'

type Fields = Record<string, unknown>

/** A basic error for the line. The levels phase replaces this with `errorFields`. */
const errorSummary = (error: unknown) =>
  error instanceof Error ? { name: error.name, message: error.message } : { message: String(error) }

function createLog(id: string, client: Client) {
  const start = performance.now()
  const fields: Fields = {}
  let written = false

  return {
    /** Add to an entity on this request's line; a second add merges into it. */
    add(entity: string, data: unknown) {
      return addFields(fields, entity, data)
    },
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
export type Log = Pick<RequestLog, 'add'>

/** The request's log, if `derive` ran for it. */
const logOf = (ctx: object): RequestLog | undefined => ('log' in ctx ? (ctx.log as RequestLog) : undefined)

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

**Register `logging` before any error handler that returns a response.** Elysia stops
at the first `onError` that returns one: if the app's own handler comes first, this
plugin's `onError` never runs and the line loses its error. Registered first, the line
records the error and the client still gets the app's own error response.

If the chosen logger isn't pino, change only the `logger.info(...)` call.
`.use(logging)` once in the entry file, before other plugins; it brings `requestId` and
`requestContext` with it. Sub-apps may also `.use(logging)` for typing; the plugin names
keep it to one line per request. Do not wrap `fetch`, clone responses or read bodies.

## Step 4 — Use it
Controllers add to the line with `log.add(entity, data)`, and can read the request
from `client`:

```ts
.get('/:id', ({ params, client, log }) => {
  log.add('order', { id: params.id })
  if (client.query?.include === 'items') { … }   // the same data the line records
  …
})
```

New project: add to one route as the example.
Existing project: remove only the access-log lines from Step 1 that this replaces,
and move their fields into `log.add` calls in those handlers. Keep all other logs.

## Done when
- The fields and status tests pass.
- A 200, a redirect, a thrown error, a 404 and an unparsable JSON body each print
  exactly one line with `request_id` and the status the client got (302 for the
  redirect), and the response's `x-request-id` header matches it.
- If the app has its own error handler, a failing request's line still has its `error`.
- Send a request with `x-request-id: web-abc123` and one with `x-request-id: bad id`.
  Both lines follow the selected option.
- `path` has no query string; the query is under `request.query`, and route params
  under `request.params`.
- A 404 line shows its path and query.
- Note any streaming routes (`duration_ms` only covers until the stream starts).
Stop. Show the diff and the lines.
