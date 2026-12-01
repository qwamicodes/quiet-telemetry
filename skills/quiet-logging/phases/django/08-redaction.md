# quiet · Django · Redaction

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Goal
No secret ever reaches the line, wherever it was added: the request's query or
headers, `log.add` data, or error details. The request is read raw when it arrives
(and stays raw in `request.headers` for app code); redaction runs once on the whole line, just
before it is written. Any key whose words match `REDACT_KEYS` becomes `"[REDACTED]"`,
at any depth.

quiet also redacts credentials when it receives a line. That is a second line of
defence, not a reason to skip this one.

Not in this phase: sampling, jobs, request/response bodies.

## Step 1 — Look first
List any redaction already configured (pino `redact`, custom scrubbers), file:line.
Stop.

Redact keys are not a choice: this phase sets the standard credentials in Step 2. The
app's own secret names (a PIN, an OTP, a national id number…) are the user's to add to
`REDACT_KEYS` later; do not search the codebase for them.

## Step 2 — Constants
Update `REDACT_KEYS` in the constants module (it is already there from the layout phase):

```python
# Standard credentials. Add the app's own secret names (pin, otp, national id…) here.
REDACT_KEYS = [
    "authorization", "cookie", "password", "passwd", "token", "api_key", "secret",
    "private_key", "credential", "credentials", "card_number", "cvv",
]
```

## Step 3 — Redaction
Add a redact module next to the request event module (propose the name if the Layout
doesn't list one):

```python
import re

from <constants module> import REDACT_KEYS

CAMEL = re.compile(r"([a-z0-9])([A-Z])")
SEPARATORS = re.compile(r"[^a-z0-9]+")


def words(key: str) -> list[str]:
    """Split a key into lowercase words: "accessToken" → access, token; "x-api-key" → x, api, key."""
    return [word for word in SEPARATORS.split(CAMEL.sub(r"\1 \2", key).lower()) if word]


SECRETS = [words(key) for key in REDACT_KEYS]


def contains(key_words: list[str], secret: list[str]) -> bool:
    """Whether `secret`'s words appear in `key_words`, whole and in order."""
    size = len(secret)
    return any(key_words[start:start + size] == secret for start in range(len(key_words) - size + 1))


def is_secret(key: str) -> bool:
    """A key is secret when its words contain one of REDACT_KEYS as whole words, in order."""
    key_words = words(key)
    return any(contains(key_words, secret) for secret in SECRETS)


def redact(value, path=frozenset()):
    """A copy of a value with every secret key's value replaced by "[REDACTED]", at any depth."""
    if not isinstance(value, (dict, list)):
        return value
    if id(value) in path:
        return "[CIRCULAR]"
    inner = path | {id(value)}
    if isinstance(value, list):
        return [redact(item, inner) for item in value]
    copy = {}
    for key, item in value.items():
        if is_secret(str(key)):
            copy[key] = "[REDACTED]"
        else:
            copy[key] = redact(item, inner)
    return copy
```

Keys match by whole words: `secret` redacts `client_secret` but not `secretary`, and
`token` redacts `refresh_token` (and also `token_count`). Its test, next to it:

```python
from <redact module> import redact

R = "[REDACTED]"


def test_replaces_secret_keys_at_any_depth():
    assert redact({"user": {"id": "u1", "password": "p", "profile": {"api_key": "k", "refresh_token": "t"}}}) == {
        "user": {"id": "u1", "password": R, "profile": {"api_key": R, "refresh_token": R}},
    }


def test_matches_key_variants():
    assert redact({"accessToken": "a", "x-api-key": "b", "Authorization": "c", "client_secret": "d", "set-cookie": "e"}) == {
        "accessToken": R, "x-api-key": R, "Authorization": R, "client_secret": R, "set-cookie": R,
    }


def test_redacts_inside_lists_and_leaves_other_values_alone():
    assert redact({"list": [{"token": "t"}, {"name": "ok", "count": 2}]}) == {"list": [{"token": R}, {"name": "ok", "count": 2}]}


def test_survives_circular_data():
    loop = {"id": "x"}
    loop["self"] = loop
    assert redact(loop) == {"id": "x", "self": "[CIRCULAR]"}


def test_matches_whole_words_only():
    assert redact({"secretary": "Ama", "keyboard": "qwerty", "card_type": "visa", "secret_key": "s", "card_number": "n"}) == {
        "secretary": "Ama", "keyboard": "qwerty", "card_type": "visa", "secret_key": R, "card_number": R,
    }
```

## Step 4 — The request event
The request event module after this phase, in full. Compared with before, it imports
`redact` and wraps the whole line in it before writing:

```python
import time
from typing import Any, Protocol

from <errors module> import error_fields
from <fields module> import add_fields
from <level module> import level_for
from <logger module> import write as write_line
from <redact module> import redact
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
            arrived = {key: value for key, value in self._client.items() if key not in ("method", "path")}
            request = present({**matched, **arrived})
            write_line(level, redact({
                **self._fields, "request_id": self._request_id, "method": method, "path": path,
                "request": request, "status_code": status, "duration_ms": duration_ms,
            }))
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

Keep what earlier phases chose (the `flow` helpers and `set_flow`, `client_request_id`).
Edit the existing module to match; don't replace code the user added since.

Existing project: keep any existing log filters that scrub secrets as well; this one
covers the whole line regardless of logger.

## Done when
- The redaction test passes.
- Show one line where the query, a header, `log.add` data and error `details` all hold
  a secret-like key (such as `?token=…`, `Authorization`, a `password`, a `secret_key`):
  every one shows `"[REDACTED]"`.
Stop. Show the diff and the lines.
