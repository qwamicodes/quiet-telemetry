# quiet · Hono · Request id

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13 and Bun 1.4.

## Goal
Every request gets one id, set before anything else runs. Handlers read it with
`c.get('requestId')`, and the response returns it in the `x-request-id` header, so a
client or a support ticket can quote it.

Not in this phase: the request line itself (the request event phase writes it),
flow names, breadcrumbs, errors, levels, headers, redaction, sampling, jobs.

## Step 1 — Look first
List (file:line): any existing request-id middleware, including Hono's own
`requestId` from `hono/request-id`, and anything that reads or sets `x-request-id`.
Hono's `requestId` keeps a client's id when it looks valid, which is option 2 below; if
the user selects option 2 and it is already in place, keep it and skip Step 3.
Stop.

## Step 2 — Choose
Ask the user to select one:

1. **Server only**: every request gets a new id. Client-sent ids are ignored.
2. **Accept client id**: use the client's `x-request-id` if it is valid, otherwise
   generate one. Client and server logs share one id.
3. **Keep both**: always generate the server id, and log a valid client id separately
   as `client_request_id`. Clients can't reuse another request's id.

Stop. Write only the selected option, and record it in the Layout section of
`docs/logging.md` (later phases read it).

## Step 3 — Request id middleware
Add to the constants file (options 2 and 3 only):

```ts
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/ // blocks oversized or unsafe ids
```

The middleware, at the agreed path:

```ts
import { createMiddleware } from 'hono/factory'
import { REQUEST_ID_HEADER, REQUEST_ID_PATTERN } from '<constants path>'

/** The client's id, if it sent a valid one. Options 2 and 3 only. */
export function clientRequestId(request: Request): string | undefined {
  const id = request.headers.get(REQUEST_ID_HEADER)
  if (!id || !REQUEST_ID_PATTERN.test(id)) return undefined
  return id
}

export type RequestIdEnv = { Variables: { requestId: string } }

export const requestId = createMiddleware<RequestIdEnv>(async (c, next) => {
  const id = crypto.randomUUID()                             // options 1 and 3
  // const id = clientRequestId(c.req.raw) ?? crypto.randomUUID() // option 2
  c.set('requestId', id)
  await next()
  c.header(REQUEST_ID_HEADER, id) // after the handler, so a response built by `onError` gets it too
})
```

The header is set after the handler, so it is also on responses an `onError` handler
builds itself (such as `HTTPException.getResponse()`), which would otherwise lose it.
Option 1 doesn't need `clientRequestId` or `REQUEST_ID_PATTERN`: leave them out.
`RequestIdEnv` types `c.get('requestId')`; later phases add their own variables next
to it.

## Step 4 — Test
Next to the middleware, following the codebase's test naming. Keep the cases for the
selected option only:

```ts
import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requestId, type RequestIdEnv } from '<request id path>'

const app = new Hono<RequestIdEnv>().use(requestId).get('/', (c) => c.text(c.get('requestId')))
app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse()
  return c.text('failed', 500)
})
app.get('/boom', () => { throw new Error('boom') })
app.get('/declined', () => { throw new HTTPException(402, { message: 'declined' }) })
const call = (path = '/', id?: string) =>
  app.request(path, { headers: id ? { 'x-request-id': id } : {} })

test('the response returns the id the handler saw', async () => {
  const response = await call()
  expect(response.headers.get('x-request-id')).toBe(await response.text())
})

test('an unmatched route, a failed request and an HTTPException still get an id', async () => {
  expect((await call('/nope')).headers.get('x-request-id')).toBeTruthy()
  expect((await call('/boom')).headers.get('x-request-id')).toBeTruthy()
  expect((await call('/declined')).headers.get('x-request-id')).toBeTruthy()
})

// Options 1 and 3: a client id is never used as the request id
test('ignores the client id', async () => {
  expect(await (await call('/', 'web-abc123')).text()).not.toBe('web-abc123')
})

// Option 2: a valid client id is kept, an invalid one is replaced
test('keeps a valid client id', async () => {
  expect(await (await call('/', 'web-abc123')).text()).toBe('web-abc123')
})
test('replaces an invalid client id', async () => {
  expect(await (await call('/', 'bad id')).text()).not.toBe('bad id')
})
```

## Step 5 — Use it
`app.use(requestId)` once in the entry file, before other middleware and routes, so it
runs for every request, including unknown routes. Until the request event phase,
nothing else changes: the request event middleware will bring this one with it.

## Done when
- The test passes.
- A request to any route, including an unknown one, one that throws and one that
  throws an `HTTPException`, returns `x-request-id`.
Stop. Show the diff and the test output.
