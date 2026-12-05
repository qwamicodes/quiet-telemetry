# quiet · Django · Job event

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Python 3.13,
Celery 5.7 and RQ 3.0.

## Goal
Every job attempt writes one line, like a request does: what the job was working on
(`log.add`), how the attempt ended, and whether the queue will try again. A job enqueued
by a request carries that request's `request_id`, so quiet shows the request and its
jobs as one flow, retries included:

| Field | What it says |
|---|---|
| `flow`, `queue`, `job_id` | which job; one `job_id` for all its attempts |
| `attempt` | 1 for the first try |
| `request_id` | the request that enqueued it (none for a job nothing enqueued) |
| `queue_wait_ms` | how long it waited before starting, when the queue says |
| `retry: {retries_left}` | it failed and the queue will retry it |
| `final: true` | it failed and the queue will not retry it |

The level and sampling rules are the same as for requests: a failed attempt is
`error`, and is always kept. A success after a retry is always kept too, so the line
shows how the job recovered.

Services written for requests take `log: Log`; a job's log has the same `add`,
`capture` and `keep`, so the same services work in jobs unchanged.

This phase builds the job line; the queue workers phase connects it to the queue.

Not in this phase: connecting the queue's workers, scheduled runs, request/response
bodies.

## Step 1 — Jobs in this project
Read the jobs answer in the Layout section of `docs/logging.md`.

- **A queue is in use** (Celery, RQ): use it. Do not suggest switching.
- **Only scheduled runs** (management commands run by cron or a systemd timer,
  APScheduler): this phase still runs, because the scheduled runs phase uses the job
  event; skip only Step 2's queue questions. The queue workers phase is skipped.
- **"none"**: stop here and tell the user this phase, the queue workers phase and the
  scheduled runs phase are skipped.
- **"planned"**: ask the user to select one, then stop:

  Queues (work triggered by requests, with retries):
  1. **Celery** (Redis or RabbitMQ): the most widely used. Also runs schedules with
     Celery beat, through its workers.
  2. **RQ** (Redis, with django-rq): simpler, fewer settings.

  Schedules only (no queue):
  3. **Management commands** run by cron, a systemd timer or the platform's scheduler.
  4. **APScheduler**: schedules inside a long-running process.

  Installing the selected system is the user's call: confirm before adding it.
  Record the choice in the Layout section.

If the Layout has no jobs answer (the layout phase ran before this step existed),
ask the layout phase's jobs question first.

## Step 2 — Look first
List (file:line):
- every task (`@shared_task`, `@app.task`, RQ job functions) and its worker setup;
- each task's retry settings (`max_retries`, `autoretry_for`, `retry=Retry(...)`);
- every place a task is enqueued, and whether it runs inside a request, a task or neither;
- existing task logging (Celery signals, logs inside tasks).
Then propose a flow name for each task, with the flow phase's naming rules
(`settle_dealer_payout`, `send_receipt_email`).
Stop. The user reviews the names. Add them to the Flows section of `docs/logging.md`
(queue, task, flow).

## Step 3 — Choose
Ask the user to select one:

**Slow jobs**: jobs usually run longer than requests, so a job has its own threshold
for `warn` and for always keeping it.
1. **Same as requests** (`SLOW_MS`).
2. **Its own** (the user picks the time, such as 30 seconds).

Stop.

## Step 4 — Constants
Add to the constants module:

```python
JOB_SLOW_MS = 30_000  # "same as requests": SLOW_MS
```

## Step 5 — Failures and the slow threshold in the level and sampling helpers
Jobs have no HTTP status, and their own slow threshold. The level helper after this
change, in full:

```python
from <constants module> import SLOW_MS


def level_for(status: int | None, duration_ms: int, handled_error: bool,
              failed: bool = False, slow_ms: int = SLOW_MS) -> str:
    """How did this request or job attempt go?
    - error: it didn't do what was asked (any 4xx or 5xx, or a failed attempt)
    - warn:  it worked, but not cleanly (an error was handled, or it was slow)
    - info:  it worked cleanly
    """
    if failed or (status is not None and status >= 400):
        return "error"
    if handled_error:
        return "warn"
    if duration_ms >= slow_ms:
        return "warn"
    return "info"
```

And the sampling helper, in full:

```python
import random as randomness

from <constants module> import SAMPLE_RATE, SLOW_MS, UNMATCHED_SAMPLE_RATE


def draw(random, rate: float) -> str:
    """Keep a line at this rate: `sampled`, or `dropped`."""
    if random() < rate:
        return "sampled"
    return "dropped"


def evaluate_sampling(status: int | None, duration_ms: int, has_error: bool, unmatched: bool, forced: bool,
                      random=None, slow_ms: int = SLOW_MS) -> str:
    """Write this line, and why? Decided when the request ends (tail sampling), so every failure,
    slow request and vital operation is kept, and only ordinary clean successes are thinned out.
    `dropped` means the line is not written."""
    if random is None:
        random = randomness.random
    if unmatched:
        return draw(random, UNMATCHED_SAMPLE_RATE)
    if has_error or (status is not None and status >= 400):
        return "error"
    if duration_ms >= slow_ms:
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

Requests pass neither `failed` nor `slow_ms`, so they behave exactly as before. Add these
tests next to the existing ones:

```python
def test_a_failed_job_attempt_is_an_error():
    assert level_for(None, 5, False, failed=True) == "error"


def test_jobs_use_their_own_slow_threshold():
    assert level_for(None, SLOW_MS, False, slow_ms=SLOW_MS * 10) == "info"
    assert level_for(None, SLOW_MS * 10, False, slow_ms=SLOW_MS * 10) == "warn"
```

```python
def test_jobs_use_their_own_slow_threshold():
    assert evaluate_sampling(**{**CLEAN, "duration_ms": SLOW_MS * 10}, random=unlucky, slow_ms=SLOW_MS * 10) == "slow_request"
    assert evaluate_sampling(**{**CLEAN, "duration_ms": SLOW_MS}, random=lucky, slow_ms=SLOW_MS * 10) == "sampled"
```

Keep what the sampling phase chose: if it removed `unmatched` or `forced`, leave them out
of both the helper and the job event below.

## Step 6 — Job event
Add a job event module next to the request event module (propose the name if the
Layout doesn't list one). It is the job's version of the request event: one log per
attempt, written once when the attempt ends. `run_job` is a context manager, so a task's
body goes inside `with run_job(…) as log:`:

```python
import time
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

from <constants module> import JOB_SLOW_MS
from <errors module> import error_fields
from <fields module> import add_fields
from <level module> import level_for
from <logger module> import write as write_line
from <redact module> import redact
from <sampling module> import evaluate_sampling, sampling_fields


@dataclass
class JobAttempt:
    """What the job system says about one attempt."""

    flow: str
    queue: str
    job_id: str
    attempt: int                      # 1 for the first attempt
    retries_left: int | None          # retries the queue will still make if this one fails; None: none
    queue_wait_ms: int | None = None  # how long the attempt waited in the queue before it started
    request_id: str | None = None     # the request that enqueued the job, if one did


def request_id_of(metadata) -> str | None:
    """The id of the request that enqueued the job, from the job's metadata."""
    if not isinstance(metadata, dict):
        return None
    request_id = metadata.get("request_id")
    if not isinstance(request_id, str) or not request_id:
        return None
    return request_id


class JobLog:
    """One attempt's line: built as the attempt runs, written once when it ends."""

    def __init__(self, attempt: JobAttempt):
        self._start = time.perf_counter()
        self._attempt = attempt
        self._fields: dict = {}
        self._handled = False
        self._kept = False
        self._failed = False

    def add(self, entity: str, data: Any) -> bool:
        """Add to an entity on this attempt's line; a second add merges into it."""
        return add_fields(self._fields, entity, data)

    def capture(self, error: BaseException) -> None:
        """Record an error you handled; the attempt can still succeed."""
        self._fields["error"] = error_fields(error)
        self._handled = True

    def keep(self) -> None:
        """Always keep this line, whatever the sample rate."""
        self._kept = True

    def fail(self, error: BaseException, final: bool) -> None:
        """Helper only: record the error the attempt failed with, and whether the queue will retry it."""
        self._fields["error"] = error_fields(error)
        self._failed = True
        retries_left = self._attempt.retries_left
        if final or not retries_left:
            self._fields["final"] = True
        else:
            self._fields["retry"] = {"retries_left": retries_left}

    def write(self) -> None:
        """Helper only: write the attempt's line."""
        try:
            attempt = self._attempt
            duration_ms = round((time.perf_counter() - self._start) * 1000)
            level = level_for(None, duration_ms, self._handled, failed=self._failed, slow_ms=JOB_SLOW_MS)
            sample_reason = evaluate_sampling(
                None, duration_ms,
                has_error="error" in self._fields,
                unmatched=False,
                forced=self._kept or attempt.attempt > 1,  # a success after a retry is always kept
                slow_ms=JOB_SLOW_MS,
            )
            if sample_reason == "dropped":
                return
            line = {
                **self._fields, "request_id": attempt.request_id, "flow": attempt.flow, "queue": attempt.queue,
                "job_id": attempt.job_id, "attempt": attempt.attempt, "queue_wait_ms": attempt.queue_wait_ms,
                "duration_ms": duration_ms, **sampling_fields(sample_reason, False),
            }
            write_line(level, redact({key: value for key, value in line.items() if value is not None}))
        except Exception:
            pass  # A logging failure must never affect the job.


def never_final(error: BaseException) -> bool:
    return False


@contextmanager
def run_job(attempt: JobAttempt, is_final=never_final):
    """Run one attempt and write its line, whatever happens. The exception is re-raised, so the
    queue still retries or fails the job exactly as before:

        with run_job(celery_attempt(self, "settle_dealer_payout"), celery_is_final(self)) as log:
            settle_payout(log, data)
    """
    log = JobLog(attempt)
    try:
        yield log
    except BaseException as error:
        log.fail(error, is_final(error))
        raise
    finally:
        log.write()
```

`JobAttempt` takes `retries_left` rather than a maximum, because that is what every
queue can tell: Celery from `max_retries`, RQ directly.

Its test, next to it:

```python
import logging
import random

import pytest

from <job event module> import JobAttempt, run_job


@pytest.fixture
def lines(monkeypatch):
    """Every line written, with its level. A draw of 0 keeps every line."""
    monkeypatch.setattr(random, "random", lambda: 0.0)
    captured = []

    class Collect(logging.Handler):
        def emit(self, record):
            captured.append({"level": record.levelname, **record.fields})

    handler = Collect()
    quiet = logging.getLogger("quiet")
    quiet.addHandler(handler)
    yield captured
    quiet.removeHandler(handler)


def attempt(number: int, retries_left: int | None) -> JobAttempt:
    return JobAttempt(flow="settle_dealer_payout", queue="payouts", job_id="job-1",
                      attempt=number, retries_left=retries_left, request_id="req-1")


def test_a_failed_attempt_with_retries_left_says_a_retry_is_coming_and_reraises(lines):
    with pytest.raises(TimeoutError):
        with run_job(attempt(1, 2)):
            raise TimeoutError("paystack timeout")
    [line] = lines
    assert line["level"] == "ERROR"
    assert line["retry"] == {"retries_left": 2}
    assert line["error"]["message"] == "paystack timeout"
    assert (line["flow"], line["queue"], line["job_id"], line["attempt"], line["request_id"]) == (
        "settle_dealer_payout", "payouts", "job-1", 1, "req-1")


def test_the_last_attempt_is_final(lines):
    with pytest.raises(TimeoutError):
        with run_job(attempt(3, 0)):
            raise TimeoutError("x")
    assert lines[0]["final"] is True
    assert "retry" not in lines[0]


def test_an_error_the_queue_never_retries_is_final_on_any_attempt(lines):
    with pytest.raises(ValueError):
        with run_job(attempt(1, 2), lambda error: True):
            raise ValueError("dealer closed")
    assert lines[0]["final"] is True


def test_a_success_after_a_retry_is_always_kept_with_its_breadcrumbs(lines):
    with run_job(attempt(2, 1)) as log:
        log.add("payout", {"status": "sent"})
    [line] = lines
    assert line["payout"] == {"status": "sent"}
    assert line["sample_reason"] == "vital_operation_sampled"
```

## Done when
- The level, sampling and job event tests pass.
- Requests still print the same lines as before (their level and sampling are unchanged).
Stop. Show the diff and the test output.
