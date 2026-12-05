# quiet · Elysia · Bodies and response

Follow the style rules and run order in `SKILL.md`. Tested on Elysia 1.4.32, Bun 1.4
and pino 10.

## Goal
The line says what was sent and what went back, on every route: the request body, the
response headers and the response body.

```json
"request": { "route": "/signup", "body": { "email": "ama@example.com", "password": "[REDACTED]" } },
"response": { "headers": { "x-request-id": "…", "location": "/users/u1" }, "body": { "id": "u1" } }
```

The app writes everything; quiet decides what to keep, trim or hide. Three things are
never written as they are, because they can't be:
- **Files** become their name, type and size, and binary data its length.
- **A returned `Response` or a stream** is never read: reading it would use it up
  before the client gets it. Its headers are still recorded.
- **Elysia's own error responses** (validation, an unhandled 500, an unknown route) are
  not seen; their line already has `error`. The app's own error responses are recorded.

Bodies and headers go through the redaction phase like the rest of the line, so keys
in `REDACT_KEYS` (passwords, tokens, `set-cookie`…) show `"[REDACTED]"`.

## Step 1 — Look first
List (file:line) secret-looking field names in request and response bodies that
`REDACT_KEYS` doesn't cover yet (a PIN, an OTP, a national id number…), and offer to
add them to `REDACT_KEYS`.
Stop.

## Step 2 — Body helper
Add a body file next to the request event file (propose the path if the Layout doesn't
list one):

```ts
type Fields = Record<string, unknown>

function isPlainObject(value: unknown): value is Fields {
  return Object.prototype.toString.call(value) === '[object Object]'
}

/** A body as plain JSON for the line: files become their name, type and size, and binary data its length. */
export function bodyValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value instanceof File) return { file: value.name, type: value.type, size: value.size }
  if (value instanceof Blob) return { type: value.type, size: value.size }
  if (value instanceof ArrayBuffer) return { bytes: value.byteLength }
  if (ArrayBuffer.isView(value)) return { bytes: value.byteLength }
  if (value instanceof Date) return value.toISOString()
  if (!value || typeof value !== 'object') return value
  if (seen.has(value)) return '[CIRCULAR]'
  seen.add(value)
  if (Array.isArray(value)) return value.map((item) => bodyValue(item, seen))
  if (!isPlainObject(value)) return String(value)
  const plain: Fields = {}
  for (const [key, item] of Object.entries(value)) plain[key] = bodyValue(item, seen)
  return plain
}

/** What the route answered with, as a body for the line. A returned `Response` or a stream is never read. */
export function responseBody(value: unknown): unknown {
  if (value instanceof Response) return undefined
  if (value instanceof ReadableStream) return undefined
  return bodyValue(value)
}

/** Every response header: the ones the app set, plus a returned `Response`'s own (as Elysia merges them). */
export function responseHeaders(setHeaders: Record<string, unknown>, value: unknown): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, header] of Object.entries(setHeaders)) {
    if (header === undefined || header === null) continue
    headers[name] = String(header)
  }
  if (!(value instanceof Response)) return headers
  for (const [name, header] of value.headers) headers[name] = header
  return headers
}
```

Its test, next to it:

```ts
import { expect, test } from 'bun:test'
import { bodyValue, responseBody, responseHeaders } from '<body path>'

test('a body is plain JSON: files by name, type and size; binary by length; dates as ISO', () => {
  const file = new File(['abc'], 'card.png', { type: 'image/png' })
  expect(bodyValue({ file, raw: new Uint8Array(4), at: new Date('2026-11-29T00:00:00Z'), n: 1 })).toEqual({
    file: { file: 'card.png', type: 'image/png', size: 3 }, raw: { bytes: 4 }, at: '2026-11-29T00:00:00.000Z', n: 1,
  })
  expect(bodyValue(undefined)).toBeUndefined()
})

test('a returned Response or a stream is never read', () => {
  expect(responseBody(new Response('x'))).toBeUndefined()
  expect(responseBody(new ReadableStream())).toBeUndefined()
  expect(responseBody({ ok: true })).toEqual({ ok: true })
})

test('every response header, with a returned Response merged in', () => {
  expect(responseHeaders({ location: '/x', skip: undefined }, 'body')).toEqual({ location: '/x' })
  expect(responseHeaders({ 'x-request-id': 'r1' }, new Response('', { headers: { 'content-type': 'text/plain' } }))).toEqual({
    'x-request-id': 'r1', 'content-type': 'text/plain',
  })
})
```

## Step 3 — Use it in the request event
In the request event plugin, make these changes. Nothing else in the file changes.

Import the helper, and add the type of what was sent:

```ts
import { bodyValue, responseBody, responseHeaders } from '<body path>'
…
/** What went back to the client, as `onAfterResponse` sees it. */
type Sent = { headers: Record<string, unknown>; value: unknown }
```

In `createLog`, next to the other flags, and next to the other plugin-only methods:

```ts
  let requestBody: unknown
  let answer: unknown
  …
    /** Plugin only: record the request body, as parsed. */
    recordRequestBody(body: unknown) {
      requestBody = body
    },
    /** Plugin only: record what the route answered with, including the app's own error responses. */
    recordAnswer(value: unknown) {
      answer = value
    },
```

`write` gets what was sent, and adds the bodies and response headers to the line:

```ts
    /** Plugin only: write the line, once. */
    write(status: number | undefined, sent: Sent) {
      …
        const { method, path, ...request } = client
        logger[level](redact({
          ...fields,
          request_id: id,
          method,
          path,
          request: { ...request, body: bodyValue(requestBody) },
          response: { headers: responseHeaders(sent.headers, sent.value), body: responseBody(answer) },
          status_code: status,
          duration_ms,
          sample_reason,
          sample_rate,
        }))
```

In `writeUnroutedLine`:

```ts
  log.write(errorStatus(error), { headers: set.headers, value: undefined })
```

And in the plugin, record both bodies before `onError`, and pass what was sent in
`onAfterResponse`:

```ts
  .onTransform({ as: 'global' }, ({ body, log }) => {
    log?.recordRequestBody(body) // runs before validation, so a 422 still shows what was sent
  })
  .mapResponse({ as: 'global' }, ({ log, responseValue }) => {
    log?.recordAnswer(responseValue) // records only; the response is unchanged
  })
  …
  .onAfterResponse({ as: 'global' }, ({ log, set, responseValue }) => {
    log?.write(responseStatus(set.status, responseValue), { headers: set.headers, value: responseValue })
  })
```

## Done when
- The body test passes.
- A request with a JSON body prints `request.body`, with keys in `REDACT_KEYS` as
  `"[REDACTED]"`, and its `response.body` and `response.headers`.
- A failed validation (422) still prints `request.body`.
- A redirect prints `response.headers.location`.
- If a route takes files, its line shows each file's name, type and size.
- If the app has its own error responses, a failing route shows the app's error body.
Stop. Show the diff and the lines.
