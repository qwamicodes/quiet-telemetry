# quiet · Django · Levels

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Goal
Each line's `level` says how the request went, so quiet can show failures first and
nobody has to read the status codes to find them.

The levels are the same in every project:

| Level | Meaning | Examples |
|---|---|---|
| `error` | The request didn't do what was asked | any 4xx or 5xx: 401, 404, 422, 500 |
| `warn` | It worked, but not cleanly | an error was handled with `log.capture`, or it was slow |
| `info` | It worked cleanly | everything else |

A failure is always `error`, even if it was also slow. Noise from expected 4xx (bots
probing for pages, expired tokens) is handled by sampling, not by lowering the level.

Not in this phase: headers, redaction, sampling, jobs, request/response bodies.

## Step 1 — Look first
The levels are not a choice. Check that `SLOW_MS` is in the constants file (the layout
phase added it) and tell the user its value; they can change it there.
Stop.

## Step 2 — Level helper
Add a level module next to the request event module:

```python
from <constants module> import SLOW_MS


def level_for(status: int | None, duration_ms: int, handled_error: bool) -> str:
    """How did this request go?
    - error: it didn't do what was asked (any 4xx or 5xx)
    - warn:  it worked, but not cleanly (an error was handled, or it was slow)
    - info:  it worked cleanly
    """
    if status is not None and status >= 400:
        return "error"
    if handled_error:
        return "warn"
    if duration_ms >= SLOW_MS:
        return "warn"
    return "info"
```

And its test, next to it:

```python
import pytest

from <constants module> import SLOW_MS
from <level module> import level_for


@pytest.mark.parametrize("status, duration_ms, handled_error, expected", [
    (200, 5, False, "info"),             # clean success
    (302, 5, False, "info"),             # redirect
    (200, SLOW_MS, False, "warn"),       # slow (at threshold)
    (200, 5, True, "warn"),              # handled error
    (404, 5, False, "error"),            # not found
    (400, 5, False, "error"),            # rejected input
    (402, SLOW_MS * 2, True, "error"),   # failure wins over slow and handled
    (500, 5, False, "error"),            # server error
    (None, 5, False, "info"),            # status unknown
])
def test_level_for(status, duration_ms, handled_error, expected):
    assert level_for(status, duration_ms, handled_error) == expected
```

## Step 3 — Use it in the request event
The request event module after this phase, in full. Compared with before, it imports
`level_for`, adds a `_handled` flag that `capture` sets, and picks the level in `write`
(`write_line(level, …)` instead of `write_line("info", …)`):

```python
import time
from typing import Any, Protocol

from <errors module> import error_fields
from <fields module> import add_fields
from <level module> import level_for
from <logger module> import write as write_line
from <request context module> import matched_route, read_request


def present(values: dict) -> dict:
    """Only the entries that have a value, so empty ones stay off the line."""
    return {key: value for key, value in values.items() if value is not None}


class Log(Protocol):
    """What views and services use. A job's log has the same methods, so services work in both."""

    def add(self, entity: str, data: Any) -> bool: ...

    def capture(self, error: BaseException) -> None: ...


class RequestLog:
    """One request's line: built as the request runs, written once when the response is ready."""

    def __init__(self, request_id: str, client: dict):
        self._start = time.perf_counter()
        self._request_id = request_id
        self._client = client
        self._fields: dict = {}
        self._written = False
        self._handled = False

    def add(self, entity: str, data: Any) -> bool:
        """Add to an entity on this request's line; a second add merges into it."""
        return add_fields(self._fields, entity, data)

    def capture(self, error: BaseException) -> None:
        """Record an error you handled; the request can still succeed."""
        self._fields["error"] = error_fields(error)
        self._handled = True

    def set_flow(self, name: str) -> None:
        """Middleware only: name the flow (from the view's `flow`)."""
        self._fields["flow"] = name

    def fail(self, error: BaseException) -> None:
        """Middleware only: record the error the request failed with."""
        self._fields["error"] = error_fields(error)

    def write(self, status: int, matched: dict) -> None:
        """Middleware only: write the line, once."""
        if self._written:
            return
        self._written = True
        try:
            duration_ms = round((time.perf_counter() - self._start) * 1000)
            level = level_for(status, duration_ms, self._handled)
            method, path = self._client["method"], self._client["path"]
            request = present({**matched, "query": self._client["query"]})
            write_line(level, {
                **self._fields, "request_id": self._request_id, "method": method, "path": path,
                "request": request, "status_code": status, "duration_ms": duration_ms,
            })
        except Exception:
            pass  # A logging failure must never affect the response.


def flow(name: str):
    """Names a function view's flow: `@flow("create_order")`, above `@api_view`."""
    def name_view(view):
        view.flow = name
        return view
    return name_view


def view_class_of(view_func):
    """The class behind a view: DRF's `cls`, Django's `view_class`, or None for a function view."""
    if hasattr(view_func, "cls"):
        return view_func.cls
    return getattr(view_func, "view_class", None)


def flow_of(view_func, method: str) -> str | None:
    """The view's flow: `@flow` on a function, or `flow` / `flows` on a DRF or Django class."""
    named = getattr(view_func, "flow", None)
    if named:
        return named
    view_class = view_class_of(view_func)
    flows = getattr(view_class, "flows", None)       # a ViewSet: {"create": "create_order", …}
    actions = getattr(view_func, "actions", None)    # the router's {"post": "create", …}
    if flows and actions:
        return flows.get(actions.get(method.lower()))
    return getattr(view_class, "flow", None)


class RequestEventMiddleware:
    """One line per request, written once the response is ready, whatever happened."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        request.log = RequestLog(request.request_id, read_request(request))
        response = self.get_response(request)
        request.log.write(response.status_code, matched_route(request))
        return response

    def process_view(self, request, view_func, view_args, view_kwargs):
        """Before the view runs (and before DRF validates), so a rejected input still has the flow."""
        name = flow_of(view_func, request.method)
        if name:
            request.log.set_flow(name)
        return None

    def process_exception(self, request, exception):
        """A view raised: record it. Returning None lets Django (or the app) answer with its 500."""
        request.log.fail(exception)
        return None
```

Keep what earlier phases chose:
- `set_flow` and the `flow` helpers (option 1 of the flow phase), or `set_flow` alone
  (option 2);
- `client_request_id` (read in `read_request`, written next to `request_id`) if the
  request id phase chose option 3.

Edit the existing module to match; don't replace code the user added since.
The request context module and the DRF exception handler don't change in this phase.

## Done when
- The level test passes, and each line's level matches the table in the Goal.
- Show one line each for: a success (`info`), a slow success (`warn`), a handled error
  on a successful request (`warn`), an unknown route (`error`), a rejected input
  (`error`) and an exception in a view (`error`).
Stop. Show the diff and the lines.
