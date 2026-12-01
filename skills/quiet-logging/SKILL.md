---
name: quiet-logging
description: Set up quiet canonical logging (one wide event per request/job) in a codebase, one reviewed phase at a time. Use when adding or refactoring logging for quiet.
---

# quiet logging — phased setup

quiet (github.com/qwamicodes/quiet-telemetry) reads one JSON line per unit of work
(request, job attempt, scheduled run) from stdout and stitches lines that share ids.
This skill adds that logging to a codebase in small phases. The user reviews every
phase before the next one starts.

## How to run this skill

1. Read `docs/logging.md` in the project if it exists. Its **Progress** section says
   which phases are done; its **Layout** section says where files live. Never redo a
   finished phase unless the user asks.
2. If there is no `docs/logging.md`, the next phase is the first one (layout).
3. Detect the project's framework and find its folder under `phases/` (see
   **Frameworks**). If there is none, tell the user and offer: (a) stop here, or
   (b) draft that framework's phase file from the Elysia one, clearly marked untested,
   for the user to review first. Let the user select.
4. Open **only the next phase's file** for this framework. Do not read other phase
   files, and do not do work that belongs to a later phase.
5. Run that phase. Obey every `Stop`: show the output and wait.
6. When the phase's "Done when" is met, add a line to the Progress section of
   `docs/logging.md` (`- <phase name> — done <date>`), then stop.
7. End every run by saying which phases are done, which one is next, and that the setup
   is not complete until every phase is done. Each phase builds on the ones before it,
   so an unfinished setup is missing what the remaining phases add (errors, redaction,
   sampling…).
8. If the next phase has no file yet, tell the user it is not written yet and stop.

The setup is complete only when every phase in the table below is done. Until then,
the Progress section lists the remaining phases under **Not done yet**.

## Style (every phase)

- Use the framework's own lifecycle and APIs. No wrappers, classes or custom SDKs.
- Follow this codebase's folders, file naming, exports and import aliases.
- Every tunable value lives in the agreed constants file. Never inline one.
- Only build what the current phase asks for. Do not handle later phases' cases.
- Write conditions out in full. No one-line chains of `&&`, `?:` and `??` that test and
  pick a value at once: name a small helper and use early returns instead.
- When there is a choice, list the options and let the user select. Do not recommend or default.
- When a step says Stop, show your output and wait.
- After the layout phase: read the Layout section of `docs/logging.md` first. Create
  files only at the paths it lists. If you need a path it doesn't list, propose one and ask.

## Phases

Run them in this order. Each framework folder has one file per phase.

| # | Phase | File (the same name in every framework's folder) |
|---|---|---|
| 0 | Layout, logger and constants | [00-layout-logger-constants.md](phases/elysia/00-layout-logger-constants.md) |
| 1 | Request id | [01-request-id.md](phases/elysia/01-request-id.md) |
| 2 | Request event (one line per request) | [02-request-event.md](phases/elysia/02-request-event.md) |
| 3 | Flow names and outgoing ids | [03-flow-and-outgoing-ids.md](phases/elysia/03-flow-and-outgoing-ids.md) |
| 4 | Business breadcrumbs (what happened, step by step) | [04-business-breadcrumbs.md](phases/elysia/04-business-breadcrumbs.md) |
| 5 | Error shape | [05-errors.md](phases/elysia/05-errors.md) |
| 6 | Levels | [06-levels.md](phases/elysia/06-levels.md) |
| 7 | Headers (who sent the request) | [07-headers.md](phases/elysia/07-headers.md) |
| 8 | Redaction | [08-redaction.md](phases/elysia/08-redaction.md) |
| 9 | Tail sampling | [09-tail-sampling.md](phases/elysia/09-tail-sampling.md) |
| 10 | Job event (one line per job attempt) | [10-job-event.md](phases/elysia/10-job-event.md) |
| 11 | Queue workers | [11-queue-workers.md](phases/elysia/11-queue-workers.md) |
| 12 | Scheduled runs (cron) | [12-scheduled-runs.md](phases/elysia/12-scheduled-runs.md) |
| 13 | Bodies and response | [13-bodies-and-response.md](phases/elysia/13-bodies-and-response.md) |
| 14 | Verification | [14-verification.md](phases/elysia/14-verification.md) |
| 15 | Goals (SLOs: how fast, how reliable) | [15-goals.md](phases/elysia/15-goals.md) |

Older runs of this skill had two combined phases. In Progress, "Request id and request
event" means both Request id and Request event are done, and "Levels and error shape"
means both Error shape and Levels are done. A "Jobs and cron" line with only its first step done means the job system is chosen and recorded; the Job event phase still runs.

## Frameworks

| Language | Framework | Folder | Status |
|---|---|---|---|
| TypeScript / JavaScript | Elysia (Bun) | `phases/elysia/` | all phases; tested on Elysia 1.4.32, Bun 1.4, pino 10 |
| TypeScript / JavaScript | Hono (Bun, Node, Deno, Cloudflare Workers) | `phases/hono/` | all phases; tested on Hono 4.13 with Bun 1.4, Node 22 and Workers (wrangler 4) |
| TypeScript / JavaScript | Express, Fastify, NestJS | — | planned |
| Python | Django with Django REST Framework | `phases/django/` | all phases; tested on Django 6.1, DRF 3.18, Python 3.13, Celery 5.7, RQ 3.0 |
| Python | FastAPI, Flask | — | planned |
| Go | Gin | `phases/gin/` | all phases; tested on Gin 1.11 and 1.12, Go 1.24 and 1.26, asynq 0.26, River 0.30 and 0.51, robfig/cron v3 |
| Go | chi | `phases/chi/` | all phases; tested on chi 5.5, Go 1.24 and 1.26, asynq 0.26, River 0.30 and 0.51, robfig/cron v3 |
| Go | net/http, Echo, Fiber | — | planned |
| Java | Spring Boot, Quarkus, Micronaut | — | planned |
| PHP | Laravel, Symfony, Leaf | — | planned |
| .NET | ASP.NET Core | — | planned |
| Rust | Axum, Actix Web, Rocket | — | planned |

The verification scripts in `scripts/` read any app's output, so every framework uses them.

For a planned framework, tell the user it is planned but not written yet, then
offer the choice in step 3 of "How to run this skill".

Phase files refer to other phases by name, not number, so a phase can be added by
adding a file and one row here.
