<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/logo-lockup-dark.png" />
    <img alt="quiet" src="docs/assets/brand/logo-lockup-light.png" width="560" />
  </picture>
</p>

# quiet

**A calm, self-hosted log viewer for canonical events.** Pick one source, watch only its events, and open any of them as a flow: the request, the jobs it started and every retry, in one place.

quiet is one Rust binary with the web UI built in. It runs on a single host, reads every container on the local Docker socket, and takes pushes from Vector, Fluent Bit, OpenTelemetry and curl. No query language to learn, no dashboards to build.

![The quiet stream: one source, one row per request, with flow, result and duration](docs/assets/stream.png)

**Status:** [v0.1.2](https://github.com/qwamicodes/quiet-telemetry/releases/tag/v0.1.2) is the latest release: Docker containers are opt-in with `quiet.enable=true`, and the quiet-logging skill sets up logging one reviewed phase at a time. It builds on v0.1.1's canonical completion events, redaction before storage and retained history. See the [CHANGELOG](CHANGELOG.md).

## What you get

- **Stream.** One source at a time, live over a WebSocket. Each row reads `flow · METHOD path → status_code` with why it failed, level chips, a volume histogram, filters you click into, pause, and keyboard navigation.
- **Flows.** Every event that shares a `request_id`, `job_id` or trace id, stitched across sources. A flow opens as an activity list (requests, jobs, attempts, retries) with the field card beside it; **Timing** shows the timeline and graph, and OTLP spans form a span tree.
- **Search and export.** Free text plus `key:value` filters over the local window (24h by default, up to 7 days) and, when connected, retained history, grouped by flow. Export NDJSON, JSON or CSV, gzip it, or copy a curl command.
- **Sources and Connect.** Docker containers appear on their own, grouped by Compose project or Swarm stack. Connect a source walks you through Vector, Fluent Bit, OpenTelemetry or a file, with an ingest token filled in.
- **Guide and Verify.** Set up logging with the quiet-logging skill, one reviewed phase at a time, and see which phases a source's lines already show. Verify checks a source's recent lines and names the phase to run again for each miss.
- **Redaction before storage.** Passwords, tokens, auth headers, cookies, JWTs and private keys become `[REDACTED]` before anything is stored, searched or exported. Add your own keys per source.
- **Retained history (optional).** Local SQLite keeps the recent window, as before. Connect Garage (runs next to quiet), Cloudflare R2, Amazon S3 or any S3-compatible bucket, and each hour that leaves the local window is archived there instead of deleted, kept for 30 days by default, and searchable again from Search and Flow.
- **Muted lines.** Hide health checks and other noise per source or everywhere, without deleting anything.
- **Accounts.** An owner and members, copy-link invites, sessions, reset links. Every page needs sign-in.
- **Phones.** A bottom tab bar, a card stream and a flow view sized for small screens.

![A flow: the request, its job and three attempts, with the field card of the selected event](docs/assets/flow.png)

## Quick start

You need Docker, Git and make.

```sh
git clone https://github.com/qwamicodes/quiet-telemetry.git
cd quiet-telemetry
make up
```

Open http://127.0.0.1:7070 and create the owner account. A sample API and worker start sending events right away, and any other container on your machine shows up too. `make down` stops it.

Working on quiet itself? You also need Bun and Rust:

```sh
(cd web && bun install)
make dev           # server on :7070, UI with hot reload on :5173
make dev-history   # UI on :7070, sign-in off, plus Garage for retained history
make sample        # second terminal: sample events
```

The full setup, troubleshooting and release flow are in [docs/development.md](docs/development.md).

## Connect your apps

**Containers on the same host** need one label: quiet reads the stdout of containers labelled `quiet.enable=true` through the Docker socket. Unlabelled containers, quiet's own included, are skipped (`QUIET_DOCKER_FOLLOW=all` follows every container instead).

```yaml
services:
  my-api:
    labels:
      quiet.enable: "true"     # follow it
      quiet.source: my-api     # rename the source (optional)
```

**Anything else** pushes over HTTP with a send-only `qi_` ingest token. Open **Connect a source** in the UI for a ready-made Vector, Fluent Bit or OpenTelemetry config, or send lines directly:

```sh
curl -X POST http://127.0.0.1:7070/ingest/ndjson \
  -H "Authorization: Bearer qi_…" -H 'X-Quiet-Source: my-app' \
  --data-binary $'{"level":"info","flow":"create_order","request_id":"req_1","status_code":201,"duration_ms":42}'
```

Endpoints, limits and shipper configs: [docs/reference/ingest.md](docs/reference/ingest.md).

## Log for good flows

quiet works with any JSON (or plain text), but flows are best when each request, job attempt or run writes **one canonical completion event**: `flow`, `status_code`, `duration_ms`, a `request_id` on every request, and jobs that keep the queue's own `job_id` with `queue`, `attempt` and the parent `request_id`. Credentials are redacted before the line is written.

- The contract: [docs/logging-guide.md](docs/logging-guide.md)
- In the app: **Guide → Set up logging** walks through installing the skill and shows which of the 16 phases a source's lines already have; **Guide → Verify** checks what arrives and names the phase to run again. ⌘⇧C copies the install command from anywhere.
- As an agent skill: [skills/quiet-logging](skills/quiet-logging/SKILL.md) sets the logging up one reviewed phase at a time (layout, logger, request id, request event, flows…), asking you at every choice. Install it with `npx skills add qwamicodes/quiet-telemetry --skill quiet-logging`, or copy the folder into `.claude/skills/`. Bindings so far: Elysia.
- Examples in four languages: [examples/logging/](examples/logging/)

## Documentation

| Doc | What's in it |
|---|---|
| [Development](docs/development.md) | Tools, running locally, `make check`, troubleshooting, releases and deploys |
| [Configuration](docs/reference/configuration.md) | Every flag and env var, CLI subcommands, Docker labels |
| [Ingest](docs/reference/ingest.md) | Ingest tokens, HTTP endpoints, Vector / Fluent Bit / OTLP / curl configs |
| [How quiet works](docs/reference/how-it-works.md) | Architecture, how a line is read, redaction, flows, search, storage, settings, export |
| [Accounts](docs/reference/accounts.md) | Roles, invites, sessions, password resets, security |
| [HTTP API](docs/reference/api.md) | Every route the UI uses |
| [Logging guide](docs/logging-guide.md) | The canonical completion event quiet reads best |
| [Decisions](docs/decisions.md) | Technical decisions, slice by slice |

## Contributing

Contributions are welcome. Fork the repo, create a branch from `main`, make your change, run `make check` (it is exactly what CI runs), and open a pull request with a CHANGELOG entry. [CONTRIBUTING.md](CONTRIBUTING.md) has the conventions.

Found a bug or have an idea? [Open an issue](https://github.com/qwamicodes/quiet-telemetry/issues).

## License

quiet is licensed under the [Functional Source License, Version 1.1, MIT Future License](LICENSE.md) (`FSL-1.1-MIT`).

- **You may** fork it, modify it, self-host it, use it inside your company for your own teams, and contribute changes back.
- **You may not** offer quiet, or a modified version of it, as a competing commercial product or service (for example, a hosted log viewer you sell).
- **It becomes MIT:** each version turns into plain MIT two years after it is released.

For commercial licensing, email Kwaame Ofori-adjekum at [hello@kwaame.build](mailto:hello@kwaame.build).
