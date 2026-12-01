# quiet · Elysia · Request id

Follow the style rules and run order in `SKILL.md`. Tested on Elysia 1.4.32, Bun 1.4
and pino 10.

## Goal
Every request gets one id, set before anything else runs. Handlers read it as
`requestId`, and the response returns it in the `x-request-id` header, so a client
or a support ticket can quote it.

Not in this phase: the request line itself (the request event phase writes it),
flow names, breadcrumbs, errors, levels, headers, redaction, sampling, jobs.

## Step 1 — Look first
List (file:line): any existing request-id plugin, and anything that reads or sets
`x-request-id`.
If a request-id plugin already exists and does what Step 2 does, keep it: it only
needs to expose the id as `requestId` and set the response header.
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

## Step 3 — Request id plugin
Add to the constants file (options 2 and 3 only):

```ts
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/ // blocks oversized or unsafe ids
```

The plugin, at the agreed path:

```ts
import { Elysia } from 'elysia'
import { REQUEST_ID_HEADER, REQUEST_ID_PATTERN } from '<constants path>'

/** The client's id, if it sent a valid one. Options 2 and 3 only. */
export function clientRequestId(request: Request): string | undefined {
  const id = request.headers.get(REQUEST_ID_HEADER)
  if (!id || !REQUEST_ID_PATTERN.test(id)) return undefined
  return id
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

The id is set in `onRequest`, so even a 404 or an unparsable body gets one.
Option 1 doesn't need `clientRequestId` or `REQUEST_ID_PATTERN`: leave them out.

## Step 4 — Test
Next to the plugin, following the codebase's test naming. Keep the cases for the
selected option only:

```ts
import { expect, test } from 'bun:test'
import { Elysia } from 'elysia'
import { requestId } from '<request id path>'

const app = new Elysia().use(requestId).get('/', ({ requestId }) => requestId)
const call = (id?: string) =>
  app.handle(new Request('http://localhost/', { headers: id ? { 'x-request-id': id } : {} }))

test('the response returns the id the handler saw', async () => {
  const response = await call()
  expect(response.headers.get('x-request-id')).toBe(await response.text())
})

test('an unmatched route still gets an id', async () => {
  const response = await app.handle(new Request('http://localhost/nope'))
  expect(response.headers.get('x-request-id')).toBeTruthy()
})

// Options 1 and 3: a client id is never used as the request id
test('ignores the client id', async () => {
  expect(await (await call('web-abc123')).text()).not.toBe('web-abc123')
})

// Option 2: a valid client id is kept, an invalid one is replaced
test('keeps a valid client id', async () => {
  expect(await (await call('web-abc123')).text()).toBe('web-abc123')
})
test('replaces an invalid client id', async () => {
  expect(await (await call('bad id')).text()).not.toBe('bad id')
})
```

## Step 5 — Use it
`.use(requestId)` once in the entry file, before other plugins. Until the request
event phase, nothing else changes: the request event plugin will bring this plugin
with it, so the entry file then uses that instead.

## Done when
- The test passes.
- A request to any route, including an unknown one, returns `x-request-id`.
Stop. Show the diff and the test output.
