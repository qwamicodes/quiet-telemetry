# quiet · Django · Layout, logger and constants

Follow the style rules and run order in `SKILL.md`. Tested on Django 6.1, Django REST
Framework 3.18 and Python 3.13.

## Step 1 — Map the codebase
Report each row with one real file path as evidence:

| | Finding | Evidence |
|---|---|---|
| Single project or several (which are Django + DRF APIs) | | |
| Settings: one module or split (`settings/base.py`, `settings/production.py`…) | | |
| Where shared code lives (a `core` or `common` app, `utils/`…) | | |
| Where env is read (`os.environ`, django-environ, python-decouple) | | |
| Server: WSGI (gunicorn, uwsgi) or ASGI (uvicorn, daphne) | | |
| `MIDDLEWARE`, `LOGGING` and `REST_FRAMEWORK` settings | | |
| Existing logging (`LOGGING` handlers, structlog, request-logging middleware) | | |
| Background jobs: Celery, RQ, Dramatiq, scheduled management commands (where they run) | | |

Then propose a Python package for the logging code (for example `core/logging/`, if the
codebase has a `core` app) and module names for: logger, constants, request id
middleware, request context, request event middleware, and the logging helpers
(fields, and later errors, level and redact).
Where more than one place fits, give a numbered list and ask the user to select.

If the map found no background jobs, ask the user:
"Does this project run background jobs or scheduled tasks?"
- **No**: jobs are skipped in every later phase.
- **Not yet, but planned**: record it; the job event phase will offer options then.
- **Yes**: ask where they live, since the map missed them, and add them to the map.
Do not install anything for jobs in this phase.
Stop.

## Step 2 — Choose a logger
Ask the user to select one:

1. **Python's `logging`, with a small JSON formatter** (Step 3): no dependency; writes
   quiet's line shape through Django's `LOGGING` setting.
2. **structlog**: structured logging with its own JSON renderer; one dependency.
3. **python-json-logger**: a JSON formatter for `logging`; one dependency, needs its
   field names mapped to quiet's.

If the project already has a logger, list it as option 0 with what it would need to
match quiet's shape. Do not use request-logging middleware (django-request-logging,
django-structlog's request middleware) as the request line: each writes its own line
per request.
Stop.

## Step 3 — Set up
In the agreed constants module:

```python
import os

SERVICE = os.environ.get("SERVICE_NAME", "<project name>")
ENV = os.environ.get("DJANGO_ENV", "development")
VERSION = os.environ.get("SERVICE_VERSION")
COMMIT_SHA = os.environ.get("COMMIT_SHA")

REQUEST_ID_HEADER = "x-request-id"
SLOW_MS = 2000
SAMPLE_RATE = 1.0
REDACT_KEYS = ["authorization", "cookie", "password", "token", "api_key", "secret"]
```

If the codebase already reads env through one module (django-environ, decouple), read
these values through it.

In the agreed logger module, with option 1:

```python
import json
import logging
from datetime import datetime, timezone

from <constants module> import COMMIT_SHA, ENV, SERVICE, VERSION

BASE = {"service": SERVICE, "env": ENV, "version": VERSION, "commit_sha": COMMIT_SHA}
LEVELS = {"info": logging.INFO, "warn": logging.WARNING, "error": logging.ERROR}
NAMES = {logging.INFO: "info", logging.WARNING: "warn", logging.ERROR: "error"}


def utc_timestamp(created: float) -> str:
    """`2026-12-01T18:00:00.000Z`, like every other quiet line."""
    moment = datetime.fromtimestamp(created, timezone.utc)
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


class JsonLineFormatter(logging.Formatter):
    """One JSON line per record, in quiet's shape. The line's fields come in `extra={"fields": …}`."""

    def format(self, record: logging.LogRecord) -> str:
        line = {"level": NAMES.get(record.levelno, record.levelname.lower()), "timestamp": utc_timestamp(record.created)}
        for key, value in BASE.items():
            if value is not None:
                line[key] = value
        line.update(getattr(record, "fields", {}))
        return json.dumps(line, default=str)


logger = logging.getLogger("quiet")


def write(level: str, fields: dict) -> None:
    """Write one line at `info`, `warn` or `error`."""
    logger.log(LEVELS[level], "", extra={"fields": fields})
```

And in settings, so the `quiet` logger writes one JSON line to stdout:

```python
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"quiet": {"()": "<logger module>.JsonLineFormatter"}},
    "handlers": {
        "quiet": {"class": "logging.StreamHandler", "stream": "ext://sys.stdout", "formatter": "quiet"},
        "silent": {"class": "logging.NullHandler"},
    },
    "loggers": {
        "quiet": {"handlers": ["quiet"], "level": "INFO", "propagate": False},
        # runserver's own access line: it prints the full URL (query secrets included),
        # and the request line replaces it
        "django.server": {"handlers": ["silent"], "propagate": False},
    },
}
```

If `LOGGING` already exists, add the `quiet` formatter, the two handlers and the two
loggers to it and keep everything else. `django.server` needs the `NullHandler`: with no
handler at all, Python still prints its warnings through a last-resort handler. For another logger choice, match the same output: top-level
fields, a `timestamp` key, a lowercase `level` with `warn` (not `warning`), and no
message key.

Existing project: move logging magic values into the constants module and change only
the logging config. Leave existing log calls as they are.

## Step 4 — Record the layout
Create `docs/logging.md` with:
- **Layout**: the agreed package and modules, the chosen logger, the constants module,
  WSGI or ASGI, and the jobs answer (the job system in use, "planned" or "none").
  Later phases read this first.
- **Progress**: an empty list; the skill appends to it.

## Done when
`python manage.py shell -c "from <logger module> import write; write('info', {'flow': 'boot'})"`
prints one line like:
`{"level": "info", "timestamp": "…", "service": "api", "env": "development", "flow": "boot"}`
Stop. Show the diff and the line.
