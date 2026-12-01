# quiet · Hono · Error shape

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13, Bun 1.4,
pino 10, `@hono/zod-validator` and Zod 4.

## Goal
A failing line's `error` says what broke and why, in quiet's error fields: the error's
real type, a readable message, its code, its details and its cause. A rejected input
lists what was wrong without repeating what was sent. An error the app handled and
carried on from is recorded too.

**The app keeps its own schemas.** Most apps already have error classes and an API error
response (`{ success: false, error: { code, message } }` or similar), built in
`app.onError`. Nothing in them changes for quiet: this phase maps the app's errors onto
quiet's fields, and the client keeps getting the app's own responses.

Two Hono facts shape this phase:
- **Validators don't throw.** `zValidator` and Hono's `validator` answer a 400 themselves,
  so the line only knows why if the validator's hook records it (`recordInvalid`).
- **Hono only takes a status from an `HTTPException`.** An error with its own `status`
  field is answered with 500 unless `app.onError` maps it. The domain error family below
  extends `HTTPException` for that reason.

Not in this phase: levels (everything stays at `info`), headers, redaction, sampling,
jobs, request/response bodies.

## Step 1 — Look first
List (file:line):
- the app's error classes: what each carries (its code, status, details, under whatever
  names it uses) and which HTTP status each one returns today;
- the app's API error response schema, and the `app.onError` that builds it;
- every validator (`zValidator`, `validator`, `sValidator`…) and any hook it has;
- `catch` blocks that log an error and carry on (`console.error`, `logger.error`)
  instead of rethrowing.
Stop.

## Step 2 — Choose
Ask the user to select one for each:

**Errors in this app**
1. **Map the app's own errors.** Its error classes and API responses stay exactly as
   they are; `fromAppError` (Step 4) reads its code and details.
2. **Add the domain error family** (Step 7), for an app with no error classes yet. Each
   class has a code and the status it answers with. This changes what the API returns,
   so confirm the list with the user.

**Stack traces**: the list of files, lines and functions that led to the error. It
points at the exact line in the code, but it is long (often 1–3 KB per error), it
repeats in every failing line, and it shows internal file paths.
1. Never: the error's type, code, details and cause are enough to understand it.
2. Outside production only: full detail while developing, compact lines in production.
3. Always.

Stop.

## Step 3 — Constants
Add the stack choice to the constants file:

```ts
export const LOG_STACK = ENV !== 'production' // never: false, always: true
```

## Step 4 — Error shape
Add an errors file next to the request event file (propose the path if the Layout
doesn't list one):

```ts
import { HTTPException } from 'hono/http-exception'
import { LOG_STACK } from '<constants path>'

export type ErrorFields = {
  name: string
  message: string
  code?: string
  details?: unknown
  cause?: { name: string; message: string }
  stack?: string
}

type Issue = { path?: ReadonlyArray<PropertyKey | { key: PropertyKey }>; message: string }

function nameOf(error: Error): string {
  if (error.name !== 'Error') return error.name
  return error.constructor.name
}

/**
 * How this app's own errors map onto quiet's fields. Edit this to read the app's error
 * shape (its code, its details); never change the app's errors or API responses for quiet.
 */
function fromAppError(error: Error): Pick<ErrorFields, 'code' | 'details'> {
  const { code, details } = error as Error & { code?: unknown; details?: unknown }
  if (typeof code !== 'string') return { details }
  return { code, details }
}

/** A validation error (Zod, Valibot or any Standard Schema): its issues, never the submitted values. */
function issuesOf(error: unknown): Issue[] | undefined {
  if (!error || typeof error !== 'object' || !('issues' in error)) return undefined
  if (!Array.isArray(error.issues)) return undefined
  return error.issues
}

/** An issue's path as `/items/0`. */
function pathOf(issue: Issue): string {
  const keys = (issue.path ?? []).map((key) => (typeof key === 'object' ? key.key : key))
  return `/${keys.map(String).join('/')}`
}

function fromIssues(issues: Issue[]): Pick<ErrorFields, 'message' | 'details'> {
  return {
    message: 'invalid input',
    details: { issues: issues.map((issue) => ({ path: pathOf(issue), message: issue.message })) },
  }
}

/** Any thrown value as a readable, structured error for the line. */
export function errorFields(error: unknown): ErrorFields {
  if (!(error instanceof Error)) return { name: 'NonError', message: String(error) }
  const fields: ErrorFields = { name: nameOf(error), message: error.message, ...fromAppError(error) }
  if (error instanceof HTTPException && fields.code === undefined) fields.code = `HTTP_${error.status}`
  const issues = issuesOf(error)
  if (issues) Object.assign(fields, fromIssues(issues))
  if (error.cause instanceof Error) fields.cause = { name: nameOf(error.cause), message: error.cause.message }
  if (LOG_STACK && error.stack) fields.stack = error.stack
  return fields
}
```

Why each part is there:
- **`fromAppError`** is the only place that knows the app's error shape. If the app calls
  its code `errorCode` or its details `meta`, read those here.
- **`nameOf`**: an error class that doesn't set its own `name` reports `"Error"`; the
  real type is the constructor.
- **An `HTTPException`** without a code of its own gets `HTTP_<status>`, so lines can be
  grouped by it.
- **`issuesOf`** reads Zod, Valibot and any Standard Schema error: every issue's path
  and message, never the value that was sent.

Write an **Errors** section in `docs/logging.md`: the app's error classes and how each
field maps (for example `ApiError.code → error.code`, `ApiError.meta → error.details`).

## Step 5 — Use it in the request event
In the request event middleware:
- import `errorFields` from the errors file, and delete `errorSummary`;
- `fail` records `errorFields(error)`;
- add `capture`, next to `add`, and add `'capture'` to the exported `Log` type;
- add `recordInvalid` at the end of the file, and import `Context` from `hono`.

```ts
import type { Context } from 'hono'
import { errorFields } from '<errors path>'
…
    /** Record an error you handled; the request can still succeed. */
    capture(error: unknown) {
      fields.error = errorFields(error)
    },
    …
    /** Middleware only: record the error the request failed with. */
    fail(error: unknown) {
      fields.error = errorFields(error)
    },
…
export type Log = Pick<RequestLog, 'add' | 'capture'>   // keep 'setFlow' if it is there
…
/**
 * A validator hook that records why the input was rejected. The validator still sends
 * its own 400: `zValidator('json', schema, recordInvalid)`.
 */
export function recordInvalid(result: { success: boolean; error?: unknown }, c: Context) {
  if (result.success) return
  const log: Log = c.get('log')
  log.capture(result.error)
}
```

Nothing else in the file changes.

## Step 6 — Validators
Pass `recordInvalid` as the hook of every validator from Step 1:

```ts
orders.post('/', flow('create_order'), zValidator('json', orderSchema, recordInvalid), (c) => { … })
```

A validator that already has a hook: call `recordInvalid(result, c)` first inside it,
and keep the rest of the hook as it is.

## Step 7 — Use it in app code
**Option 1 (map the app's own errors):** edit `fromAppError` to read the app's fields.
Don't rename, reshape or re-status the app's errors.

**Option 2 (domain error family):** add an app errors file with the confirmed classes.
Each one answers with its status and carries a code and details for the line:

```ts
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

/**
 * Base for this app's errors: a stable code, the HTTP status to answer with, and details
 * for the line. It extends HTTPException, so Hono answers with its status.
 */
export class AppError extends HTTPException {
  constructor(
    message: string,
    readonly code: string,
    status: ContentfulStatusCode,
    readonly details?: Record<string, unknown>,
    options?: ErrorOptions,
  ) {
    super(status, { message, cause: options?.cause })
    this.name = new.target.name
  }
}

type ErrorArgs = [message: string, details?: Record<string, unknown>, options?: ErrorOptions]

/** The request itself is malformed or missing something. */
export class BadRequestError extends AppError {
  constructor(...[message, details, options]: ErrorArgs) { super(message, 'BAD_REQUEST', 400, details, options) }
}
/** No valid credentials. */
export class UnauthorizedError extends AppError {
  constructor(...[message, details, options]: ErrorArgs) { super(message, 'UNAUTHORIZED', 401, details, options) }
}
/** A payment was declined or failed. */
export class PaymentError extends AppError {
  constructor(...[message, details, options]: ErrorArgs) { super(message, 'PAYMENT_FAILED', 402, details, options) }
}
/** Signed in, but not allowed to do this. */
export class ForbiddenError extends AppError {
  constructor(...[message, details, options]: ErrorArgs) { super(message, 'FORBIDDEN', 403, details, options) }
}
/** The thing asked for doesn't exist. */
export class ResourceNotFoundError extends AppError {
  constructor(...[message, details, options]: ErrorArgs) { super(message, 'NOT_FOUND', 404, details, options) }
}
/** It clashes with the current state (already exists, already paid, stale version). */
export class ConflictError extends AppError {
  constructor(...[message, details, options]: ErrorArgs) { super(message, 'CONFLICT', 409, details, options) }
}
/** Valid input, but a business rule says no (limit reached, not eligible). */
export class BusinessRuleError extends AppError {
  constructor(...[message, details, options]: ErrorArgs) { super(message, 'RULE_VIOLATED', 422, details, options) }
}
/** Too many requests from this client. */
export class RateLimitError extends AppError {
  constructor(...[message, details, options]: ErrorArgs) { super(message, 'RATE_LIMITED', 429, details, options) }
}
/** A service we depend on (payments, SMS, email, another of our services) failed. */
export class DependencyError extends AppError {
  constructor(...[message, details, options]: ErrorArgs) { super(message, 'DEPENDENCY_FAILED', 502, details, options) }
}
/** We are temporarily unable to serve this (maintenance, overloaded). */
export class UnavailableError extends AppError {
  constructor(...[message, details, options]: ErrorArgs) { super(message, 'UNAVAILABLE', 503, details, options) }
}
```

They extend `HTTPException`, so Hono answers each with its status even without an
`app.onError`. If the app has an `onError` that builds its own error response, map
`AppError` there (its `code` and `status`) before the generic case.

Throw them where the app decides something failed:

```ts
throw new PaymentError('payment declined', { provider: 'paystack', reason: charge.reason, order_id: order.id })
throw new DependencyError('sms provider failed', { provider: 'hubtel' }, { cause: error })
```

**Both options:**
- **Wrap with `cause`** when rethrowing, so the original reason stays on the line:
  `throw new Error('order insert failed', { cause: error })`.
- **Handled errors** use `log.capture`:

  ```ts
  try {
    await cache.set(key, value)
  } catch (error) {
    c.get('log').capture(error)   // the request carries on; the line still shows what failed
  }
  ```

Existing project: for each `catch` from Step 1 that logs and carries on, replace the
log call with `log.capture(error)`. Leave `catch` blocks that rethrow as they are.

## Done when
Show one line each for: a rejected input, an unknown route, a thrown error with a
`cause`, an app (or domain) error with `details`, an `HTTPException`, and a handled
error on a successful request. For example:

`{"level":"info","flow":"sign_up","status_code":400,"error":{"name":"ZodError","message":"invalid input","details":{"issues":[{"path":"/email","message":"Invalid email address"}]}},…}`

- An app error's line shows its mapped `code` and `details`, and the client still
  receives the app's own error response.
- A rejected input lists every issue, and no submitted value (such as a password)
  appears in it.
- Lines are still `info`: the levels phase is next.
Stop. Show the diff and the lines.
