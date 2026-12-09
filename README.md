<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/logo-lockup-dark.png" />
    <img alt="quiet" src="docs/assets/brand/logo-lockup-light.png" width="420" />
  </picture>
</p>

<h3 align="center">A calm, self-hosted log viewer for canonical events.</h3>

<p align="center">
  Pick one source, watch only its events, and open any of them as a flow:<br />
  the request, the jobs it started and every retry, in one place.
</p>

<p align="center">
  <a href="https://github.com/qwamicodes/quiet-telemetry/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/qwamicodes/quiet-telemetry?style=flat-square&label=release&color=4F55E0" /></a>
  <a href="https://github.com/qwamicodes/quiet-telemetry/actions/workflows/release.yml"><img alt="Release build" src="https://img.shields.io/github/actions/workflow/status/qwamicodes/quiet-telemetry/release.yml?style=flat-square&label=build" /></a>
  <a href="https://github.com/qwamicodes/quiet-telemetry/pkgs/container/quiet-telemetry"><img alt="Docker image" src="https://img.shields.io/badge/image-ghcr.io-111214?style=flat-square&logo=docker&logoColor=white" /></a>
  <a href="LICENSE.md"><img alt="License FSL-1.1-MIT" src="https://img.shields.io/badge/license-FSL--1.1--MIT-6F7177?style=flat-square" /></a>
</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="#features"><b>Features</b></a> ·
  <a href="#connect-your-apps"><b>Connect your apps</b></a> ·
  <a href="#log-for-good-flows"><b>Logging guide</b></a> ·
  <a href="#documentation"><b>Docs</b></a> ·
  <a href="CHANGELOG.md"><b>Changelog</b></a>
</p>

<br />

<p align="center">
  <img alt="The quiet stream: one source, one row per request, with flow, result and duration, a time ruler and level filters" src="docs/assets/stream.png" width="100%" />
</p>

<br />

## Why quiet

Most log tools hand you a firehose and a query language. quiet assumes your app writes **one canonical event per request, job attempt or run**, and builds everything around reading those well.

- **One binary, one host.** A single Rust binary with the web UI built in. No cluster, no agents, no dashboards to build.
- **Reads what you already run.** Every labelled container on the local Docker socket, plus pushes from Vector, Fluent Bit, OpenTelemetry and curl.
- **Flows, not lines.** Events that share a `request_id`, `job_id` or trace id are stitched into one story across services and queues.
- **Metrics from the same lines.** Requests, errors, latency, jobs and error groups are counted from the events you already send. No metrics pipeline, no extra SDK.
- **Private by default.** Secrets are redacted before anything is stored, every page needs sign-in, and your data stays on your host or your own bucket.

> [!NOTE]
> **Latest:** [v0.2.1](https://github.com/qwamicodes/quiet-telemetry/releases/tag/v0.2.1) fixes the blank Diagram tab on a flow step. [v0.2.0](https://github.com/qwamicodes/quiet-telemetry/releases/tag/v0.2.0) brought metrics from your logs: every source charts requests, errors and latency, says what a deploy changed, and adds Jobs, Errors and Fields tabs. See the [CHANGELOG](CHANGELOG.md).

## Quick start

You need Docker, Git and make.

```sh
git clone https://github.com/qwamicodes/quiet-telemetry.git
cd quiet-telemetry
make up
```

Open **http://127.0.0.1:7070** and create the owner account. A sample API and worker start sending events right away, and any container labelled `quiet.enable=true` shows up too. `make down` stops it.

<details>
<summary><b>Run the published image</b></summary>

<br />

Every release publishes `ghcr.io/qwamicodes/quiet-telemetry:vX.Y.Z`, `:vX.Y` and `:latest` for amd64 and arm64.

```yaml
services:
  quiet:
    image: ghcr.io/qwamicodes/quiet-telemetry:latest
    restart: unless-stopped
    environment:
      QUIET_ADDR: 0.0.0.0:7070
      QUIET_DATA_DIR: /data
    ports: ["127.0.0.1:7070:7070"]
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
      - quiet-data:/data
volumes:
  quiet-data:
```

A fuller production example (proxy headers, ingest limits, retained history) is in [`deploy/docker-compose.prod.yml`](deploy/docker-compose.prod.yml); every flag is in [Configuration](docs/reference/configuration.md).

</details>

<details>
<summary><b>Work on quiet itself</b></summary>

<br />

You also need Bun and Rust.

```sh
(cd web && bun install)
make dev           # server on :7070, UI with hot reload on :5173
make dev-history   # UI on :7070, sign-in off, plus Garage for retained history
make sample        # second terminal: sample events
```

Setup, troubleshooting and the release flow are in [docs/development.md](docs/development.md).

</details>

## Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Stream</h3>
      <p>One source at a time, live over a WebSocket. Each row reads <code>flow · METHOD path → status_code</code> with why it failed. Level chips, a time ruler you can scrub back through, filters you click into, resizable columns, pause and full keyboard navigation.</p>
    </td>
    <td width="50%" valign="top">
      <h3>Flows</h3>
      <p>Every event that shares a <code>request_id</code>, <code>job_id</code> or trace id, stitched across sources. A flow opens as a timeline (the trigger, the jobs it enqueued, every attempt and retry) with the field card beside it. <b>Timing</b> shows durations and the graph; OTLP spans form a span tree.</p>
    </td>
  </tr>
</table>

<p align="center">
  <img alt="A flow: the request that triggered it and the job it enqueued on a timeline, with the field card of the selected event" src="docs/assets/flow.png" width="100%" />
</p>

<table>
  <tr>
    <td valign="top">
      <h3>Metrics from your logs</h3>
      <p>Every source gets an <b>Overview</b>: requests per minute, the 5xx and 4xx rates and p50 / p95 / p99 latency for 1h, 6h, 24h or 7d, with a routes table busiest first. Lines kept by tail sampling count as 1 ÷ <code>sample_rate</code>. When a deploy raises errors or latency, the Overview names it and compares each route before and after. After an upgrade, the charts fill in from stored lines and retained history.</p>
    </td>
  </tr>
</table>

<p align="center">
  <img alt="A source's Overview: requests, server errors and latency cards over the last hour, and the routes table busiest first" src="docs/assets/metrics.png" width="100%" />
</p>

<table>
  <tr>
    <td width="33%" valign="top">
      <img alt="The Jobs tab: throughput, failures, retries and queue wait, jobs per minute with a failure spike, and the jobs table" src="docs/assets/jobs.png" />
      <h3>Jobs</h3>
      <p>Throughput, final failures, retries and queue wait from one line per job attempt, with failure spikes named and every job in a table. A worker opens on Jobs.</p>
    </td>
    <td width="33%" valign="top">
      <img alt="The Errors tab: error groups with their counts and 24h bars, and the open group's frames, affected routes and latest line" src="docs/assets/errors.png" />
      <h3>Errors</h3>
      <p>Error lines grouped by name, message and first app frame (or flow), with the routes they hit and the latest line. Mute a group you expect; it comes back if it doubles.</p>
    </td>
    <td width="33%" valign="top">
      <img alt="The Fields tab: every field with its type, coverage, distinct values, an example and what quiet uses it for" src="docs/assets/fields.png" />
      <h3>Fields</h3>
      <p>Every field a source's lines carry: type, coverage, distinct values, an example and what quiet uses it for. Mixed types are flagged.</p>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" valign="top">
      <img alt="Search: free text and key:value filters, results grouped by flow, with a ruler of when they happened" src="docs/assets/search.png" />
      <h3>Search and export</h3>
      <p>Free text plus <code>key:value</code> filters over the local window (24h by default, up to 7 days) and retained history, grouped by flow. Export NDJSON, JSON or CSV, gzip it, or copy a curl command.</p>
    </td>
    <td width="50%" valign="top">
      <img alt="Sources: every source with its kind and volume, grouped by Compose project" src="docs/assets/sources.png" />
      <h3>Sources and Connect</h3>
      <p>Docker containers appear on their own, grouped by Compose project or Swarm stack. <b>Connect a source</b> walks you through Vector, Fluent Bit, OpenTelemetry or a file, with an ingest token filled in.</p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img alt="The Guide: how quiet works in four steps, and setting up logging with the quiet-logging skill" src="docs/assets/guide.png" />
      <h3>Guide and Verify</h3>
      <p>Set up logging with the quiet-logging skill, one reviewed phase at a time, and see which phases a source's lines already show. <b>Verify</b> checks recent lines and names the phase to run again for each miss.</p>
    </td>
    <td width="50%" valign="top">
      <img alt="Storage: stored history in Garage, the shared retention policy and the recent local window" src="docs/assets/storage.png" />
      <h3>Retained history</h3>
      <p>SQLite keeps the recent window. Connect Garage (runs next to quiet), Cloudflare R2, Amazon S3 or any S3-compatible bucket, and each hour that leaves the window is archived there, kept 30 days by default, and searchable again.</p>
    </td>
  </tr>
</table>

<p align="center">
  <img alt="Search reaching into retained history: history available since 09 Nov, older results read from Garage" src="docs/assets/history.png" width="100%" />
</p>

**And the rest:**

- **Redaction before storage.** Passwords, tokens, auth headers, cookies, JWTs and private keys become `[REDACTED]` before anything is stored, searched or exported. Add your own keys per source.
- **Muted lines.** Hide health checks and other noise per source or everywhere, without deleting anything; a source can switch a global rule off for itself.
- **Accounts.** An owner and members, copy-link invites, sessions and reset links. Every page needs sign-in.
- **Changelog in the app.** What's new and an update card in the sidebar tell you when a newer release is out, and what changed.
- **Phones.** A bottom tab bar, a card stream and a flow view sized for small screens.

<sub>Screens above are from quiet's design file, drawn with sample data; the app follows them.</sub>

## Connect your apps

**Containers on the same host** need one label. quiet reads the stdout of containers labelled `quiet.enable=true` through the Docker socket; unlabelled containers, quiet's own included, are skipped (`QUIET_DOCKER_FOLLOW=all` follows every container instead).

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

quiet works with any JSON (or plain text), but flows are best when each request, job attempt or run writes **one canonical completion event**:

```json
{
  "flow": "create_order",
  "request_id": "req_8f2a8c",
  "method": "POST", "path": "/orders",
  "status_code": 201, "duration_ms": 142,
  "sample_reason": "sampled"
}
```

Jobs keep the queue's own `job_id` with `queue`, `attempt` and the parent `request_id`, and credentials are redacted before the line is written.

| | |
|---|---|
| **The contract** | [docs/logging-guide.md](docs/logging-guide.md) |
| **In the app** | **Guide → Set up logging** shows which of the 16 phases a source's lines already have; **Guide → Verify** checks what arrives. ⌘⇧C copies the install command from anywhere. |
| **As an agent skill** | [skills/quiet-logging](skills/quiet-logging/SKILL.md) sets the logging up one reviewed phase at a time, asking you at every choice. Bindings: Elysia, Hono and Django + DRF, with Gin and chi phases in progress. |
| **Examples** | Four languages in [examples/logging/](examples/logging/) |

```sh
npx skills add qwamicodes/quiet-telemetry --skill quiet-logging
```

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

Contributions are welcome. Fork the repo, branch from `main`, make your change, run `make check` (it is exactly what CI runs), and open a pull request with a CHANGELOG entry. [CONTRIBUTING.md](CONTRIBUTING.md) has the conventions.

Found a bug or have an idea? [Open an issue](https://github.com/qwamicodes/quiet-telemetry/issues).

## License

quiet is licensed under the [Functional Source License, Version 1.1, MIT Future License](LICENSE.md) (`FSL-1.1-MIT`).

- **You may** fork it, modify it, self-host it, use it inside your company for your own teams, and contribute changes back.
- **You may not** offer quiet, or a modified version of it, as a competing commercial product or service (for example, a hosted log viewer you sell).
- **It becomes MIT:** each version turns into plain MIT two years after it is released.

For commercial licensing, email Kwaame Ofori-adjekum at [hello@kwaame.build](mailto:hello@kwaame.build).

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/logo-mark-dark.png" />
    <img alt="" src="docs/assets/brand/logo-mark-light.png" width="28" />
  </picture>
  <br />
  <sub>Built for reading logs calmly.</sub>
</p>
