# quiet · Django · Scheduled runs

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Python 3.13
and APScheduler 3.11.

## Goal
Every run of a schedule writes one line, like a job attempt: what the run did
(`log.add`), how it ended, and when it ran. A schedule's line uses the job event from
the job event phase:

| Field | What it says |
|---|---|
| `flow` | which schedule (`clean_temp_files`) |
| `queue` | `SCHEDULE_QUEUE`, so quiet groups scheduled runs apart from queue jobs |
| `job_id` | this run: the flow and the time it started |
| `attempt` | always 1: a scheduled run isn't retried |
| `final: true` | on a failed run, since nothing retries it |

This phase covers schedules without a queue: management commands run by cron, a
systemd timer or the platform's scheduler, and APScheduler. Celery beat runs its
schedules through Celery workers, so the queue workers phase already covers them.

Not in this phase: request/response bodies.

## Step 1 — Look first
Skip this phase if the Layout's jobs answer has no scheduled runs, or is "none".

List (file:line) every scheduled run: the crontab, systemd timer or platform schedule
and the management command it runs, or the APScheduler job; what it calls; and any
logging inside it or around it. Then propose a flow name for each, with the flow
phase's naming rules (`clean_temp_files`, `send_daily_report`).
Stop. The user reviews the names. Add them to the Flows section of `docs/logging.md`
(schedule, command or job, flow).

## Step 2 — Choose
Ask the user to select one:

**Clean runs**: schedules run far less often than requests.
1. **Keep every run**: every run writes its line, so quiet shows when each one ran.
2. **Sample like other lines**: clean runs are kept at `SAMPLE_RATE`; failed and slow
   runs are always kept.

Stop.

## Step 3 — Constants
Add to the constants module:

```python
SCHEDULE_QUEUE = "schedule"  # the `queue` value on scheduled runs' lines
```

## Step 4 — Scheduled run helper
Add a schedule module next to the job event module (propose the name if the Layout
doesn't list one):

```python
from contextlib import contextmanager
from datetime import datetime, timezone

from <constants module> import SCHEDULE_QUEUE
from <job event module> import JobAttempt, run_job


def scheduled_attempt(flow: str) -> JobAttempt:
    """One run of a schedule, in quiet's job fields. A scheduled run isn't retried, so a failed run is final."""
    started_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return JobAttempt(flow=flow, queue=SCHEDULE_QUEUE, job_id=f"{flow}:{started_at}", attempt=1, retries_left=None)


@contextmanager
def scheduled_run(flow: str):
    """Do one scheduled run and write its line. The exception is re-raised, so a management
    command still exits non-zero and the scheduler still sees the failure:

        with scheduled_run("clean_temp_files") as log:
            clean_temp_files(log)
    """
    with run_job(scheduled_attempt(flow)) as log:
        log.keep()  # "keep every run" only
        yield log
```

With "sample like other lines", remove the `log.keep()` line.

The exception is re-raised, as in `run_job`: a management command that fails still
exits non-zero, so cron, the systemd timer or the platform still report the failure.

## Step 5 — Use it
Put each scheduled run's body inside `scheduled_run`, with its reviewed flow name. The
run gets `log` and passes it to services, as views and tasks do:

```python
# A management command, run by cron or a timer
class Command(BaseCommand):
    def handle(self, *args, **options):
        with scheduled_run("clean_temp_files") as log:
            clean_temp_files(log)


# APScheduler
def send_daily_report():
    with scheduled_run("send_daily_report") as log:
        build_and_send_report(log)

scheduler.add_job(send_daily_report, "cron", hour=7)
```

- Add breadcrumbs in the run and its services with `log.add`, following the Entities
  section of `docs/logging.md` (`log.add("cleanup", {"removed": 3})`). Handled errors use
  `log.capture`.
- A run that enqueues a task passes no request id: there is no request.

Existing project: remove logs inside or around the scheduled runs from Step 1 that only
repeat what the line now has ("cleanup started", "cleanup done in 12ms"). Leave the rest.

## Done when
- A clean run prints one line with its `flow`, `"queue": "schedule"`, a `job_id` and
  (with "keep every run") `"sample_reason": "vital_operation_sampled"`.
- A run that raises prints one `error` line with the error and `final: true`; a
  management command then exits non-zero, and APScheduler still runs the next one.
Stop. Show the diff and the lines.
