# quiet · Django · Error shape

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Goal
A failing line's `error` says what broke and why, in quiet's error fields: the error's
real type, a readable message, its code, its details and its cause. A rejected input
lists what was wrong without repeating what was sent. An error the app handled and
carried on from is recorded too.

**The app keeps its own schemas.** Most apps already have error classes and an API error
response (`{"success": false, "error": {"code": …}}` or DRF's `{"detail": …}`),
built by DRF or by the app's own `EXCEPTION_HANDLER`. Nothing in them changes for
quiet: this phase maps the app's errors onto quiet's fields, and the client keeps
getting the app's own responses.

Not in this phase: levels (everything stays at `info`), headers, redaction, sampling,
jobs, request/response bodies.

## Step 1 — Look first
List (file:line):
- the app's exception classes: what each carries (its code, status, details, under
  whatever names it uses) and which HTTP status each one returns today;
- the app's API error response schema, and the `EXCEPTION_HANDLER` that builds it;
- `except` blocks that log an error and carry on (`logger.exception`, `print`)
  instead of re-raising.
Stop.

## Step 2 — Choose
Ask the user to select one for each:

**Errors in this app**
1. **Map the app's own errors.** Its exception classes and API responses stay exactly as
   they are; `from_app_error` (Step 4) reads its code and details.
2. **Add the domain error family** (Step 6), for an app with no exception classes yet.
   Each class has a code and the status it answers with. This changes what the API
   returns, so confirm the list with the user.

**Stack traces**: the list of files, lines and functions that led to the error. It
points at the exact line in the code, but it is long (often 1–3 KB per error), it
repeats in every failing line, and it shows internal file paths.
1. Never: the error's type, code, details and cause are enough to understand it.
2. Outside production only: full detail while developing, compact lines in production.
3. Always.

Stop.

## Step 3 — Constants
Add the stack choice to the constants module:

```python
LOG_STACK = ENV != "production"  # never: False, always: True
```

## Step 4 — Error shape
Add an errors module next to the request event module (propose the name if the Layout
doesn't list one):

```python
import traceback

from rest_framework.exceptions import APIException, ValidationError

from <constants module> import LOG_STACK


def from_app_error(error: BaseException) -> dict:
    """How this app's own errors map onto quiet's fields. Edit this to read the app's error
    shape (its code, its details); never change the app's errors or API responses for quiet."""
    fields = {}
    code = getattr(error, "code", None)
    if isinstance(code, str):
        fields["code"] = code
    details = getattr(error, "details", None)
    if details is not None:
        fields["details"] = details
    return fields


def issues_of(detail, path: tuple = ()) -> list[dict]:
    """A DRF validation detail as a flat list: every field's path and message, never the value sent."""
    if isinstance(detail, dict):
        return [issue for key, value in detail.items() for issue in issues_of(value, (*path, str(key)))]
    if isinstance(detail, list):
        if all(isinstance(item, str) for item in detail):
            return [{"path": "/" + "/".join(path), "message": str(item)} for item in detail]
        return [issue for index, item in enumerate(detail) for issue in issues_of(item, (*path, str(index)))]
    return [{"path": "/" + "/".join(path), "message": str(detail)}]


def from_drf_error(error: APIException) -> dict:
    """DRF's own exceptions: a validation error lists its issues; the others carry a code."""
    if isinstance(error, ValidationError):
        return {"message": "invalid input", "code": "invalid", "details": {"issues": issues_of(error.detail)}}
    codes = error.get_codes()
    if not isinstance(codes, str):
        return {}
    return {"code": codes}


def error_fields(error: BaseException) -> dict:
    """Any raised exception as a readable, structured error for the line."""
    fields = {"name": type(error).__name__, "message": str(error)}
    if isinstance(error, APIException):
        fields.update(from_drf_error(error))
    fields.update(from_app_error(error))
    cause = error.__cause__
    if cause is not None:
        fields["cause"] = {"name": type(cause).__name__, "message": str(cause)}
    if LOG_STACK:
        fields["stack"] = "".join(traceback.format_exception(error))
    return fields
```

Why each part is there:
- **`from_app_error`** is the only place that knows the app's error shape. If the app
  calls its code `error_code` or its details `meta`, read those here.
- **`issues_of`**: a DRF `ValidationError`'s `detail` is nested by field (and by index for
  lists). Every field's path and message is listed, never the value that was sent.
- **`from_drf_error`**: DRF's other exceptions carry a code (`not_found`,
  `permission_denied`, `throttled`…).
- **`cause`** is Python's own: `raise DependencyError(…) from error`.

Write an **Errors** section in `docs/logging.md`: the app's exception classes and how
each field maps (for example `ApiError.code → error.code`, `ApiError.meta → error.details`).

## Step 5 — Use it in the request event
In the request event module:
- import `error_fields` from the errors module, and delete `error_summary`;
- `fail` records `error_fields(error)`;
- add `capture` to `RequestLog`, next to `add`, and to the `Log` type.

```python
from <errors module> import error_fields
…
class Log(Protocol):
    …
    def capture(self, error: BaseException) -> None: ...
…
    def capture(self, error: BaseException) -> None:
        """Record an error you handled; the request can still succeed."""
        self._fields["error"] = error_fields(error)
    …
    def fail(self, error: BaseException) -> None:
        """Middleware only: record the error the request failed with."""
        self._fields["error"] = error_fields(error)
```

Nothing else changes: the DRF exception handler and `process_exception` already call
`fail`.

## Step 6 — Use it in app code
**Option 1 (map the app's own errors):** edit `from_app_error` to read the app's fields.
Don't rename, reshape or re-status the app's errors.

**Option 2 (domain error family):** add an app errors module with the confirmed
classes. Each one answers with its status and carries a code and details for the line:

```python
from rest_framework.exceptions import APIException


class AppError(APIException):
    """Base for this app's errors: a stable code, the HTTP status to answer with, and details for
    the line. It extends DRF's APIException, so DRF answers with its status."""

    status_code = 500
    default_code = "APP_ERROR"

    def __init__(self, message: str, details: dict | None = None):
        super().__init__(message, self.default_code)
        self.code = self.default_code
        self.details = details


class BadRequestError(AppError):
    """The request itself is malformed or missing something."""
    status_code, default_code = 400, "BAD_REQUEST"


class UnauthorizedError(AppError):
    """No valid credentials."""
    status_code, default_code = 401, "UNAUTHORIZED"


class PaymentError(AppError):
    """A payment was declined or failed."""
    status_code, default_code = 402, "PAYMENT_FAILED"


class ForbiddenError(AppError):
    """Signed in, but not allowed to do this."""
    status_code, default_code = 403, "FORBIDDEN"


class ResourceNotFoundError(AppError):
    """The thing asked for doesn't exist."""
    status_code, default_code = 404, "NOT_FOUND"


class ConflictError(AppError):
    """It clashes with the current state (already exists, already paid, stale version)."""
    status_code, default_code = 409, "CONFLICT"


class BusinessRuleError(AppError):
    """Valid input, but a business rule says no (limit reached, not eligible)."""
    status_code, default_code = 422, "RULE_VIOLATED"


class RateLimitError(AppError):
    """Too many requests from this client."""
    status_code, default_code = 429, "RATE_LIMITED"


class DependencyError(AppError):
    """A service we depend on (payments, SMS, email, another of our services) failed."""
    status_code, default_code = 502, "DEPENDENCY_FAILED"


class UnavailableError(AppError):
    """We are temporarily unable to serve this (maintenance, overloaded)."""
    status_code, default_code = 503, "UNAVAILABLE"
```

They extend DRF's `APIException`, so DRF answers each with its status and
`{"detail": message}`, or the app's own `EXCEPTION_HANDLER` builds its response.
Raised in a plain Django view (not DRF), they answer 500.

Raise them where the app decides something failed:

```python
raise PaymentError("payment declined", {"provider": "paystack", "reason": charge.reason, "order_id": order.id})
raise DependencyError("sms provider failed", {"provider": "hubtel"}) from error
```

**Both options:**
- **Chain with `from`** when re-raising, so the original reason stays on the line:
  `raise OrderError("order insert failed") from error`.
- **Handled errors** use `log.capture`:

  ```python
  try:
      cache.set(key, value)
  except ConnectionError as error:
      request.log.capture(error)   # the request carries on; the line still shows what failed
  ```

Existing project: for each `except` from Step 1 that logs and carries on, replace the
log call with `log.capture(error)`. Leave `except` blocks that re-raise as they are.

## Done when
Show one line each for: a rejected input, a DRF `NotFound`, an unknown route, an
exception raised `from` another, an app (or domain) error with `details`, and a handled
error on a successful request. For example:

`{"level": "info", "flow": "create_order", "status_code": 400, "error": {"name": "ValidationError", "message": "invalid input", "code": "invalid", "details": {"issues": [{"path": "/email", "message": "Enter a valid email address."}]}}, …}`

- An app error's line shows its mapped `code` and `details`, and the client still
  receives the app's own error response.
- A rejected input lists every issue, and no submitted value (such as a password)
  appears in it.
- Lines are still `info`: the levels phase is next.
Stop. Show the diff and the lines.
