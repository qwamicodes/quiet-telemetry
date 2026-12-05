# quiet · Django · Tail sampling

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Goal
Busy apps write fewer lines without losing the ones that matter. The decision is made
when the request ends (tail sampling), once its status, duration and errors are known:

| Line | Kept | `sample_reason` |
|---|---|---|
| Failed (any 4xx or 5xx) or has an error, including one handled with `log.capture` | always | `error` |
| Slow (`duration_ms` ≥ `SLOW_MS`) | always | `slow_request` |
| A vital operation (the view's `keep`, or `log.keep()`) | always | `vital_operation_sampled` |
| A clean, ordinary success | at `SAMPLE_RATE` | `sampled`, with `sample_rate` |
| No route matched (bots probing `/wp-admin`, `/.env`) | always, or at its own rate | `error`, or `sampled` with `sample_rate` |

A line that isn't kept is not written (`dropped`). Every written line says why it was
kept in `sample_reason`, which quiet shows with the line.

A `sampled` line also carries `sample_rate`: the share it was kept at (`0.1` keeps 10%).
quiet counts it as 1 ÷ `sample_rate` lines, so request counts and error rates stay true
however many lines are dropped.

Dropped lines are gone: quiet can't show, search or count them. Only clean successes
(and, if chosen, unmatched routes) can be dropped, so anything worth investigating is
always there.

Not in this phase: jobs, request/response bodies.

## Step 1 — Look first
List (file:line):
- any sampling already in place (a sample rate, a "skip logging" flag, log filters);
- the busiest routes, if the codebase or its docs show them (health checks, polling,
  webhooks);
- the flows from the Flows section of `docs/logging.md`.
Stop.

## Step 2 — Choose
Ask the user to select one for each:

**Clean successes**: what share of ordinary, clean successes to keep.
100% (keep every line: sampling is off) · 50% · 25% · 10% · 5% · 1%

**No route matched**: these are 404s from scanners and bots, often most of an
internet-facing app's errors.
1. **Keep all**: they stay errors like any other 404. quiet can mute them in the
   stream (still stored, hidden from view).
2. **Keep a share**: write them at their own rate (the user picks the %). A 404 thrown
   by a matched route, such as an order that doesn't exist, is still always kept.

**Always kept**: operations that must never be sampled away, even when clean.
1. **None**: only failures and slow requests are always kept.
2. **`keep` and `log.keep()`**: a view gets `@keep()` (function views) or `keep = True`
   (class views), next to its `flow`, when it always matters (a refund, an admin
   change). A view calls `request.log.keep()` when it only knows while running (a
   payment above a set amount).

Stop.

## Step 3 — Constants
Update `SAMPLE_RATE` (it is already there from the layout phase), and add
`UNMATCHED_SAMPLE_RATE` if "keep a share" was selected:

```python
SAMPLE_RATE = 0.1            # share of clean successes kept, 1.0 = every line
UNMATCHED_SAMPLE_RATE = 0.05  # "keep a share" only
```

## Step 4 — Sampling helper
Add a sampling module next to the request event module (propose the name if the Layout
doesn't list one):

```python
import random as randomness

from <constants module> import SAMPLE_RATE, SLOW_MS, UNMATCHED_SAMPLE_RATE


def draw(random, rate: float) -> str:
    """Keep a line at this rate: `sampled`, or `dropped`."""
    if random() < rate:
        return "sampled"
    return "dropped"


def evaluate_sampling(status: int | None, duration_ms: int, has_error: bool, unmatched: bool, forced: bool,
                      random=None) -> str:
    """Write this line, and why? Decided when the request ends (tail sampling), so every failure,
    slow request and vital operation is kept, and only ordinary clean successes are thinned out.
    `dropped` means the line is not written."""
    if random is None:
        random = randomness.random
    if unmatched:
        return draw(random, UNMATCHED_SAMPLE_RATE)
    if has_error or (status is not None and status >= 400):
        return "error"
    if duration_ms >= SLOW_MS:
        return "slow_request"
    if forced:
        return "vital_operation_sampled"
    return draw(random, SAMPLE_RATE)


def sampling_fields(sample_reason: str, unmatched: bool) -> dict:
    """`sample_reason` for a written line, plus `sample_rate` on a drawn (`sampled`) one: the share it
    was kept at, so quiet can count it as 1 ÷ `sample_rate` lines."""
    if sample_reason != "sampled":
        return {"sample_reason": sample_reason}
    return {"sample_reason": sample_reason, "sample_rate": UNMATCHED_SAMPLE_RATE if unmatched else SAMPLE_RATE}
```

Keep only what was selected: with "keep all" unmatched routes, remove `unmatched` and
its line (they then reach the `error` rule), and `sampling_fields` writes `SAMPLE_RATE`
for every sampled line; with "none" always kept, remove `forced` and its line.

Its test, next to it. `random` is passed in so the test controls the draw:

```python
import pytest

from <constants module> import SAMPLE_RATE, SLOW_MS, UNMATCHED_SAMPLE_RATE
from <sampling module> import evaluate_sampling, sampling_fields

CLEAN = {"status": 200, "duration_ms": 5, "has_error": False, "unmatched": False, "forced": False}


def lucky():
    return 0.0       # a draw that is always kept


def unlucky():
    return 0.999999  # a draw that is kept only at 100%


def test_failures_are_always_kept():
    assert evaluate_sampling(**{**CLEAN, "status": 500}, random=unlucky) == "error"
    assert evaluate_sampling(**{**CLEAN, "status": 404}, random=unlucky) == "error"
    assert evaluate_sampling(**{**CLEAN, "has_error": True}, random=unlucky) == "error"


def test_slow_requests_are_always_kept():
    assert evaluate_sampling(**{**CLEAN, "duration_ms": SLOW_MS}, random=unlucky) == "slow_request"


def test_vital_operations_are_always_kept():
    assert evaluate_sampling(**{**CLEAN, "forced": True}, random=unlucky) == "vital_operation_sampled"


def test_a_clean_success_is_kept_at_sample_rate():
    assert evaluate_sampling(**CLEAN, random=lucky) == "sampled"


@pytest.mark.skipif(SAMPLE_RATE >= 1, reason="every line is kept at 100%")
def test_a_clean_success_can_be_dropped():
    assert evaluate_sampling(**CLEAN, random=unlucky) == "dropped"


# Unmatched routes at their own rate (option 2 only)
def test_an_unmatched_route_is_kept_at_its_own_rate():
    assert evaluate_sampling(**{**CLEAN, "status": 404, "unmatched": True}, random=lucky) == "sampled"


@pytest.mark.skipif(UNMATCHED_SAMPLE_RATE >= 1, reason="every line is kept at 100%")
def test_an_unmatched_route_can_be_dropped():
    assert evaluate_sampling(**{**CLEAN, "status": 404, "unmatched": True}, random=unlucky) == "dropped"


def test_a_sampled_line_carries_the_rate_it_was_kept_at():
    assert sampling_fields("sampled", unmatched=False) == {"sample_reason": "sampled", "sample_rate": SAMPLE_RATE}
    assert sampling_fields("sampled", unmatched=True)["sample_rate"] == UNMATCHED_SAMPLE_RATE
    assert sampling_fields("error", unmatched=False) == {"sample_reason": "error"}
```

## Step 5 — Use it in the request event
The request event module after this phase, in full. Compared with before, it imports
`evaluate_sampling`; adds `keep` to `RequestLog` and the `Log` type, with a `_kept`
flag; adds `@keep()` and `kept` next to the flow helpers and reads them in
`process_view`; and in `write` decides whether to write the line, adding
`sample_reason` to it:

```python
import time
from typing import Any, Protocol

from <errors module> import error_fields
from <fields module> import add_fields
from <level module> import level_for
from <logger module> import write as write_line
from <redact module> import redact
from <sampling module> import evaluate_sampling, sampling_fields
from <request context module> import matched_route, read_request


def present(values: dict) -> dict:
    """Only the entries that have a value, so empty ones stay off the line."""
    return {key: value for key, value in values.items() if value is not None}


class Log(Protocol):
    """What views and services use. A job's log has the same methods, so services work in both."""

    def add(self, entity: str, data: Any) -> bool: ...

    def capture(self, error: BaseException) -> None: ...

    def keep(self) -> None: ...


class RequestLog:
    """One request's line: built as the request runs, written once when the response is ready."""

    def __init__(self, request_id: str, client: dict):
        self._start = time.perf_counter()
        self._request_id = request_id
        self._client = client
        self._fields: dict = {}
        self._written = False
        self._handled = False
        self._kept = False

    def add(self, entity: str, data: Any) -> bool:
        """Add to an entity on this request's line; a second add merges into it."""
        return add_fields(self._fields, entity, data)

    def capture(self, error: BaseException) -> None:
        """Record an error you handled; the request can still succeed."""
        self._fields["error"] = error_fields(error)
        self._handled = True

    def keep(self) -> None:
        """Always keep this line, whatever the sample rate (from the view's `keep`, or in a view)."""
        self._kept = True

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
            unmatched = status == 404 and "route" not in matched
            sample_reason = evaluate_sampling(
                status, duration_ms,
                has_error="error" in self._fields,
                unmatched=unmatched,
                forced=self._kept,
            )
            if sample_reason == "dropped":
                return
            method, path = self._client["method"], self._client["path"]
            arrived = {key: value for key, value in self._client.items() if key not in ("method", "path")}
            request = present({**matched, **arrived})
            write_line(level, redact({
                **self._fields, "request_id": self._request_id, "method": method, "path": path,
                "request": request, "status_code": status, "duration_ms": duration_ms,
                **sampling_fields(sample_reason, unmatched),
            }))
        except Exception:
            pass  # A logging failure must never affect the response.


def flow(name: str):
    """Names a function view's flow: `@flow("create_order")`, above `@api_view`."""
    def name_view(view):
        view.flow = name
        return view
    return name_view


def keep():
    """Always keeps a function view's lines: `@keep()`, above `@api_view`."""
    def keep_view(view):
        view.keep = True
        return view
    return keep_view


def kept(view_func) -> bool:
    """Whether the view is always kept: `@keep()` on a function, or `keep = True` on a class."""
    if getattr(view_func, "keep", False):
        return True
    return getattr(view_class_of(view_func), "keep", False) is True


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
        """Before the view runs (and before DRF validates), so a rejected input still has its flow and is kept."""
        name = flow_of(view_func, request.method)
        if name:
            request.log.set_flow(name)
        if kept(view_func):
            request.log.keep()
        return None

    def process_exception(self, request, exception):
        """A view raised: record it. Returning None lets Django (or the app) answer with its 500."""
        request.log.fail(exception)
        return None
```

The decision runs after `level_for` and before `redact`, so a dropped line costs no
redaction work. Unmatched routes are told apart by `matched_route`: it returns no route
when nothing in `urls.py` matched, so a 404 raised by a view is never treated as noise.
`process_view` runs before DRF validates, so a view marked `keep` is kept even when its
input is rejected (as an `error`).

Keep what earlier phases chose (`set_flow`, `client_request_id`). Edit the existing
module to match; don't replace code the user added since. With "none" always kept,
leave out `keep`, `kept`, the `_kept` flag and `keep` in the `Log` type, and pass
`forced=False`.

## Step 6 — Use it in the views
"`keep` and `log.keep()`" only. List the views to mark and the views that should call
`request.log.keep()`, each with why.
Stop. The user confirms the list.

Then add them. A view that always matters:

```python
from <request event module> import flow, keep


@flow("refund_payment")
@keep()
@api_view(["POST"])
def refund(request):
    …


class AdminSettings(APIView):
    flow = "update_settings"
    keep = True
    …
```

A view that only knows while running:

```python
def create(self, request):
    payment = charge(request.log, request.data)
    if payment.amount_minor >= LARGE_PAYMENT_MINOR:   # the threshold lives in the constants module
        request.log.keep()
    return Response(PaymentSerializer(payment).data, status=201)
```

Record the choices in a **Sampling** section in `docs/logging.md`: the rates, how
unmatched routes are handled, and the views that keep their lines.

## Done when
- The sampling test passes, and the request event tests still pass (they keep every
  line with a draw of 0).
- Send 200 requests to a clean route: about `SAMPLE_RATE` of them print a line, each
  with `"sample_reason": "sampled"` and `"sample_rate"` set to `SAMPLE_RATE`.
- A failing request, a handled error and (if selected) a kept view and a `log.keep()`
  view print a line every time, with `error` or `vital_operation_sampled`. A kept view
  whose input is rejected prints as `error`.
- "Keep a share" only: 200 requests to an unknown path print about
  `UNMATCHED_SAMPLE_RATE` of them; a 404 raised by a view prints every time.
Stop. Show the diff, the counts and one line of each kind.
