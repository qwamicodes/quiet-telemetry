# quiet · Django · Request event

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Goal
Every request produces exactly one line, including errors, redirects and unknown
routes. The line says what came in (method, path, query), the route and its params,
and how it ended (the status the client got, duration). The middleware writes it once,
when the response is ready. Writing it must never change the response or crash the
process.

Three Django facts shape this:
- **Django turns every exception into a response** before an outer middleware sees it,
  so `response.status_code` is always the status the client gets.
- **A view's exception reaches `process_exception`**, which records it.
- **DRF answers its own exceptions inside the view** (`ValidationError`, `NotFound`,
  `PermissionDenied`…), so the middleware never sees them. DRF's exception handler
  records them instead.

Not in this phase: flow names and outgoing ids, business breadcrumbs (`request.log.add`),
error shape, levels, headers, redaction, sampling, jobs. Log everything at `info`.

## Step 1 — Look first
List (file:line): request-logging middleware, per-view "request started/finished"
logs, `got_request_exception` receivers, and the `EXCEPTION_HANDLER` in
`REST_FRAMEWORK` if the app has its own.
Stop.

## Step 2 — Request event
Three modules, plus a test.

**Request context.** It reads what came in when the request arrives. `matched_route`
reads the route and its params from `request.resolver_match`, turning a DRF router's
regex (`^orders/(?P<pk>[^/.]+)$`) into `/orders/<pk>`:

```python
import re
from urllib.parse import parse_qsl

# A DRF router's regex group, such as `(?P<pk>[^/.]+)`.
NAMED_GROUP = re.compile(r"\(\?P<(\w+)>[^)]*\)")


def query_of(request) -> dict | None:
    """The query string as a dict, or None when there is none."""
    query = dict(parse_qsl(request.META.get("QUERY_STRING", ""), keep_blank_values=True))
    if not query:
        return None
    return query


def read_request(request) -> dict:
    """What came in, read the moment the request arrives."""
    return {"method": request.method, "path": request.path, "query": query_of(request)}


def route_of(pattern: str) -> str:
    """A route as people read it: `^orders/(?P<pk>[^/.]+)$` becomes `/orders/<pk>`."""
    route = NAMED_GROUP.sub(r"<\1>", pattern).lstrip("^").rstrip("$")
    return "/" + route.lstrip("/")


def matched_route(request) -> dict:
    """The route that matched and its params. An unmatched request has neither."""
    match = request.resolver_match
    if match is None:
        return {}
    if not match.kwargs:
        return {"route": route_of(match.route)}
    return {"route": route_of(match.route), "params": match.kwargs}
```

Request id option 3 only (see the Layout): import `client_request_id` from the request
id middleware and add `"client_request_id": client_request_id(request)` to what
`read_request` returns. The request event's `write` puts it next to `request_id`.

**Request event middleware.** It builds one `RequestLog` per request as
`request.log`, and writes the line once the response is ready. The middleware's own
fields come last so nothing added later can overwrite them:

```python
import time

from <logger module> import write as write_line
from <request context module> import matched_route, read_request


def present(values: dict) -> dict:
    """Only the entries that have a value, so empty ones stay off the line."""
    return {key: value for key, value in values.items() if value is not None}


def error_summary(error: BaseException) -> dict:
    """A basic error for the line. The error shape phase replaces this with `error_fields`."""
    return {"name": type(error).__name__, "message": str(error)}


class RequestLog:
    """One request's line: built as the request runs, written once when the response is ready."""

    def __init__(self, request_id: str, client: dict):
        self._start = time.perf_counter()
        self._request_id = request_id
        self._client = client
        self._fields: dict = {}
        self._written = False

    def fail(self, error: BaseException) -> None:
        """Middleware only: record the error the request failed with."""
        self._fields["error"] = error_summary(error)

    def write(self, status: int, matched: dict) -> None:
        """Middleware only: write the line, once."""
        if self._written:
            return
        self._written = True
        try:
            duration_ms = round((time.perf_counter() - self._start) * 1000)
            method, path = self._client["method"], self._client["path"]
            request = present({**matched, "query": self._client["query"]})
            write_line("info", {
                **self._fields, "request_id": self._request_id, "method": method, "path": path,
                "request": request, "status_code": status, "duration_ms": duration_ms,
            })
        except Exception:
            pass  # A logging failure must never affect the response.


class RequestEventMiddleware:
    """One line per request, written once the response is ready, whatever happened."""

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        request.log = RequestLog(request.request_id, read_request(request))
        response = self.get_response(request)
        request.log.write(response.status_code, matched_route(request))
        return response

    def process_exception(self, request, exception):
        """A view raised: record it. Returning None lets Django (or the app) answer with its 500."""
        request.log.fail(exception)
        return None
```

**DRF exception handler.** It lets DRF answer as before, and records the exception:

```python
from rest_framework.views import exception_handler as drf_exception_handler


def exception_handler(exc, context):
    """DRF answers its own exceptions inside the view, so the middleware never sees them: record them here."""
    response = drf_exception_handler(exc, context)
    if response is not None:
        context["request"].log.fail(exc)
    return response
```

If the app already has its own `EXCEPTION_HANDLER`, call it instead of DRF's default
on the first line, and keep everything else it does.

If the chosen logger isn't option 1, change only the `write_line(...)` call. Do not
read bodies or touch the response.

Its test, next to it (pytest-django; with Django's `TestCase`, keep the same cases):

```python
import logging
import random

import pytest
from django.test import Client


@pytest.fixture
def lines(monkeypatch):
    """Every line written during the test, at any level. Later phases add levels and
    sampling: a draw of 0 keeps every line, so these tests hold through them."""
    monkeypatch.setattr(random, "random", lambda: 0.0)
    captured = []

    class Collect(logging.Handler):
        def emit(self, record):
            captured.append(record.fields)

    handler = Collect()
    quiet = logging.getLogger("quiet")
    quiet.addHandler(handler)
    yield lambda: captured
    quiet.removeHandler(handler)


def test_one_line_with_route_params_and_query(lines):
    response = Client().get("/plain/abc?page=2")
    [line] = lines()
    assert line["request_id"] == response.headers["x-request-id"]
    assert line["status_code"] == 200
    assert line["request"]["route"] == "/plain/<slug:slug>"
    assert line["request"]["params"] == {"slug": "abc"}
    assert line["request"]["query"] == {"page": "2"}


def test_an_error_is_on_the_line_with_the_status_the_client_got(lines):
    Client(raise_request_exception=False).get("/plain-boom")
    [line] = lines()
    assert line["status_code"] == 500
    assert line["error"]["message"] == "plain fail"


def test_a_redirect_is_logged_with_its_own_status(lines):
    Client().get("/go")
    assert lines()[0]["status_code"] == 302


def test_an_unknown_route_gets_one_line_with_no_route(lines):
    Client().get("/nope?q=1")
    [line] = lines()
    assert line["status_code"] == 404
    assert line["request"]["query"] == {"q": "1"}
    assert "route" not in line["request"]
```

## Step 3 — Register it
In settings:

```python
MIDDLEWARE = [
    "<request id module>.RequestIdMiddleware",
    "<request event module>.RequestEventMiddleware",
    # … the app's middleware, unchanged
]

REST_FRAMEWORK = {
    # … the app's settings, unchanged
    "EXCEPTION_HANDLER": "<drf module>.exception_handler",
}
```

Both middlewares go first, so they time and see every request, including those other
middleware reject.

Server access logs repeat the request line and print the full URL, query secrets
included: turn them off. `runserver`'s is silenced in `LOGGING` (the layout phase); for
gunicorn, drop `--access-logfile` (or set `accesslog = None`); for uvicorn, pass
`--no-access-log`.

Existing project: remove the request-logging middleware and "request started/finished"
lines from Step 1 that only repeat what this line now has (method, path, status,
duration). Leave lines that carry anything else: the breadcrumbs phase moves that into
the line.

## Done when
- The test passes.
- A 200, a redirect, a DRF `ValidationError`, a DRF `NotFound`, an exception in a
  view and an unknown route each print exactly one line with `request_id` and the
  status the client got, and the response's `x-request-id` header matches it.
- `path` has no query string; the query is under `request.query`, and route params
  under `request.params`.
- An unknown route's line shows its path and query, and no route.
- Note any streaming responses (`duration_ms` covers until the view returns).
Stop. Show the diff and the lines.
