# quiet · Hono · Request event

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13, Bun 1.4 and
pino 10.

## Goal
Every request produces exactly one line, including errors, redirects and unknown
routes. The line says what came in (method, path, query), the route and its params,
and how it ended (the status the client got, duration). The middleware writes it once,
when the response is ready. Writing it must never change the response or crash the
process.

Hono gives two things for free: `c.res.status` is the status the client gets
(redirects and `onError` responses included), and `c.error` holds any error a handler
threw, after the app's `onError` has answered it. Hono only knows the route and its
params once the handler has run, so those are read after `next()`.

Not in this phase: flow names and outgoing ids, business breadcrumbs (`log.add`),
error shape, levels, headers, redaction, sampling, jobs. Log everything at `info`.

## Step 1 — Look first
List (file:line): access-log middleware (`hono/logger`, `@logtape/hono`…),
per-route "request started/finished" logs, and `onError` / `notFound` handlers that log.
Stop.

## Step 2 — Request event
Two files, plus a test.

**Request context middleware.** It reads what came in the moment the request arrives,
and makes it available as `c.get('client')` to every handler and service, and to the
logger. `matchedRoute` reads the route and params once the handler has run:

```ts
import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { routePath } from 'hono/route'

type Fields = Record<string, unknown>

/** The route `app.use(logging)` itself is mounted on: matching only it means no route matched. */
const LOGGING_ROUTE = '/*'

function queryOf(url: URL): Fields | undefined {
  const query = Object.fromEntries(url.searchParams)
  if (Object.keys(query).length === 0) return undefined
  return query
}

/** What came in, read the moment the request arrives. */
export function readRequest(request: Request) {
  const url = new URL(request.url)
  return { method: request.method, path: url.pathname, query: queryOf(url) }
}

export type Client = ReturnType<typeof readRequest>

/** The route that matched and its params. Hono knows them once the handler has run. */
export function matchedRoute(c: Context): { route?: string; params?: Record<string, string> } {
  const route = routePath(c)
  if (route === LOGGING_ROUTE) return {}
  const params = c.req.param()
  if (Object.keys(params).length === 0) return { route }
  return { route, params }
}

export type RequestContextEnv = { Variables: { client: Client } }

/** Makes `client` available to every handler and service, and to the logger. */
export const requestContext = createMiddleware<RequestContextEnv>(async (c, next) => {
  c.set('client', readRequest(c.req.raw))
  await next()
})
```

Request id option 3 only (see the Layout): import `clientRequestId` from the request id
middleware and add `client_request_id: clientRequestId(request)` to what `readRequest`
returns. The request event's `write` takes it out next to `method` and `path`, so it
sits beside `request_id` on the line.

**Request event middleware.** It builds one `log` per request from `client`, and writes
the line once, after `next()`. The middleware's own fields come last so nothing added
later can overwrite them. `logging` combines the three middlewares in order:

```ts
import { every } from 'hono/combine'
import { createMiddleware } from 'hono/factory'
import { logger } from '<logger path>'
import { requestId, type RequestIdEnv } from '<request id path>'
import { matchedRoute, requestContext, type Client, type RequestContextEnv } from '<request context path>'

type Fields = Record<string, unknown>
type Matched = ReturnType<typeof matchedRoute>

/** A basic error for the line. The error shape phase replaces this with `errorFields`. */
function errorSummary(error: unknown) {
  if (error instanceof Error) return { name: error.name, message: error.message }
  return { message: String(error) }
}

function createLog(id: string, client: Client) {
  const start = performance.now()
  const fields: Fields = {}
  let written = false

  return {
    /** Middleware only: record the error the request failed with. */
    fail(error: unknown) {
      fields.error = errorSummary(error)
    },
    /** Middleware only: write the line, once. */
    write(status: number, matched: Matched) {
      if (written) return
      written = true
      try {
        const duration_ms = Math.round(performance.now() - start)
        const { method, path, ...arrived } = client
        const request = { ...matched, ...arrived }
        logger.info({ ...fields, request_id: id, method, path, request, status_code: status, duration_ms })
      } catch {
        // A logging failure must never affect the response or the process.
      }
    },
  }
}

type RequestLog = ReturnType<typeof createLog>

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
```

The request is read when it arrives: by the time the line is written, the runtime may
have released it. If the chosen logger isn't pino, change only the `logger.info(...)`
call. Do not read bodies or clone responses.

Its test, next to it:

```ts
import { afterEach, expect, spyOn, test } from 'bun:test'
import { Hono } from 'hono'
import { logger } from '<logger path>'
import { logging, type LoggingEnv } from '<request event path>'

// Every line the middleware writes, at any level. Later phases add levels and sampling:
// a draw of 0 keeps every line, so this test holds through them.
const lines: Record<string, any>[] = []
for (const level of ['info', 'warn', 'error'] as const) {
  spyOn(logger, level).mockImplementation(((line: Record<string, any>) => { lines.push(line) }) as never)
}
spyOn(Math, 'random').mockReturnValue(0)
afterEach(() => { lines.length = 0 })

const app = new Hono<LoggingEnv>().use(logging)
app.onError((_, c) => c.text('failed', 500))
app.get('/orders/:id', (c) => c.text('ok'))
app.get('/boom', () => { throw new Error('boom') })
app.get('/go', (c) => c.redirect('/orders/1'))

test('one line with the route, params and query', async () => {
  const response = await app.request('/orders/42?page=2')
  expect(lines).toHaveLength(1)
  expect(lines[0]).toMatchObject({
    request_id: response.headers.get('x-request-id'), method: 'GET', path: '/orders/42', status_code: 200,
    request: { route: '/orders/:id', params: { id: '42' }, query: { page: '2' } },
  })
})

test('a thrown error is on the line, with the status the client got', async () => {
  await app.request('/boom')
  expect(lines[0]).toMatchObject({ status_code: 500, error: { message: 'boom' } })
})

test('a redirect is logged with its own status', async () => {
  await app.request('/go')
  expect(lines[0]).toMatchObject({ status_code: 302 })
})

test('an unknown route still gets one line, with no route', async () => {
  await app.request('/nope?q=1')
  expect(lines).toHaveLength(1)
  expect(lines[0]).toMatchObject({ status_code: 404, path: '/nope', request: { query: { q: '1' } } })
  expect(lines[0].request.route).toBeUndefined()
})
```

## Step 3 — Register it
Replace `app.use(requestId)` in the entry file with `app.use(logging)`, before other
middleware and routes, with no path, so it runs for every request. Type the app with
`LoggingEnv` (merge it with the app's own `Env` type if it has one), and sub-apps
mounted with `app.route()` too, so `c.get('log')` and `c.get('client')` are typed.

`matchedRoute` treats the route `/*` as "no route matched", because that is the route
`app.use(logging)` itself has. If the app has a real catch-all route on `/*`, say so.

Handlers can read the request from `client`, the same data the line records:

```ts
orders.get('/', (c) => {
  if (c.get('client').query?.include === 'items') { … }
  …
})
```

Existing project: remove the access-log middleware and "request started/finished"
lines from Step 1 that only repeat what this line now has (method, path, status,
duration). Leave lines that carry anything else: the breadcrumbs phase moves that into
the line.

## Done when
- The test passes.
- A 200, a redirect, a thrown error, an `HTTPException`, a thrown non-Error (`throw 'x'`)
  and an unknown route each print
  exactly one line with `request_id` and the status the client got (302 for the
  redirect), and the response's `x-request-id` header matches it.
- `path` has no query string; the query is under `request.query`, and route params
  under `request.params`.
- An unknown route's line shows its path and query, and no route.
- Note any streaming routes (`duration_ms` covers until the stream starts).
Stop. Show the diff and the lines.
