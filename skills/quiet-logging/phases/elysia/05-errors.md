# quiet · Elysia · Error shape

Follow the style rules and run order in `SKILL.md`. Tested on Elysia 1.4.32, Bun 1.4
and pino 10.

## Goal
A failing line's `error` says what broke and why, in quiet's error fields: the error's
real type, a readable message, its code, its details and its cause. A validation
failure lists what was wrong without repeating what was sent. An error the app handled
and carried on from is recorded too.

**The app keeps its own schemas.** Most apps already have error classes and an API error
response (`{ success: false, error: { code, message } }` or similar). Nothing in them
changes for quiet: this phase maps the app's errors onto quiet's fields, and the client
keeps getting the app's own responses.

Not in this phase: levels (everything stays at `info`), headers, redaction, sampling,
jobs, request/response bodies.

## Step 1 — Look first
List (file:line):
- the app's error classes: what each carries (its code, status, details, under whatever
  names it uses) and which HTTP status each one returns today;
- the app's API error response schema, and the `onError` handler or plugin that builds it;
- where that handler is registered compared with `logging` (it must come after);
- `catch` blocks that log an error and carry on (`console.error`, `logger.error`)
  instead of rethrowing.
Stop.

## Step 2 — Choose
Ask the user to select one for each:

**Errors in this app**
1. **Map the app's own errors.** Its error classes and API responses stay exactly as
   they are; `fromAppError` (Step 4) reads its code and details.
2. **Add the domain error family** (Step 6), for an app with no error classes yet. Each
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
import { ValidationError } from 'elysia'
import { LOG_STACK } from '<constants path>'

export type ErrorFields = {
  name: string
  message: string
  code?: string
  details?: unknown
  cause?: { name: string; message: string }
  stack?: string
}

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

/** Elysia's validation error: what failed, never what was sent (`error.value` is the client's data). */
function fromValidationError(error: ValidationError): Pick<ErrorFields, 'message' | 'details'> {
  return {
    message: `invalid ${error.type}`,
    details: { on: error.type, issues: error.all.map((issue) => ({ path: issue.path, summary: issue.summary })) },
  }
}

/** Any thrown value as a readable, structured error for the line. */
export function errorFields(error: unknown): ErrorFields {
  if (!(error instanceof Error)) return { name: 'NonError', message: String(error) }
  const fields: ErrorFields = { name: nameOf(error), message: error.message, ...fromAppError(error) }
  if (error instanceof ValidationError) Object.assign(fields, fromValidationError(error))
  if (error.cause instanceof Error) fields.cause = { name: nameOf(error.cause), message: error.cause.message }
  if (LOG_STACK && error.stack) fields.stack = error.stack
  return fields
}
```

Why each part is there:
- **`fromAppError`** is the only place that knows the app's error shape. If the app calls
  its code `errorCode` or its details `meta`, read those here. Elysia's own errors
  already carry `code` (`VALIDATION`, `NOT_FOUND`, `PARSE`), so they map the same way.
- **`nameOf`**: Elysia's own errors all report `name: "Error"`; the real type is the
  constructor (`ValidationError`, `ParseError`, `NotFoundError`).
- **`fromValidationError`**: a validation error's `message` is a JSON string and its
  `value` is the submitted body, which can hold passwords. Every issue is listed instead.

Write an **Errors** section in `docs/logging.md`: the app's error classes and how each
field maps (for example `ApiError.code → error.code`, `ApiError.meta → error.details`).

## Step 5 — Use it in the request event
In the request event plugin:
- import `errorFields` from the errors file, and delete `errorSummary`;
- `fail` records `errorFields(error)`;
- add `capture`, next to `add`, and add `'capture'` to the exported `Log` type.

```ts
import { errorFields } from '<errors path>'
…
    /** Record an error you handled; the request can still succeed. */
    capture(error: unknown) {
      fields.error = errorFields(error)
    },
    …
    /** Plugin only: record the error the request failed with. */
    fail(error: unknown) {
      fields.error = errorFields(error)
    },
…
export type Log = Pick<RequestLog, 'add' | 'capture'>   // keep 'setFlow' if it is there
```

Nothing else in the file changes.

## Step 6 — Use it in app code
**Option 1 (map the app's own errors):** edit `fromAppError` to read the app's fields.
Don't rename, reshape or re-status the app's errors.

**Option 2 (domain error family):** add an app errors file with the confirmed classes.
Each one answers with its status and carries a code and details for the line:

```ts
/** Base for this app's errors: a stable code, the HTTP status to answer with, and details for the line. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details?: Record<string, unknown>,
    options?: ErrorOptions,
  ) {
    super(message, options)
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
    log.capture(error)   // the request carries on; the line still shows what failed
  }
  ```

Existing project: for each `catch` from Step 1 that logs and carries on, replace the
log call with `log.capture(error)`. Leave `catch` blocks that rethrow as they are.
If the app's error handler is registered before `logging`, move `.use(logging)` first.

## Done when
Show one line each for: a validation failure, an unparsable body, an unknown route, a
thrown error with a `cause`, an app (or domain) error with `details`, and a handled
error on a successful request. For example:

`{"level":"info","flow":"sign_up","status_code":422,"error":{"name":"ValidationError","message":"invalid body","code":"VALIDATION","details":{"on":"body","issues":[{"path":"/email","summary":"Property 'email' should be email"}]}},…}`

- An app error's line shows its mapped `code` and `details`, and the client still
  receives the app's own error response.
- A validation error lists every issue, and no submitted value (such as a password)
  appears in it.
- Lines are still `info`: the levels phase is next.
Stop. Show the diff and the lines.
