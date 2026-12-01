# quiet · Hono · Flow names and outgoing ids

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13, Bun 1.4,
pino 10 and `@hono/zod-validator`.

## Goal
Every route's line carries a `flow`: a short, stable business name such as
`create_order`. quiet uses it to label rows in the stream. It is not an id.
When this service calls another service of ours, it sends its `request_id` so both
lines share one id. Third-party APIs never receive it.

Not in this phase: business breadcrumbs, error shape, levels, headers, redaction,
sampling, jobs.

## Step 1 — Name the flows
List every route (including those in sub-apps mounted with `app.route()`) and propose
a flow name:

| Method | Route | Proposed flow | Notes |
|---|---|---|---|
| POST | /orders | create_order | |

Naming rules:
- `snake_case`, written as `<verb>_<noun>`: `create_order`, `list_orders`,
  `refund_payment`, `sign_in`.
- Business language, not URL language: `sign_in`, not `post_auth_login`.
- One flow per route. The same operation keeps the same name across API versions.
- Health checks, docs and static routes get no flow unless the user asks.
- If a handler already sets a flow-like name (a log message or span name), reuse it.

Existing project: flag routes where you are unsure what the operation is.
Stop. The user reviews and edits the names.

## Step 2 — Where flow is set
Ask the user to select one:

1. **Route middleware**: `flow('create_order')` as the route's first middleware,
   before validators. A failed validation (400) still carries the flow.
2. **In the handler**: `c.get('log').setFlow('create_order')` as the first line.
   Validation failures have no flow, because the handler never runs.

Stop.

## Step 3 — Add the flows
Both options: add a `setFlow` method to `createLog` in the request event middleware,
next to `fail`:

```ts
    /** Middleware only: name the flow (from the route's `flow` middleware). */
    setFlow(name: string) {
      fields.flow = name
    },
```

Option 1: add this to the request event file, after `requestEvent`:

```ts
/** Names the route's flow. Put it first in the route, before validators, so a failed validation still has it. */
export function flow(name: string) {
  return createMiddleware<LoggingEnv>(async (c, next) => {
    c.get('log').setFlow(name)
    await next()
  })
}
```

Then on each route:

```ts
orders.post('/', flow('create_order'), zValidator('json', orderSchema), (c) => {
  …
})
```

Option 2: export it to handlers, after `type RequestLog`
(`export type Log = Pick<RequestLog, 'setFlow'>`; later phases add to it), and call
`c.get('log').setFlow(…)` as the first line of each handler.

Use the reviewed names exactly. Add a **Flows** section to `docs/logging.md`
listing them (method, route, flow), and keep it in sync when routes change.

## Step 4 — Outgoing calls
List every outgoing HTTP call (file:line): `fetch`, Hono's `hc` client, ky, axios or
any shared API client. For each, say whether it goes to **one of our services** or a
**third party** (payments, email, SMS…).
Stop. The user confirms the list.

For calls to our own services only, send the id in the header:

```ts
orders.post('/', flow('create_order'), async (c) => {
  const stock = await fetch(`${INVENTORY_URL}/stock`, {
    headers: { [REQUEST_ID_HEADER]: c.get('requestId') },
  }).then((r) => r.json())
  …
})
```

With Hono's `hc` client, pass the header in the call's options:

```ts
const stock = await inventory.stock.$get(undefined, { headers: { [REQUEST_ID_HEADER]: c.get('requestId') } })
```

- If calls to that service already go through one shared client function, add
  the header there once, with `requestId` as a parameter. Do not wrap `fetch`.
- Never send the id to third parties.
- The receiving service must use the request id phase's option 2 (accept client id)
  to keep it. If it uses option 1 or 3, say so.
- What came back is recorded in the breadcrumbs phase, with `log.add`.

## Done when
- Every route in the Flows section prints its flow on success, on a thrown error
  and (option 1) on a failed validation. Show one of each.
- One call to our own service shows the same `request_id` in both services' lines,
  or this is reported as "no calls between our services".
- No third-party call sends `x-request-id`.
Stop. Show the diff and the lines.
