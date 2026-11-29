# quiet · Elysia · Bodies

Follow the style rules and run order in `SKILL.md`. Tested on Elysia 1.4.32, Bun 1.4
and pino 10.

## Goal
Some routes are easier to debug with what was sent and what came back. This phase lets
a route record its request body, its response body, or both:

```json
"request": { "route": "/signup", "body": { "email": "ama@example.com", "password": "[REDACTED]" } },
"response": { "headers": {}, "body": { "id": "u1" } }
```

Bodies are off unless a route turns them on with `logBody`. Every other line says
`"body_capture": "disabled"` on both sides, so quiet shows a body was not recorded
rather than empty.

quiet's limits, measured after redaction: 8 KB per body and 32 KB per line. A body over
its limit is removed, and its side says `"body_capture": "truncated"`.

- Files become their name, type and size; binary data its length. Neither is read.
- A returned `Response` or a stream is never read: its side says `disabled`.
- The response body includes the app's own error responses (`{ success: false, … }`).
  Elysia's built-in ones (validation, an unhandled 500, an unknown route) are not seen;
  their line already has `error`.
- Bodies are redacted with the rest of the line, and redaction only knows the keys in
  `REDACT_KEYS`: anything else (names, phone numbers, amounts) is written as sent.

Not in this phase: job bodies.

## Step 1 — Look first
List (file:line):
- every route, and whether it takes files or streams, or returns a raw `Response`;
- any body logging already in place;
- secret-looking field names in request and response schemas that `REDACT_KEYS` doesn't
  cover yet (a PIN, an OTP, a national id number…).
Stop.

## Step 2 — Choose
Ask the user to select, for each route: none, request, response or both. Routes not
selected stay `disabled`. If Step 1 found uncovered secret names in a selected route,
offer to add them to `REDACT_KEYS` first.
Stop.

## Step 3 — Constants
Add to the constants file:

```ts
export const BODY_MAX_BYTES = 8192    // quiet's limit per body, after redaction
export const EVENT_MAX_BYTES = 32768  // quiet's limit per line, after redaction
```

## Step 4 — Bodies helper
Add a bodies file next to the request event file (propose the path if the Layout
doesn't list one):

```ts
import { BODY_MAX_BYTES, EVENT_MAX_BYTES } from '<constants path>'

type Fields = Record<string, unknown>
type Side = 'request' | 'response'

/** Which bodies a route records, from its `logBody` option. */
export type BodySides = Side | 'both'

/** What a request or response section says about its body. */
type BodySection = { body?: unknown; body_capture?: 'disabled' | 'truncated' }

const SIDES: Side[] = ['request', 'response']
const encoder = new TextEncoder()

function isPlainObject(value: unknown): value is Fields {
  return Object.prototype.toString.call(value) === '[object Object]'
}

/** Size of a value as quiet measures it: serialized UTF-8 bytes. */
function byteSize(value: unknown): number {
  return encoder.encode(JSON.stringify(value) ?? '').length
}

/** Does a route with these sides record this side's body? */
export function recordsBody(sides: BodySides | undefined, side: Side): boolean {
  if (sides === undefined) return false
  if (sides === 'both') return true
  return sides === side
}

/** A body as plain JSON: files become their name, type and size, and binary data its length. */
function bodyValue(value: unknown, seen = new WeakSet<object>()): unknown {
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

/**
 * The body part of a section. A route that doesn't record this side says `disabled`.
 * A returned `Response` or stream is never read, so it says `disabled` too.
 */
export function bodySection(recorded: boolean, value: unknown): BodySection {
  if (!recorded) return { body_capture: 'disabled' }
  if (value === undefined) return {}
  if (value instanceof Response || value instanceof ReadableStream) return { body_capture: 'disabled' }
  return { body: bodyValue(value) }
}

/** Remove a section's body and say it was cut. */
function truncate(section: Fields) {
  delete section.body
  section.body_capture = 'truncated'
}

/**
 * Keep the line within quiet's limits, measured after redaction: a body over
 * BODY_MAX_BYTES is removed, and if the whole line is still over EVENT_MAX_BYTES,
 * both bodies are removed. Either way the section says `truncated`.
 */
export function fitBodies(line: Fields): Fields {
  for (const side of SIDES) {
    const section = line[side]
    if (isPlainObject(section) && 'body' in section && byteSize(section.body) > BODY_MAX_BYTES) truncate(section)
  }
  if (byteSize(line) <= EVENT_MAX_BYTES) return line
  for (const side of SIDES) {
    const section = line[side]
    if (isPlainObject(section) && 'body' in section) truncate(section)
  }
  return line
}
```

Its test, next to it:

```ts
import { expect, test } from 'bun:test'
import { BODY_MAX_BYTES, EVENT_MAX_BYTES } from '<constants path>'
import { bodySection, fitBodies, recordsBody } from '<bodies path>'

test('a route records only the sides it names', () => {
  expect(recordsBody(undefined, 'request')).toBe(false)
  expect(recordsBody('request', 'request')).toBe(true)
  expect(recordsBody('request', 'response')).toBe(false)
  expect(recordsBody('both', 'response')).toBe(true)
})

test('an unrecorded side, a returned Response and a stream say disabled', () => {
  expect(bodySection(false, { a: 1 })).toEqual({ body_capture: 'disabled' })
  expect(bodySection(true, new Response('x'))).toEqual({ body_capture: 'disabled' })
  expect(bodySection(true, new ReadableStream())).toEqual({ body_capture: 'disabled' })
  expect(bodySection(true, undefined)).toEqual({})
})

test('files become their name, type and size; dates become ISO strings', () => {
  const file = new File(['abc'], 'card.png', { type: 'image/png' })
  expect(bodySection(true, { file, at: new Date('2026-11-29T00:00:00Z') })).toEqual({
    body: { file: { file: 'card.png', type: 'image/png', size: 3 }, at: '2026-11-29T00:00:00.000Z' },
  })
})

test('a body over BODY_MAX_BYTES is removed and marked truncated', () => {
  const line = { request: { route: '/r', body: 'x'.repeat(BODY_MAX_BYTES) }, response: { body: { ok: true } } }
  expect(fitBodies(line)).toEqual({ request: { route: '/r', body_capture: 'truncated' }, response: { body: { ok: true } } })
})

test('a line over EVENT_MAX_BYTES loses both bodies', () => {
  const half = 'x'.repeat(BODY_MAX_BYTES - 100)
  const line = { note: 'y'.repeat(EVENT_MAX_BYTES), request: { body: half }, response: { body: half } }
  const fitted = fitBodies(line)
  expect(fitted.request).toEqual({ body_capture: 'truncated' })
  expect(fitted.response).toEqual({ body_capture: 'truncated' })
})
```

## Step 5 — Use it in the request event
In the request event plugin, make these changes. Nothing else in the file changes.

Import the helper:

```ts
import { bodySection, fitBodies, recordsBody, type BodySides } from '<bodies path>'
```

In `createLog`, next to the other flags, and next to the other plugin-only methods:

```ts
  let bodies: BodySides | undefined
  let requestBody: unknown
  let responseBody: unknown
  …
    /** Plugin only: record this route's bodies (from the route's `logBody` option). */
    recordBodies(sides: BodySides, body: unknown) {
      bodies = sides
      requestBody = body
    },
    /** Plugin only: record what the route answered with, including the app's own error responses. */
    recordResponse(value: unknown) {
      responseBody = value
    },
```

In `write`, build the line with the body sections, then keep it within quiet's limits.
`fitBodies` runs after `redact`, because the limits are measured after redaction:

```ts
        const { method, path, ...request } = client
        const line = redact({
          ...fields,
          request_id: id,
          method,
          path,
          request: { ...request, ...bodySection(recordsBody(bodies, 'request'), requestBody) },
          response: {
            headers: responseHeaders(sent.headers, sent.value),
            ...bodySection(recordsBody(bodies, 'response'), responseBody),
          },
          status_code: status,
          duration_ms,
          sample_reason,
        })
        logger[level](fitBodies(line as Fields))
```

Add the `logBody` route option to the macro, next to `flow` and `keep`. It records the
request body in `transform`, which runs before validation, so a 422 still shows what was
sent:

```ts
    logBody: (sides: BodySides) => ({
      transform({ body, log }) {
        log.recordBodies(sides, body)
      },
    }),
```

And record what the route answered with, just before `onAfterResponse`. `mapResponse`
only reads it here; the response is unchanged:

```ts
  .mapResponse({ as: 'global' }, ({ log, responseValue }) => {
    log?.recordResponse(responseValue) // records only; the response is unchanged
  })
```

If the flow phase chose "in the handler", add `logBody` to the macro the sampling
phase added, or as a macro on its own.

## Step 6 — Use it in the routes
Add `logBody` to each route selected in Step 2, next to its `flow`:

```ts
.post('/signup', ({ body }) => createUser(body), {
  flow: 'sign_up',
  logBody: 'both',
  body: t.Object({ email: t.String({ format: 'email' }), password: t.String() }),
})
```

Record the choices in a **Bodies** section in `docs/logging.md`: the routes and the
sides they record.

## Done when
- The bodies test passes.
- A `logBody: 'both'` route prints its request and response bodies, with every key in
  `REDACT_KEYS` as `"[REDACTED]"`.
- A route without `logBody` prints `"body_capture":"disabled"` on both sides.
- A body over 8 KB prints `"body_capture":"truncated"` and no body.
- If a selected route takes files, its line shows each file's name, type and size.
- If the app has its own error responses, a failing `logBody` route shows the app's
  error body on `response.body`.
Stop. Show the diff and the lines.
