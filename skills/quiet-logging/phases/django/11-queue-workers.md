# quiet · Django · Queue workers

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Python 3.13,
Celery 5.7 and RQ 3.0, on Redis.

## Goal
Each task runs every attempt inside `run_job` from the job event phase, so every
attempt writes its line. Tasks enqueued by a request carry its `request_id`, and quiet
shows the request and its tasks, retries included, as one flow.

The request id travels as task metadata (a Celery header, RQ's `meta`), not in the
task's arguments: the task's own signature doesn't change.

Not in this phase: scheduled runs without a queue, request/response bodies.

## Step 1 — Look first
Skip this phase if the project has no queue (the Layout's jobs answer).
Read the Flows section of `docs/logging.md` for the task flow names, and list
(file:line) each task and each place one is enqueued, as the job event phase found them.
Stop.

## Step 2 — The queue's attempt
Add the selected queue's module next to the job event module. It reads the attempt from
the queue's own fields. Only the selected one:

**Celery**

```python
from celery.exceptions import Retry

from <job event module> import JobAttempt, request_id_of


def retries_left(task) -> int | None:
    """Retries Celery will still make if this attempt fails. None when the task never retries."""
    if task.max_retries is None:
        return None
    return max(0, task.max_retries - task.request.retries)


def queue_of(task) -> str:
    """The queue the task came from: its routing key, or Celery's default queue."""
    delivery = task.request.delivery_info
    if not delivery or not delivery.get("routing_key"):
        return "celery"
    return delivery["routing_key"]


def celery_attempt(task, flow: str) -> JobAttempt:
    """One Celery attempt (`bind=True` gives the task as `self`), in quiet's job fields."""
    return JobAttempt(
        flow=flow,
        queue=queue_of(task),
        job_id=task.request.id,
        attempt=task.request.retries + 1,
        retries_left=retries_left(task),
        request_id=request_id_of({"request_id": task.request.get("request_id")}),
    )


def celery_is_final(task):
    """Whether Celery will retry this error: only `autoretry_for` errors are retried."""
    def is_final(error: BaseException) -> bool:
        if isinstance(error, Retry):
            return False
        if not task.autoretry_for:
            return True
        return not isinstance(error, tuple(task.autoretry_for))
    return is_final
```

**RQ**

```python
from rq.job import Job

from <job event module> import JobAttempt, request_id_of


def next_attempt(job: Job) -> int:
    """RQ counts retries left, not attempts: count them in the job's meta."""
    attempt = job.meta.get("attempt", 0) + 1
    job.meta["attempt"] = attempt
    job.save_meta()
    return attempt


def first_attempt_wait_ms(job: Job, attempt: int) -> int | None:
    """How long the first attempt waited before it started. A retry's wait includes its delay."""
    if attempt != 1 or not job.enqueued_at or not job.started_at:
        return None
    return round((job.started_at - job.enqueued_at).total_seconds() * 1000)


def rq_attempt(job: Job, flow: str) -> JobAttempt:
    """One RQ attempt (`get_current_job()` inside the job), in quiet's job fields."""
    attempt = next_attempt(job)
    return JobAttempt(
        flow=flow,
        queue=job.origin,
        job_id=job.id,
        attempt=attempt,
        retries_left=job.retries_left,
        queue_wait_ms=first_attempt_wait_ms(job, attempt),
        request_id=request_id_of(job.meta),
    )
```

RQ tells how many retries are left but not which attempt this is, so `rq_attempt` counts
attempts in the job's `meta`.

## Step 3 — Use it
**Enqueue with the request id**, as metadata. Where a request enqueues a task:

```python
# Celery: a header
settle_dealer_payout.apply_async((data,), headers={"request_id": request.request_id})

# RQ: the job's meta
queue.enqueue(settle_dealer_payout, data, retry=Retry(max=2), meta={"request_id": request.request_id})
```

A task that enqueues another passes its own request id on (`self.request.get("request_id")`
in Celery, `get_current_job().meta.get("request_id")` in RQ). Where tasks are enqueued with
`.delay(...)`, switch only those from requests to `.apply_async(..., headers=…)`.

**Run each attempt inside `run_job`.** In each task, the body goes inside the `with`, and
`log` is passed to services, as views do:

```python
# Celery: bind=True gives the task as `self`
@shared_task(bind=True, max_retries=3, autoretry_for=(TimeoutError, ConnectionError))
def settle_dealer_payout(self, data):
    with run_job(celery_attempt(self, "settle_dealer_payout"), celery_is_final(self)) as log:
        settle_payout(log, data)


# RQ
def settle_dealer_payout(data):
    with run_job(rq_attempt(get_current_job(), "settle_dealer_payout")) as log:
        settle_payout(log, data)
```

- **Celery**: let errors leave the `with` and retry them with `autoretry_for`.
  `celery_is_final` reads `autoretry_for`, so an error Celery won't retry is `final` on
  any attempt. A task that calls `self.retry(exc=error)` itself: call it after the `with`,
  so the line records the original error.
- **RQ** retries every error until `retries_left` runs out, so the last attempt is
  `final`.
- Add breadcrumbs in the task and services with `log.add`, following the Entities
  section of `docs/logging.md`. Handled errors use `log.capture`.

Existing project: remove Celery signal handlers (`task_prerun`, `task_failure`…) and logs
inside tasks from Step 1 that only repeat what the line now has. Leave the rest.

## Done when
- A request that enqueues a task prints its line, then the task's line with the same
  `request_id`.
- A task that fails twice then succeeds prints three lines with one `job_id`: attempts
  1 and 2 as `error` with `retry`, attempt 3 as `info` with
  `"sample_reason": "vital_operation_sampled"`.
- A task that fails every attempt prints `final: true` on its last line.
- Celery: an error not in `autoretry_for` prints `final: true` on attempt 1.
Stop. Show the diff and the lines.
