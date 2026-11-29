# quiet · Elysia · Response headers

Follow the style rules and run order in `SKILL.md`. Tested on Elysia 1.4.32, Bun 1.4
and pino 10.

## Goal
The line says what went back to the client, not only what came in. This phase adds a
`response` section with the response headers the user allows:

```json
"response": { "headers": { "location": "/orders/1182" } }
```

The headers come from what the app or a plugin sets, or from a returned `Response`.
Elysia adds some headers only when it builds the response (such as the `content-type`
of a returned object); those are not seen.

Not in this phase: bodies.

## Step 1 — Look first
List (file:line) the response headers the app sets (`location`, `retry-after`,
rate-limit headers, `cache-control`…), including on returned `Response`s.
Stop.

## Step 2 — Choose
Ask the user to select which of them to record, if any. Never offer `set-cookie`.
`x-request-id` is already on the line as `request_id`.
Stop.

## Step 3 — Constants
Add to the constants file:

```ts
export const RESPONSE_HEADERS = ['location', 'retry-after'] // the selected headers, or []
```

## Step 4 — Response headers helper
Add a response headers file next to the request event file (propose the path if the
Layout doesn't list one):

```ts
import { RESPONSE_HEADERS } from '<constants path>'

/** One response header: from a returned `Response` if there is one, otherwise from what the app set. */
function headerOf(name: string, setHeaders: Record<string, unknown>, responseValue: unknown): string | undefined {
  if (responseValue instanceof Response) return responseValue.headers.get(name) ?? undefined
  const value = setHeaders[name]
  if (value === undefined || value === null) return undefined
  return String(value)
}

/** Only the allow-listed response headers. */
export function responseHeaders(setHeaders: Record<string, unknown>, responseValue: unknown): Record<string, string> {
  const picked: Record<string, string> = {}
  for (const name of RESPONSE_HEADERS) {
    const value = headerOf(name, setHeaders, responseValue)
    if (value !== undefined) picked[name] = value
  }
  return picked
}
```

Its test, next to it:

```ts
import { expect, test } from 'bun:test'
import { responseHeaders } from '<response headers path>'

test('only allow-listed response headers, from a returned Response when there is one', () => {
  expect(responseHeaders({ location: '/x', 'x-secret': 's' }, 'body')).toEqual({ location: '/x' })
  expect(responseHeaders({}, new Response('', { headers: { 'content-type': 'text/plain', 'set-cookie': 'a' } }))).toEqual({ 'content-type': 'text/plain' })
})
```

## Step 5 — Use it in the request event
In the request event plugin, `write` gets what was sent, and adds the `response`
section to the line:

```ts
import { responseHeaders } from '<response headers path>'
…
/** What went back to the client, as `onAfterResponse` sees it. */
type Sent = { headers: Record<string, unknown>; value: unknown }
…
    /** Plugin only: write the line, once. */
    write(status: number | undefined, sent: Sent) {
      …
        const response = { headers: responseHeaders(sent.headers, sent.value) }
        logger[level](redact({ ...fields, request_id: id, method, path, request, response, status_code: status, duration_ms, sample_reason }))
…
/** `derive` never ran (unmatched route, unparsable body): read the request and write its line now. */
function writeUnroutedLine({ request, error, set, server }: UnroutedContext) {
  …
  log.write(errorStatus(error), { headers: set.headers, value: undefined })
}
…
  .onAfterResponse({ as: 'global' }, ({ log, set, responseValue }) => {
    log?.write(responseStatus(set.status, responseValue), { headers: set.headers, value: responseValue })
  })
```

Nothing else in the file changes. The headers are redacted with the rest of the line.

## Done when
- The response headers test passes.
- A redirect's line shows `"response":{"headers":{"location":…}}`, if `location` was
  selected.
- A route returning a `Response` with a selected header shows it.
- Every line has a `response` section, even when no header was recorded.
Stop. Show the diff and the lines.
