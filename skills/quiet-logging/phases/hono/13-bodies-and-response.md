# quiet · Hono · Bodies and response

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13, Bun 1.4,
pino 10 and `@hono/zod-validator`.

## Goal
The line says what was sent and what went back, on every route: the request body, the
response headers and the response body.

```json
"request": { "route": "/signup", "body": { "email": "ama@example.com", "password": "[REDACTED]" } },
"response": { "headers": { "content-type": "application/json", "location": "/users/u1" }, "body": { "id": "u1" } }
```

The app writes everything; quiet decides what to keep, trim or hide. What can't be
written as it is:
- **Files** become their name, type and size, and binary data its length.
- **The request body is the one the handler parsed.** Hono keeps what `c.req.json()`,
  `c.req.parseBody()` or a validator read, so it is read again for free. A handler that
  read `c.req.raw` itself used the body up, and its line has none.
- **Only JSON response bodies are read**, from a copy of the response. Any other
  response may be a stream (Hono's `stream()` and `c.body(stream)` look like plain
  responses), and reading it would hold the response back. Their headers are still
  recorded.

Bodies and headers go through the redaction phase like the rest of the line, so keys
in `REDACT_KEYS` (passwords, tokens, `set-cookie`…) show `"[REDACTED]"`.

## Step 1 — Look first
List (file:line):
- secret-looking field names in request and response bodies that `REDACT_KEYS` doesn't
  cover yet (a PIN, an OTP, a national id number…), and offer to add them to
  `REDACT_KEYS`;
- handlers that read `c.req.raw` directly (their request body won't be on the line).
Stop.

## Step 2 — Body helper
Add a body file next to the request event file (propose the path if the Layout doesn't
list one):

```ts
import type { Context } from 'hono'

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

function isJson(contentType: string): boolean {
  return contentType.includes('application/json') || contentType.includes('+json')
}

function isForm(contentType: string): boolean {
  return contentType.startsWith('multipart/form-data') || contentType.startsWith('application/x-www-form-urlencoded')
}

/**
 * The request body, as the handler parsed it: Hono keeps what `c.req.json()`,
 * `c.req.parseBody()` or a validator read. A body the handler read from `c.req.raw`
 * itself is gone, and is left out.
 */
async function requestBody(c: Context): Promise<unknown> {
  const type = c.req.header('content-type') ?? ''
  try {
    if (isJson(type)) return bodyValue(await c.req.json())
    if (isForm(type)) return bodyValue(await c.req.parseBody({ all: true }))
    if (type.startsWith('text/')) return await c.req.text()
    return undefined
  } catch {
    return undefined
  }
}

/**
 * The response body, for JSON responses only. Any other body may be a stream (Hono's
 * `stream()` and `c.body(stream)` look like plain responses), and reading it would hold
 * the response back.
 */
async function responseBody(response: Response): Promise<unknown> {
  if (!isJson(response.headers.get('content-type') ?? '')) return undefined
  if (response.headers.has('transfer-encoding')) return undefined
  try {
    return bodyValue(await response.clone().json())
  } catch {
    return undefined
  }
}

/** What the request sent and what went back: both bodies and every response header. */
export async function readExchange(c: Context) {
  return {
    requestBody: await requestBody(c),
    response: { headers: Object.fromEntries(c.res.headers), body: await responseBody(c.res) },
  }
}

export type Exchange = Awaited<ReturnType<typeof readExchange>>
```

Its test, next to it:

```ts
import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { streamText } from 'hono/streaming'
import { bodyValue, readExchange, type Exchange } from '<body path>'

test('a body is plain JSON: files by name, type and size; binary by length; dates as ISO', () => {
  const file = new File(['abc'], 'card.png', { type: 'image/png' })
  expect(bodyValue({ file, raw: new Uint8Array(4), at: new Date('2026-11-29T00:00:00Z'), n: 1 })).toEqual({
    file: { file: 'card.png', type: 'image/png', size: 3 }, raw: { bytes: 4 }, at: '2026-11-29T00:00:00.000Z', n: 1,
  })
})

let seen: Exchange | undefined
const app = new Hono()
app.use(async (c, next) => { await next(); seen = await readExchange(c) })
app.post('/echo', async (c) => c.json(await c.req.json()))
app.get('/stream', (c) => streamText(c, async (stream) => { await stream.write('chunk') }))

test('both JSON bodies and every response header', async () => {
  await app.request('/echo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' })
  expect(seen).toEqual({ requestBody: { a: 1 }, response: { headers: { 'content-type': 'application/json' }, body: { a: 1 } } })
})

test('a stream is never read, and the client still gets it', async () => {
  const response = await app.request('/stream')
  expect(seen?.response.body).toBeUndefined()
  expect(await response.text()).toBe('chunk')
})
```

## Step 3 — Use it in the request event
In the request event middleware, make these changes. Nothing else in the file changes.

Import the helper:

```ts
import { readExchange, type Exchange } from '<body path>'
```

`write` takes what was exchanged, and adds the request body and the response to the
line:

```ts
    /** Middleware only: write the line, once. */
    write(status: number, matched: Matched, exchange: Partial<Exchange> = {}) {
      …
        const request = { ...matched, ...arrived, body: exchange.requestBody }
        const response = exchange.response
        logger[level](redact({ ...fields, request_id: id, method, path, request, response, status_code: status, duration_ms, sample_reason, sample_rate }))
```

And the middleware reads it once the handler has run:

```ts
  if (c.error) log.fail(c.error)
  log.write(c.res.status, matchedRoute(c), await readExchange(c))
```

The `catch` for a thrown non-Error stays `log.write(500, matchedRoute(c))`: there is no
response to read there.

## Done when
- The body test passes.
- A request with a JSON body prints `request.body`, with keys in `REDACT_KEYS` as
  `"[REDACTED]"`, and its `response.body` and `response.headers`.
- A rejected input (400) still prints `request.body`.
- A redirect prints `response.headers.location`.
- If a route takes files, its line shows each file's name, type and size.
- A streamed response still reaches the client in full, with no `response.body`.
Stop. Show the diff and the lines.
