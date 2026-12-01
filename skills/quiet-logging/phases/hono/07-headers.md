# quiet · Hono · Headers

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13 with Bun 1.4
(`@hono/bun`) and Node 22 (`@hono/node-server`), and pino 10.

## Goal
The line says who sent the request, so it can be traced back to a client: the user
agent, the client's IP, a device id, the app version, whichever the user chooses.
Only the headers the user names are logged (an allow-list), read when the request
arrives.

Not in this phase: redaction, sampling, jobs, request/response bodies.

## Step 1 — Look first
List:
- request headers the app relies on (user agent, app version, device id, tenant…)
  and where they are read (file:line);
- what sits in front of the app (Traefik, Nginx, Cloudflare, a load balancer) and which
  header carries the client's IP there.
Stop.

## Step 2 — Choose
Ask the user to select or confirm each. These decide what a line can tell you about
who sent the request.

**Headers to log**: propose an allow-list from Step 1. Start from `content-type` and
`user-agent`, and add the client headers the app receives, such as a device id
(`x-device-id`), app version (`x-app-version`) or platform. Never propose
`authorization` or `cookie`.

**Client IP** (personal data)
1. Don't log it.
2. The connection's address (`socket`): only when nothing sits in front of the app.
   Behind a proxy (Traefik with Dokploy or Coolify, Nginx, Cloudflare, a load
   balancer) this is the proxy's address, not the client's. Not available on
   Cloudflare Workers: use option 3 with `cf-connecting-ip` there.
3. From a proxy header (`proxy`): name the header the proxy sets, such as
   `x-forwarded-for` (Traefik, Nginx), `cf-connecting-ip` (Cloudflare) or `x-real-ip`.
   Only correct behind a proxy that sets it.

If Step 1 found a proxy in front of the app, tell the user that option 2 would log the
proxy's address, and which header that proxy sets for option 3.

Stop.

## Step 3 — Constants
Update the constants file with the selected values (`REQUEST_HEADERS` is already there
from the layout phase):

```ts
// Allow-listed request headers. Add any custom headers your clients send (x-device-id, x-app-version…).
export const REQUEST_HEADERS = ['content-type', 'user-agent']
export const CLIENT_IP: 'none' | 'socket' | 'proxy' = 'none'
export const CLIENT_IP_HEADER = 'x-forwarded-for' // used only with 'proxy'
```

`REQUEST_HEADERS` can grow at any time: when a client starts sending a new custom
header worth tracing, adding its name here is all it takes.

## Step 4 — Request context
The request context middleware after this phase, in full. `readRequest` now also reads
the allow-listed headers and the client's IP, and the helpers above it are new. Every
handler and service gets them through `c.get('client')` (`client.headers['x-device-id']`,
`client.ip`), and so does the line:

```ts
import type { Context } from 'hono'
import { getConnInfo } from '@hono/bun' // the runtime's own: see below
import { createMiddleware } from 'hono/factory'
import { routePath } from 'hono/route'
import { CLIENT_IP, CLIENT_IP_HEADER, REQUEST_HEADERS } from '<constants path>'

type Fields = Record<string, unknown>

/** The route `app.use(logging)` itself is mounted on: matching only it means no route matched. */
const LOGGING_ROUTE = '/*'

function queryOf(url: URL): Fields | undefined {
  const query = Object.fromEntries(url.searchParams)
  if (Object.keys(query).length === 0) return undefined
  return query
}

/** Only the allow-listed request headers, lowercase names. */
export function pickHeaders(headers: Headers): Record<string, string> {
  const picked: Record<string, string> = {}
  for (const name of REQUEST_HEADERS) {
    const value = headers.get(name)
    if (value !== null) picked[name] = value
  }
  return picked
}

/** The connection's address. With no real server behind the app (`app.request()` in tests) there is none. */
function connectionIp(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address
  } catch {
    return undefined
  }
}

/** The first address in a proxy header such as `x-forwarded-for: client, proxy1`. */
function firstAddress(value: string | undefined): string | undefined {
  const first = value?.split(',')[0]?.trim()
  if (!first) return undefined
  return first
}

/** The client's IP, per the CLIENT_IP choice. */
export function clientIp(c: Context): string | undefined {
  if (CLIENT_IP === 'socket') return connectionIp(c)
  if (CLIENT_IP === 'proxy') return firstAddress(c.req.header(CLIENT_IP_HEADER))
  return undefined
}

/** What came in, read the moment the request arrives. */
export function readRequest(request: Request, ip?: string) {
  const url = new URL(request.url)
  return {
    method: request.method,
    path: url.pathname,
    query: queryOf(url),
    headers: pickHeaders(request.headers),
    ip,
  }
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
  c.set('client', readRequest(c.req.raw, clientIp(c)))
  await next()
})
```

`getConnInfo` comes from the runtime's adapter. Import the one for the Layout's runtime,
and only with `socket`:

| Runtime | Import |
|---|---|
| Bun | `import { getConnInfo } from '@hono/bun'` (`hono/bun` is deprecated) |
| Node | `import { getConnInfo } from '@hono/node-server/conninfo'` |
| Deno | `import { getConnInfo } from 'hono/deno'` |
| Cloudflare Workers | none: use `proxy` with `cf-connecting-ip` |

With `none` or `proxy`, leave out `getConnInfo` and `connectionIp`. `connectionIp` never
throws: `getConnInfo` throws when no real server is behind the app, as in tests that
call `app.request()`, and a logging helper must never break a request.

## Step 5 — The request event
The request event middleware does not change in this phase: it already builds the line
from `client`. Keep what earlier phases chose.

## Done when
- A line shows the chosen client details: the allow-listed headers under
  `request.headers`, and `request.ip` if chosen.
- The IP appears only if chosen, from the chosen source.
- A handler can read the same details from `c.get('client')`.
- No header outside the allow-list appears on any line.
- A test using `app.request()` still passes (no IP, no error).
Stop. Show the diff and the lines.
