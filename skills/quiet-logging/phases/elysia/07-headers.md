# quiet · Elysia · Headers

Follow the style rules and run order in `SKILL.md`. Tested on Elysia 1.4.32, Bun 1.4
and pino 10.

## Goal
The line says who sent the request, so it can be traced back to a client: every
request header (user agent, device id, app version, tenant…) and, if chosen, the
client's IP, read when the request arrives.

Every header is recorded; quiet decides what to show. Credentials (`authorization`,
`cookie`) are hidden by the redaction phase, which comes next: until it is done, lines
carry them as sent.

Not in this phase: redaction, sampling, jobs, request/response bodies.

## Step 1 — Look first
List what sits in front of the app (Traefik, Nginx, Cloudflare, a load balancer) and which
  header carries the client's IP there.
Stop.

## Step 2 — Choose
Ask the user to select one:

**Client IP** (personal data)
1. Don't log it.
2. The connection's address (`socket`): only when nothing sits in front of the app.
   Behind a proxy (Traefik with Dokploy or Coolify, Nginx, Cloudflare, a load
   balancer) this is the proxy's address, not the client's.
3. From a proxy header (`proxy`): name the header the proxy sets, such as
   `x-forwarded-for` (Traefik, Nginx), `cf-connecting-ip` (Cloudflare) or `x-real-ip`.
   Only correct behind a proxy that sets it.

If Step 1 found a proxy in front of the app, tell the user that option 2 would log the
proxy's address, and which header that proxy sets for option 3.

Stop.

## Step 3 — Constants
Add the selected values to the constants file:

```ts
export const CLIENT_IP: 'none' | 'socket' | 'proxy' = 'none'
export const CLIENT_IP_HEADER = 'x-forwarded-for' // used only with 'proxy'
```

## Step 4 — Request context
The request context plugin after this phase, in full. `readRequest` now also reads
every header and the client's IP, and the helpers below it are new. Every
handler and service gets them through `client` (`client.headers['x-device-id']`,
`client.ip`), and so does the line:

```ts
import { Elysia } from 'elysia'
import { CLIENT_IP, CLIENT_IP_HEADER } from '<constants path>'

type Fields = Record<string, unknown>
type Arrival = { route?: string; params?: Fields; socketIp?: string }

/** The map, or undefined when it has no entries, so empty sections stay off the line. */
function nonEmpty(map: Fields | undefined): Fields | undefined {
  if (!map || Object.keys(map).length === 0) return undefined
  return map
}

/** Everything about the incoming request, read the moment it arrives. */
export function readRequest(request: Request, { route, params, socketIp }: Arrival = {}) {
  const url = new URL(request.url)
  const query = Object.fromEntries(url.searchParams)
  return {
    method: request.method,
    path: url.pathname,
    route,
    params: nonEmpty(params),
    query: nonEmpty(query),
    headers: Object.fromEntries(request.headers),
    ip: clientIp(request, socketIp),
  }
}

export type Client = ReturnType<typeof readRequest>

/** Makes `client` available to every handler, service and the logger. */
export const requestContext = new Elysia({ name: 'request-context' })
  .derive({ as: 'global' }, ({ request, route, params, server }) => ({
    client: readRequest(request, { route, params, socketIp: server?.requestIP(request)?.address }),
  }))

/** The first address in a proxy header such as `x-forwarded-for: client, proxy1`. */
function firstAddress(value: string | null): string | undefined {
  const first = value?.split(',')[0]?.trim()
  if (!first) return undefined
  return first
}

/** The client's IP, per the CLIENT_IP choice. */
export function clientIp(request: Request, socketIp?: string): string | undefined {
  if (CLIENT_IP === 'socket') return socketIp
  if (CLIENT_IP === 'proxy') return firstAddress(request.headers.get(CLIENT_IP_HEADER))
  return undefined
}
```

## Step 5 — The request event
The request event plugin does not change in this phase: it already builds the line
from `client`. Keep what earlier phases chose.

## Done when
- A line shows every request header under `request.headers` and, if chosen, the
  client's IP under `request.ip`. A 404 line shows them too.
- The IP appears only if chosen, from the chosen source.
- A handler can read the same details from `client`.
Stop. Show the diff and the lines.
