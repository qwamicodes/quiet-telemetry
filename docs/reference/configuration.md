# Configuration

Every flag also reads its env var (`quiet --help`). `quiet` with no subcommand is `quiet server`. Several values can also be changed in the UI; see [Settings precedence](how-it-works.md#settings).

## Server flags

| Flag / Env | Default | |
|---|---|---|
| `--addr` / `QUIET_ADDR` | `127.0.0.1:7070` | The image uses `0.0.0.0:7070`. Everything except `/health`, `/ready` and token-gated ingest needs a signed-in session, so listening on all interfaces is fine; put TLS in front (a reverse proxy) for anything beyond your machine. |
| `--auth` / `QUIET_AUTH` | `on` | `on`: accounts and sign-in. `off`: no sign-in, every request acts as a local owner, for local development only; the server refuses to start with `off` unless `--addr` is a loopback address. |
| `--auth-off-any-addr` / `QUIET_AUTH_OFF_ANY_ADDR` | `off` | `on`: let `QUIET_AUTH=off` start on a non-loopback address. Only for a container whose port is published on the host's loopback (`127.0.0.1:7070:7070`), as `deploy/docker-compose.history.yml` does; anything else that can reach the address reads every log without signing in. |
| `--cookie-secure` / `QUIET_COOKIE_SECURE` | `auto` | `Secure` flag on the session cookie. `auto`: set when the proxy says the request came over https (`X-Forwarded-Proto: https`). `on` / `off` force it. |
| `--trust-proxy` / `QUIET_TRUST_PROXY` | `off` | Take the client address from `X-Forwarded-For` (rightmost hop) / `X-Real-IP`, for sign-in backoff and the sessions list. Turn on only when a reverse proxy you run sets those headers and quiet isn't reachable around it. |
| `--docker` / `QUIET_DOCKER` | `on` | `0`/`off` disables the Docker receiver. |
| `--docker-follow` / `QUIET_DOCKER_FOLLOW` | `labeled` | Which containers quiet follows. `labeled`: only those labelled `quiet.enable=true`. `all`: every container except those labelled `quiet.ignore=true` (the old behaviour). See [Docker labels](#docker-labels). |
| `--ring` / `QUIET_RING` | `10000` | Live lines kept in memory per source (the stream backlog). |
| `--ring-memory` / `QUIET_RING_MEMORY` | `64MB` | Memory for those lines, every source together (estimated: raw line + parsed fields). Split evenly between sources; a source over its share drops its oldest live lines (stored lines are unaffected). Keeps quiet inside the prod compose's 256MB limit. |
| `--store` / `QUIET_STORE` | `sqlite` | `sqlite`: the searchable window on disk. `memory`: the live ring only, nothing survives a restart, search covers the ring. |
| `--data-dir` / `QUIET_DATA_DIR` | `data` (image: `/data`) | Where `quiet.db` (+ `-wal`) lives. **Mount a volume here** (`deploy/docker-compose.*.yml` do). |
| `--retention` / `QUIET_RETENTION` | `24h` | How long lines stay searchable, `1h` … `7d` (e.g. `3d`, `7d`). Whole hours are dropped, so a line can outlive it by up to an hour. **A value saved in Settings → Storage wins over this flag.** |
| `--max-disk` / `QUIET_MAX_DISK` | `5GB` | Disk cap for the database (`500MB`, `5GB`, `1GiB`; min 10MB). Over it, the oldest hour goes first. Whichever of retention and cap hits first wins. **A value saved in Settings → Storage wins over this flag.** |
| `--history-cache` / `QUIET_HISTORY_CACHE` | `2GB` | Disk for retained-history segments downloaded by searches (`<data dir>/history-cache`), apart from `--max-disk`. Least recently used segments go first; what an earlier run downloaded is kept. |
| `--group-by` / `QUIET_GROUP_BY` | unset (`auto`) | How sources group in the UI: `auto` (a `quiet.group` label, then the Compose project, then the Swarm stack, else Standalone), `label` (by `QUIET_GROUP_LABEL`) or `off`. **When set it wins over Settings → General and locks that control.** |
| `--group-label` / `QUIET_GROUP_LABEL` | unset (`quiet.group`) | The Docker label `label` mode reads. Containers without it are Standalone. Also locks the control when set. |
| `--search-include-muted` / `QUIET_SEARCH_INCLUDE_MUTED` | unset (`off`) | `on` shows muted lines in search results (dimmed, tagged `muted`) for sources that don't decide for themselves. **A value saved in Settings → General wins over this flag.** The stream always hides them. |
| `--web-dir` / `QUIET_WEB_DIR` | embedded | Serve the UI from a directory instead of the copy built into the binary. |
| `--drain-ms` / `QUIET_DRAIN_MS` | `1000` | On SIGTERM, how long `/ready` is 503 before connections close. |
| `--shutdown-timeout-ms` / `QUIET_SHUTDOWN_TIMEOUT_MS` | `10000` | Hard limit for a graceful stop. |
| `--ingest-auth` / `QUIET_INGEST_AUTH` | `token` | `token`: every HTTP ingest request needs a `qi_` ingest token. `open`: tokenless requests are accepted too (local development; `make dev` and the local compose use it). A token that is sent is always checked. |
| `--ingest-max-body` / `QUIET_INGEST_MAX_BODY` | `16MB` | Largest ingest body, checked before and after gzip (1KB … 1GB). Over it: 413. |
| `--ingest-rate` / `QUIET_INGEST_RATE` | `20000` | Lines per second per ingest token, bursts of 5 s worth; `0` = unlimited. Over it: 429 + `Retry-After`. |

## Retained history (Garage)

Optional. With all three of the first variables set, quiet sets Garage up on first start through its admin API (a single-node layout when none exists, the bucket, an access key with read/write) and connects it as the active destination `garage-local`. It retries for about two minutes while Garage starts, and does nothing once `garage-local` exists. Without them, connect Garage, R2, S3 or an S3-compatible store in **Settings → Storage → Retained history**.

| Env | Example | |
|---|---|---|
| `QUIET_GARAGE_ENDPOINT` | `http://garage:3900` | Garage's S3 API. |
| `QUIET_GARAGE_ADMIN_ENDPOINT` | `http://garage:3903` | Garage's admin API (v1). |
| `QUIET_GARAGE_ADMIN_TOKEN` | | The admin token Garage was started with (`GARAGE_ADMIN_TOKEN`). |
| `QUIET_GARAGE_BUCKET` | `quiet-history` (default) | Created when missing. |

`make up-history` runs the local stack with Garage (`deploy/docker-compose.history.yml`, config in `deploy/garage/garage.toml`); `deploy/docker-compose.prod.yml` has the same service commented out. The image ships a CA bundle (`SSL_CERT_FILE`) for TLS to R2 and S3.

## Other subcommands

- `quiet pipe --name <source> [--url http://127.0.0.1:7070] [--token qi_…] [--silent]` sends stdin to a server as NDJSON (plain http only; env `QUIET_SOURCE`, `QUIET_URL`, `QUIET_TOKEN`). It echoes stdin to stdout unless `--silent`. See [Ingest](ingest.md).
- `quiet admin reset-password <email> [--data-dir data] [--url https://quiet.example.com]` prints a one-time reset link, valid for an hour (env `QUIET_DATA_DIR`, `QUIET_PUBLIC_URL`). See [Accounts](accounts.md).
- `quiet agent` is a placeholder and exits non-zero until the remote agent ships.
- `quiet healthcheck` (hidden) exits 0 when the local server answers `/ready`; the image's healthcheck uses it.

## Docker labels

quiet follows only containers labelled `quiet.enable=true` (`QUIET_DOCKER_FOLLOW=labeled`, the default). Unlabelled containers, quiet's own included, are never read and never show up as sources. `QUIET_DOCKER_FOLLOW=all` follows every container instead, minus those labelled `quiet.ignore=true`. While Docker is connected in `labeled` mode and no container is opted in, a banner says so.

Every followed container is its own source, keyed by what survives a redeploy: the Swarm service name (`<stack>_<svc>`, plus `.<slot>` for replicas after the first), else `<compose project>.<service>` (plus `.<n>` after container 1), else the container name. Two `postgres` services in different projects or environments are two sources. The UI shows the service name, and adds the project or stack (`api · shop-prod`) only when another source would show the same name.

| Label | Effect |
|---|---|
| `quiet.enable=true` | Follow the container (`labeled` mode, the default). |
| `quiet.source=<name>` | Choose the source name. Give several containers the same one to merge them on purpose. Doesn't opt the container in. |
| `quiet.ignore=true` | Skip the container in `all` mode. Ignored in `labeled` mode. |
| `quiet.group=<name>` | Put the source in that group in `auto` grouping (or the label named by `QUIET_GROUP_LABEL` in `label` mode). |

```yaml
# in your app's compose file
services:
  my-api:
    labels:
      quiet.enable: "true"      # follow it
      quiet.source: my-api      # rename the source (optional)
  redis: {}                     # no label: not followed
```

On Swarm, put the labels under the service's `labels:` (they land on its containers), not `deploy.labels:` (the service only); quiet reads container labels.

Upgrading from a version that followed every container: containers are no longer followed by default. Label the ones you want with `quiet.enable=true`, or set `QUIET_DOCKER_FOLLOW=all` to keep the old behaviour. The source list (Sources, the sidebar, stream filters) shows a Docker source only while quiet follows a running container for it; stopped, removed and not opted-in containers drop out at once. Their stored lines stay searchable (`source:<name>`) until they expire. HTTP, OTLP and pipe sources show while they have stored lines. Label job workers too (a Celery or Sidekiq worker is its own source); flows join their job events to requests by `request_id` either way. A short-lived job container (a cron run, `docker compose run --rm …`) leaves the list when it exits; its events stay in flows and search.

Upgrading from a version that named sources by the bare service: on the first start, an old source with one running container keeps its name, lines and settings; an old source that had merged several containers keeps its lines (labelled "merged, before the split") until they age out, and each container gets its own source that inherits the old one's settings (not its display name) and custom group.
