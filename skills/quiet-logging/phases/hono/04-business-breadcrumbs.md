# quiet · Hono · Business breadcrumbs

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13, Bun 1.4 and
pino 10; the handler and service code below is an example to adapt.

## Before you start
Also read the Flows section of `docs/logging.md`: this phase works through it.

## Goal
When something goes wrong, the line alone says what happened: who it was for, what
it was working on, which step it reached, what each step returned, and what failed.
Nobody should need to open the code to understand a line.

Route handlers and services add to the line with `log.add(entity, data)`. Entities and
keys are free-form: add whatever explains the flow. A second `add` on the same entity
merges into it, and any value (dates, maps, errors, circular data) becomes plain JSON.

Not in this phase: error shape, levels, headers, redaction, sampling, jobs,
request/response bodies.

## Rules
- **One entity per thing, owned by its module.** `orders` adds `order`, `payments`
  adds `payment`, auth adds `user`. Keys are `snake_case`.
- **Same entity, same keys** in every flow. `order.id` is never `order_id` elsewhere.
- **Add what you know before a step, then its result after it**, so a step that
  throws still shows what it was doing:

  ```ts
  log.add('payment', { provider: 'paystack' })
  const charge = await paystack.charge(order)
  log.add('payment', { reference: charge.reference, status: charge.status })
  ```

- **Record outcomes, not just errors.** A step that returns a decision without
  throwing still adds it: `log.add('payment', { status: 'declined', reason: 'insufficient_funds' })`.
- **Ids, counts, amounts, statuses, reasons.** Not sentences or free text.
- **Money** is an integer in minor units with its currency:
  `total_minor: 125000, currency: 'GHS'`. Never floats.
- **Numbers say their unit in the key:** `_ms` for durations, `_bytes` for sizes, `_minor`
  for money, `_count` for counts (`retry_after_ms`, `file_bytes`, `item_count`). A bare
  number makes the reader guess, and quiet reads these endings as measurements.
- **Third-party results** are the few fields you'd search on, never the raw response.
- **No lists that grow.** Use a count (`item_count`), or at most the first few ids.
- **Omit, don't null.** If a value isn't known, leave the key out.
- **Never added:** passwords, tokens, card or account numbers, full addresses, file
  contents, whole request or response bodies.

## Step 1 — Map each flow
For every flow in the Flows section, read its route handler and the services it calls,
and list what the line should say:

| Flow | Step | Entity | Before the step | After the step | Module (file:line) |
|---|---|---|---|---|---|
| create_order | auth | user | | id | auth middleware |
| create_order | insert order | order | item_count | id, total_minor, currency | orders/service.ts:12 |
| create_order | charge | payment | provider | reference, status | payments/service.ts:8 |

Existing project: include what current log lines in those functions already carry,
and say which lines they come from.
Stop. The user reviews the table.

## Step 2 — Personal data
Ask the user to select one for email and phone numbers:

1. **Keep visible**: allowed on the line (quiet shows them by default).
2. **Leave out**: use the user id only.

Stop.

## Step 3 — `log.add`
Add a fields helper next to the request event file (propose the path if the Layout
doesn't list one). It is what `log.add` does: merge into an entity at any depth, turn Dates,
Maps, Sets, BigInts and Errors into plain JSON, drop `undefined`, survive circular data,
and refuse the keys the middleware owns:

```ts
type Fields = Record<string, unknown>

/** Keys the middleware owns. `log.add` can't overwrite them: flow comes from the route, errors from `capture`. */
const RESERVED = new Set([
  'timestamp', 'level', 'service', 'env', 'version', 'commit_sha',
  'request_id', 'client_request_id', 'method', 'path', 'request', 'response', 'status_code', 'duration_ms',
  'flow', 'error', 'sample_reason', 'sample_rate',
  'queue', 'job_id', 'attempt', 'queue_wait_ms', 'retry', 'final',
])

const isPlainObject = (value: unknown): value is Fields =>
  Object.prototype.toString.call(value) === '[object Object]'

/** Make a value safe for a JSON line: drop undefined, turn Dates, Maps, Sets, BigInts and Errors into plain JSON. */
function clean(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'bigint') return value.toString()
  if (!value || typeof value !== 'object') return value
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Error) return { name: value.name, message: value.message }
  if (seen.has(value)) return '[CIRCULAR]'
  seen.add(value)
  if (value instanceof Map) return clean(Object.fromEntries(value), seen)
  if (value instanceof Set || Array.isArray(value)) return [...value].map((item) => clean(item, seen))
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, clean(item, seen)]),
  )
}

/** Merge `next` into `current`: objects merge key by key, at any depth; anything else replaces. */
function merge(current: unknown, next: unknown): unknown {
  if (!isPlainObject(current) || !isPlainObject(next)) return next
  const merged: Fields = { ...current }
  for (const [key, value] of Object.entries(next)) merged[key] = merge(current[key], value)
  return merged
}

/**
 * Add `data` under `entity` on the line. A second add for the same entity merges into it.
 * Returns false, and changes nothing, when the entity is empty or reserved, or data is undefined.
 */
export function addFields(fields: Fields, entity: string, data: unknown): boolean {
  const key = entity.trim()
  if (!key || RESERVED.has(key) || data === undefined) return false
  fields[key] = merge(fields[key], clean(data))
  return true
}
```

```ts
import { expect, test } from 'bun:test'
import { addFields } from '<fields path>'

test('a second add merges into the entity, at any depth', () => {
  const fields: Record<string, unknown> = {}
  addFields(fields, 'payment', { provider: 'paystack', attempt: { n: 1 } })
  addFields(fields, 'payment', { status: 'success', attempt: { at: 'now' } })
  expect(fields).toEqual({ payment: { provider: 'paystack', status: 'success', attempt: { n: 1, at: 'now' } } })
})

test('arrays and plain values replace instead of merging', () => {
  const fields: Record<string, unknown> = {}
  addFields(fields, 'cart', { ids: ['a', 'b'] })
  addFields(fields, 'cart', { ids: ['c'] })
  addFields(fields, 'cache', 'miss')
  addFields(fields, 'cache', 'hit')
  expect(fields).toEqual({ cart: { ids: ['c'] }, cache: 'hit' })
})

test('values become plain JSON and undefined is dropped', () => {
  const fields: Record<string, unknown> = {}
  addFields(fields, 'order', {
    at: new Date('2026-11-29T00:00:00Z'), fees: new Map([['momo', 50n]]), tags: new Set(['a']), note: undefined,
    failure: new Error('x'),
  })
  expect(fields).toEqual({ order: { at: '2026-11-29T00:00:00.000Z', fees: { momo: '50' }, tags: ['a'], failure: { name: 'Error', message: 'x' } } })
})

test('survives circular data', () => {
  const loop: Record<string, unknown> = { id: 'l' }
  loop.self = loop
  const fields: Record<string, unknown> = {}
  addFields(fields, 'loop', loop)
  expect(fields).toEqual({ loop: { id: 'l', self: '[CIRCULAR]' } })
})

test('refuses reserved or empty entities and undefined data', () => {
  const fields: Record<string, unknown> = {}
  expect(addFields(fields, 'status_code', 1)).toBe(false)
  expect(addFields(fields, 'flow', 'x')).toBe(false)
  expect(addFields(fields, 'error', {})).toBe(false)
  expect(addFields(fields, '  ', {})).toBe(false)
  expect(addFields(fields, 'cart', undefined)).toBe(false)
  expect(fields).toEqual({})
})
```

Then add `add` to `createLog` in the request event middleware, first in the returned object,
and export it for services, after `type RequestLog` (add `'add'` to `Log` if an earlier
phase already exported it):

```ts
import { addFields } from '<fields path>'
…
  return {
    /** Add to an entity on this request's line; a second add merges into it. */
    add(entity: string, data: unknown) {
      return addFields(fields, entity, data)
    },
    …
  }
…
export type Log = Pick<RequestLog, 'add'>                // or 'add' | 'setFlow'
```

`add` returns `false` when it refused the data (a reserved or empty entity, or
`undefined`); it never throws.

## Step 4 — Pass `log` to services
Services that add to the line take `log` as their first parameter, typed with the
`Log` type from the request event file:

```ts
import type { Log } from '<request event path>'

export async function createOrder(log: Log, userId: string, items: string[]) { … }
```

List every function whose signature changes and every place that calls it.
Stop. The user confirms the list.

## Step 5 — Add the breadcrumbs
Add the reviewed `log.add` calls, in the route handler and in each service:

```ts
// orders routes
orders.post('/', flow('create_order'), zValidator('json', orderSchema), async (c) => {
  const log = c.get('log')
  const user = c.get('user')
  log.add('user', { id: user.id })
  return c.json(await createOrder(log, user.id, c.req.valid('json').items))
})
```

```ts
// orders service
export async function createOrder(log: Log, userId: string, items: string[]) {
  log.add('order', { item_count: items.length })
  const order = await db.orders.insert({ userId, items })
  log.add('order', { id: order.id, total_minor: order.totalMinor, currency: order.currency })
  await chargePayment(log, order)
  return order
}
```

```ts
// payments service
export async function chargePayment(log: Log, order: Order) {
  log.add('payment', { provider: 'paystack' })
  const charge = await paystack.charge(order)
  log.add('payment', { reference: charge.reference, status: charge.status })
  if (charge.status === 'declined') log.add('payment', { reason: charge.reason })
  return charge
}
```

Then write an **Entities** section in `docs/logging.md`: each entity, the module
that adds it and its keys, so the next person adds to the same shape.

Existing project: when a log line in these functions only repeated what the
breadcrumbs now carry, remove it. Keep lines that record something the line doesn't
(audit, security).

## Done when
The fields test passes. For one flow, show a success line and a failure line where a later step failed.
Reading only the failure line, it is clear who it was for, which step failed, and
what the earlier steps had done. Example:

`{"flow":"create_order","user":{"id":"u107"},"order":{"item_count":2,"id":"ord_u107"},"payment":{"provider":"paystack"},"error":{"name":"Error","message":"paystack timeout"},"status_code":500,…}`

- Every flow in the Flows section has its breadcrumbs.
- No secret, card number or raw provider payload appears on any line.
Stop. Show the diff and the lines.
