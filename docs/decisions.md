# Decisions

Technical choices made while building quiet, newest slice first. Each one
stands unless Kwaame pushes back. The product-level log lives with the
project notes; this file records what the code does and why.

## Docker containers are opt-in, d-docker-opt-in (2026-12-01)

Every running container used to become a source unless it carried `quiet.ignore=true`, so quiet's own logs showed up unless its compose file said otherwise, and every new container on the host started collecting the moment it ran.

- **Opt-in by label, like Traefik's `exposedByDefault=false`.** `--docker-follow labeled` (`QUIET_DOCKER_FOLLOW`, the default) follows only containers labelled `quiet.enable=true`. quiet's own container is skipped because nobody labels it: no self-detection needed. `all` keeps the old behaviour, with `quiet.ignore=true` as the opt-out.
- **`quiet.source` only renames.** Naming a container doesn't opt it in: one label decides, one rule to explain.
- **Deploy-time only, no runtime toggle.** A runtime exclude list (per-source toggle, an Excluded sources page, self-detection) was designed and dropped: labels already live next to the service they describe and need no new UI. `paused` still stops collecting at runtime.
- **Breaking, with a banner.** An upgraded install follows nothing until containers are labelled. While Docker is connected in `labeled` mode with nothing followed, `/api/system` reports `docker_none_enabled`. The source list shows only what is live (`SourceInfo::listed`): a Docker source while a followed container is attached, anything pushed (HTTP, OTLP, pipe) while it has stored lines. Stopped, removed and not opted-in containers drop out at once; their lines aren't deleted and stay searchable until they expire, which is where to look at them. Before this, every row ever written to the `sources` table was listed forever, even at 0 lines. The retention job now refreshes the hub's line counts after it drops lines, so emptied sources leave without a restart.
- **Docker only.** HTTP ingest and `quiet pipe` are opt-in already: the sender chooses to send.

## v0.1.1 · redaction, server data, old formats, What's new (2026-11-23)

- **Redaction runs once, in the pipeline, before anything else sees the line** (`server/src/redact.rs`). After normalize and before ids, the store and the broadcast, so raw retention, fields, the FTS index, the stream, Copy, Raw, exports and retained history all hold the same `[REDACTED]` data. No reveal switch: what was redacted was never stored. Stored lines are not rewritten.
- **Credential keys match on the last key segment**, lowercased, `-` read as `_` (`password`, `authorization`, `cookie`, `api_key`, `*_token`, `*_secret` …). Values shaped like credentials are redacted under any key and inside free text: `Bearer` / `Basic` headers (the scheme is kept), JWTs, PEM private keys, and `key=value` pairs whose key is a credential.
- **Email and phone stay visible by default.** They are often what an operator searches by; a source hides them with `redact_pii`, and extra keys (last segment or dotted path) with `redact_fields`. A line that lost values carries `redacted:N`, which the field card and Raw read.
- **A redactor per source per batch.** Built from settings once per ingest batch and reused for its lines, so a settings change applies from the next batch without a lock on the hot path.
- **Test fixtures build fake credentials at runtime** (`redact::fixtures`), so secret scanners never see a literal token in the repo.
- **Writer transactions are `IMMEDIATE`.** A deferred transaction that upgrades to a write while another connection writes fails at once with "database is locked" instead of waiting on `busy_timeout`; starting writes as IMMEDIATE makes the timeout apply.
- **Old-format detection is per record, tag per source** (`format.rs`). A record is v0.1.0 only when it carries a field the old prompt asked for (`outcome`, `wideEvents.calls`, `msg` without `flow`, `status` without `status_code`); anything else says nothing. The hub keeps the last old/new arrival per source, so `/api/sources` tags cheaply; the tag clears 24 h after the last old record. The upgrade screen samples the newest 5,000 records.
- **What's new lives in the web app; the server keeps seen state** (`whats_new.rs`): per account and release, which items were seen and whether the banner was dismissed. Markers show only to accounts created before the instance first ran the release, so a fresh install starts clean.
- **Dropped records are counted, never kept.** Per minute and reason (text policy, parse limit, size limit, duplicate key) with their size, for Sources → Rejected.
- **Check my logs failing excerpts are redacted a second time** before they leave the server, in case a rule was added after the line was stored.

## Retained history, 5c · search across locations (2026-11-23)

- **Segments are searched with the store's own SQL.** A downloaded segment is opened read-only with a `TEMP` `partitions` row for its hour, then `search_sync` runs on it unchanged (filters, FTS, id index, histogram). No second query path to keep in step with the local one.
- **Coverage only for a range the user chose.** `/api/search` computes it only when `since` was given: the default window is the local one, and an hour that just expired locally must not start a history job on every search.
- **One record per hour.** When two destinations hold an hour (a copy in progress), the active one's is searched; the other is listed in coverage only.
- **A failing destination is tried once per job.** Its other hours are listed as not searched (`incomplete`) instead of each waiting on a timeout.
- **Jobs in memory, per user.** They answer one search and are cheap to redo; a restart drops them. At most 4 per user (starting a fifth cancels the oldest); finished ones are kept 15 minutes. Matches are capped at 5,000 per job, which is also what an export of a job holds.
- **Cache by checksum.** Files are named by the archived object's sha256 and checked against the catalog on download, so a stale or tampered object is refused and identical hours in two destinations share one file. LRU by bytes, apart from the disk cap.
- **Flow marker is a cheap check.** "Related history unavailable" shows when the flow starts within an hour of the local window's edge, or a segment already in the cache has one of its ids. It never downloads to decide; loading is the user's choice.

## Retained history, 5b · retention policy (2026-11-23)

- **A background worker, separate from the retention job.** `history/jobs.rs` runs a bounded step (32 object operations) every 5 s, at once when woken (a job added, a policy changed) and straight on while there is work: history retention first, then eviction, then jobs oldest first. Archiving stays in the retention job (5a), which must decide before it drops a local hour.
- **Jobs re-derive their work from the catalog.** `history_jobs` keeps kind, state, counts and backoff only. Backfill = complete local hours the active destination lacks; copy = hours the source holds and the target doesn't; delete = hours the destination still holds. A catalog row is written after the object is checked, so a restart mid-job just resumes; nothing is tracked per item.
- **History retention and eviction are continuous, not jobs.** They are recomputed each step from the policy and the catalog (`expired_hours` in the status is their progress), so lengthening the window again simply stops them. Shortening needs `confirm` with a preview (`409 confirm_required`).
- **Defaults: keep 30 days, evict oldest at capacity.** (Built as "keep indefinitely"; the v1.1 storage boards changed the default to 30 days, `DEFAULT_RETENTION_DAYS`.) Capacity is opt-in (owner-set, or the Garage bucket quota for `garage-local`), so evict only acts on a limit someone chose. Eviction never deletes the newest hour, so a capacity smaller than one hour can't loop.
- **Refused vs transient.** `PermissionDenied` / `Unauthenticated`, or AccessDenied / object lock / 403 / Forbidden in the message → refused: hours marked `cleanup_blocked`, banner, backoff 5 min doubling to 6 h. Anything else backs off from 30 s to 15 min without marking hours. The backoff lives on the destination row, so it survives restarts.
- **Copy server-side only when it can be.** Same kind, endpoint, bucket, region and access key → `copy`; otherwise download → upload. Each copied hour gets a fresh manifest pointing at its new key. A source object that is gone is skipped and its catalog row dropped.
- **Backfilled hours aren't uploaded twice.** When an hour expires, `archive_hour` builds its segment, and if the destination already holds that hour with the same line and byte counts, it keeps the existing object.
- **History issues are one per kind** (`history_unavailable`, `history_at_capacity`, `history_cleanup_blocked`) in `SystemState`, so they show and clear independently.
- The Settings screens follow the design doc and still need comparing with the Paper boards "v1.1 storage & retention".

## Retained history, 5a · store and connectors (2026-11-23)

Design agreed in `docs/v0.1.1-storage-design.md`: local SQLite stays the default and works alone; retained history is optional, in Garage next to quiet or a bucket the owner brings.

- **Segments are SQLite files with the store's own tables.** `build_segment` opens a new file, ATTACHes `quiet.db` read-only (URI `mode=ro`) and copies one hour (`l_`, `i_`; the contentless FTS rebuilt from the copied lines) plus a `segment` metadata table, then VACUUMs. It runs on its own connections in `spawn_blocking`, never on the writer thread. History will be read with the same SQL as local hours.
- **`object_store` (0.14) without `aws-lc-rs`.** Features `aws-base` + `reqwest` + `ring`, with our own `reqwest` (`rustls-no-provider`) and `rustls` (`ring`). The default `aws` feature pulls `aws-lc-rs` (C + cmake), a risk for the musl / scratch image. The ring provider is installed once (`remote::init_tls`) before any client is built. Roots come from the system store: the image now ships `/etc/ssl/certs/ca-certificates.crt` (`SSL_CERT_FILE`).
- **Secrets: `chacha20poly1305`.** RustCrypto's pure-Rust AEAD (audited, maintained, no C, small: `chacha20` + `poly1305`). One 32-byte key in `<data dir>/secret.key`, created 0600; values stored as `nonce ‖ ciphertext`; nonces from `rand`. Losing the key file means re-entering secrets, never exposing them.
- **Instance id in an `instance` table** (`k`, `v` text) rather than the store's `meta` table (integers only, and absent with `--store memory`).
- **Archive in the retention job, not a separate worker.** Oldest first, one hour at a time; HEAD checks the uploaded size; the hour is dropped only after the catalog row is written. A failure stops the pass and holds the rest (`Retention::hold_hours`: the instance window waits, per-source windows and the cap still run). Backoff 30 s doubling to 15 min, shown in a `history_unavailable` system issue.
- **Gaps are computed, not guessed.** The job lists stored hours before and after the sweep; an hour that disappeared without a catalog row is a gap, with its reason from what the pass knew (waiting → `destination_unavailable`, expiring with nothing active → `no_destination`, else `disk_cap`). Nothing is recorded before history was first turned on.
- **Garage bootstrap through the v1 admin API** (`/v1/status`, `/v1/layout`, `/v1/layout/apply`, `/v1/bucket`, `/v1/key`, `/v1/bucket/allow`), pinned to `dxflrs/garage:v1.1.0`, in an overlay compose file so the default stack is unchanged. Checked against a real Garage 1.1: layout, bucket, key, Verify, then two hours archived when the window was shortened.
- **Not in 5a:** history retention, capacity, copy history, deleting a destination's data (5b, built), multipart uploads for very large hours, `quiet storage reindex`, and searching history (5c). The Settings screens follow the design doc and still need comparing with the Paper boards "v1.1 storage & retention".

## Docker source identity, d-docker-identity (2026-10-23)

Replaces d-sources (swarm service → compose service → container name). On Parnion that key merged 46 running containers into 23 sources: every `postgres` (5 projects), `redis` (4), `web` (4), `backend`/`frontend` (4 each), and RCH prod + staging `api`, `auth`, `dashboard`, `payment-worker`, `minio`, `garage`. A merged source took its group from the first container, so the rest looked missing. Legivent's staging/prod Postgres and Redis merged the same way.

- **Key = what survives a redeploy and is unique on one daemon.** `quiet.source` (merging on purpose stays possible) → Swarm service name, which already carries the stack (`.<slot>` after slot 1; task ids change every deploy, slots don't; global services have no slot and quiet sees one node) → `<compose project>.<service>` (`.<n>` after container 1) → container name. `.` as the separator: Compose project names can't contain it, it needs no URL escaping, and `source:<key>` parses.
- **Replicas are separate sources** now (the old design merged them); each has its own label (`worker #2`).
- **Friendly label, server-side.** `Hub::list` labels each docker source with its service name, adding ` · <project or stack>` only when another source shows the same name (including an unlabelled stored source of that name). `/api/sources` sends it as `display_name` when the owner set none, so every screen picks it up without a web change; the real key is still `name` (tooltip, breadcrumb, search).
- **Migration by alias, not by rewriting lines.** Runs once (settings key `docker_identity.migrated`) on the first Docker connect: an old source whose running containers are exactly one, with a new key, gets an alias (key → old name) so it keeps its lines, settings, custom group, mutes and `source:` searches. An old source that merged several keeps its lines and settings (shown "merged, before the split" until restart) and ages out with retention; each new source inherits its settings minus the display name, plus its custom group. Stored lines are never renamed (no FTS / partition rewrite, nothing to lose). A later container whose key equals an alias target gets `.container`.
- Not done: removing the emptied merged source automatically (Sources → remove still works); renaming its stored lines into one of the new sources (they can't be told apart: lines don't record their container).

## Field card Diagram tab (2026-10-23)

Approved by Kwaame 2026-10-23 (boards v0.1-04.8 … 04.14, 09.4), PNG export in the first cut.

- **Custom layout, no graph library.** Cards sit in columns by depth (left → right) or bands (top → down), each centred on its parent row when free, else below the card above it; edges are square SVG elbows. A tree needs no general graph layout, so @xyflow/elkjs/dagre were not worth their weight. Pan/zoom is a CSS transform; the minimap is SVG.
- **Lazy chunk.** `components/diagram/diagram-view.tsx` + `lib/diagram.ts` load on first use; the card only imports `lib/diagram-stats.ts` (thresholds + the "17 keys · 4 objects · depth 2 · 812 B" label).
- **Thresholds are constants** in `lib/diagram-stats.ts`: depth 3, 5 array items, 200 keys / 32 KB. Keys count across every object (the boards disagree: 04.8 shows root keys, 04.11 the total).
- **PNG export draws on a canvas** from the same layout and the theme's CSS variables (no html-to-image dependency). It draws what is open; masked values arrive masked from the server.
- **Filter by value** uses `dotted.key:value` (the server walks dots); through an array (no index syntax in the search language) it searches the value as a phrase.
- **Use as a flow id…** opens Settings → Flow id order with `?add=<dotted.key>` staged at the end, unsaved (owners save; members see a note).
- **Esc** is handled in the capture phase while the diagram is open, so it closes the menu / search / full screen / the diagram before the flow's "back to stream".
- **Remember collapsed branches** stores folded/opened paths per source in localStorage.
- Not built: a separate flat logfmt diagram (parsed lines already have fields and get the normal diagram); plain-text lines keep Fields disabled as before (the 04.12 board shows guessed fields).

## v0.1 design parity (2026-10-22, PR #11)

Choices made while matching the v0.1 boards (`docs/v01-parity.md` has the
per-board status). Source grouping has its own section further down.

- **Large exports are prepared on the server** (05.7, replaces the earlier
  "prepared in the browser" choice; asked for in the follow-up). Over ~100k
  lines (the dialog's estimate) Download starts `POST /api/export/jobs` with
  the same query string as `/api/export`; the dialog polls
  `GET /api/export/jobs/:id` once a second ("Preparing N lines · % · done /
  total · ~Ns left", where time left is the pace so far), Cancel is
  `DELETE`, and the dialog can be closed. Ready → the "Export ready · file ·
  size" toast (05.8) and the dialog's Download fetch
  `GET /api/export/jobs/:id/download`. Rules: session only (a `qx_` token
  stays read-only on `GET /api/export` for its one query; a curl of a huge
  export simply streams); members always masked; a job is visible only to the
  user who started it (others get 404); at most 4 preparing at once, 2 per
  user (429). Files go to `<data dir>/exports` (temp dir without one), are
  deleted on cancel, on failure, an hour after they are ready and at startup.
  The range is fixed when the job starts and the **retention window waits
  while any job is preparing** (the disk cap does not), which is how "lines
  that expire meanwhile are still included" holds. Jobs live in memory: a
  restart drops them (and their files).
- **Stream histogram = the last hour in one-minute bars, stacked by level**
  (`/api/stream/stats`). The board shows ~96 bars over a longer span; an hour
  matches what the live stream is about and keeps the stats query cheap.
- **Remove source = pause ingest + hide + purge its lines, and revoke its
  tokens, in one step** (06.4; `POST /api/sources/:name/remove`). There is no
  source table to delete from; a Docker container that logs again comes back.
  The dialog shows "Also revoke its token qi_••••…" (on by default) only when
  tokens are **bound** to the source; any-source tokens are shared, so they
  are never revoked here (the dialog points at Ingest tokens instead). Undo
  follows token revoke: the toast offers it for 15 s, the server allows token
  restore for 60 s; Undo restores the revoked tokens and puts the source's
  previous settings back (un-pause, un-hide). Deleted lines stay deleted and
  the toast says so.
- **Muted lines** (06.3) are per-source rules in the source's settings
  (`SourceSettings.muted`, ≤ 32): `field:value` compares the field's value
  (dot path, as text) case-insensitively with `*` wildcards; plain text
  matches anywhere in the raw line. They are matched **in the browser**, on
  the lines the stream and search already have, so "Show muted" is instant
  and lines stay stored, counted (histogram, level counts, totals) and
  searchable, as the board says. Stream and Search show "N muted · Show muted ·
  Edit rules" when any line in view is muted. Cost: a stream backlog that is
  mostly muted lines shows fewer rows (the server does not top it up), and a
  search page can look short until the next page loads.
- **Muted lines in search** (Kwaame, 2026-10-22): muted lines stay hidden from
  Search by default, but "Include muted lines in search" can show them,
  **dimmed with a `muted` tag**. It is a setting at two levels: a per-source
  choice in the source's Muted lines panel (`SourceSettings.search_include_muted`:
  inherit / on / off) over an instance default in Settings → General
  (`GeneralSettings.search_include_muted`), which follows the storage
  precedence: saved in the UI → `--search-include-muted` /
  `QUIET_SEARCH_INCLUDE_MUTED` → off (`GET /api/settings` → `muted_search`
  says which). The note reads "N muted lines included · Hide" when they are in
  the results. Show muted / Hide on a search is a one-off override kept in the
  URL (`muted=include|hide`) so it survives reloads and shared links; without
  it the setting applies. **The stream is unchanged**: always hidden until
  Show muted, because a live tail is where the noise hurts. **Exports from
  search follow what the search shows**: the dialog sends `muted=auto` (per
  source, as the setting says) or the override (`hide`; `include` = the
  default), so the server applies the same rules (`server/src/mute.rs`, a
  port of `web/src/lib/mute.ts`, kept in step by tests on both sides). Without
  `muted=` an export keeps every line, as before (flows, existing curls). The
  dialog's size estimate still counts muted lines (it is one `/api/search`
  count), and a server-prepared export's progress counts lines read, then
  settles on the lines written.
- **Flow minimap** (04.3) is drawn on long flows (the same ones that get the
  All steps / Problems only toolbar): one tick per step, a folded run drawing
  a tick per step it holds, errors red and warnings amber, positions measured
  from the laid-out canvas; click or drag moves the canvas, arrow / Page /
  Home / End when focused.
- **"Stopped sending" banner** (06.1): a source that had lines earlier in the
  hour and none in the last three one-minute buckets, so it shows after about
  2–3 minutes of silence.
- **Similar values** (05.3) are computed in the browser: on zero results the
  page runs a wider search for stems of the query words (`payout_reversed` →
  `payout`, `rever`) and offers the `key:value` pairs it finds. No server
  endpoint yet.
- **Timezone** (07.10) is a searchable input over the browser's IANA zone list
  (`Intl.supportedValuesOf`) plus `local`, not a plain select: the list has
  400+ entries. A zone the browser doesn't know can't be saved.
- **Grouping: env wins and locks the UI**; **auto order is `quiet.group` →
  Compose project → Swarm stack** (details in *Source grouping*).
- **Custom flow id keys** (07.8) are stored in the existing `key` column of the
  id index: 0–3 for the built-ins, the field name as text for a custom key
  (SQLite keeps a non-numeric string in an INTEGER column). No migration. At
  most 8 custom keys; a key matches an exact top-level field first, then the
  dotted path, at its place in the order.
- **Check my logs** (Guide 11.x) is a heuristic scorecard over the newest lines
  of one source (`GET /api/sources/:name/lint`, sample 1000): JSON, timestamp,
  level, service, msg, canonical line, request_id, job_id, job ↔ request_id,
  error object, outbound calls, PII. Each check passes or warns by share of
  lines at per-check thresholds (e.g. JSON pass ≥ 95 %, warn ≥ 50 %), is `na`
  when nothing applies, and carries a one-line fix. PII is pattern matching
  (email / phone shapes in values), so it can miss or over-flag.
- **Undo on token revoke** (08.3): revoke takes effect at once; for 60 s
  (`UNDO_REVOKE_MS`) an owner can `POST /api/ingest-tokens/:id/restore` and the
  same secret works again. After that it is 409 and the token stays revoked.
  The toast offers Undo for 15 s.

**Open questions**
- Should muting move to the server (so backlogs and pages are topped up past
  muted lines), at the cost of a reconnect when "Show muted" toggles?
- Should similar values move to a server endpoint (one pass over the window
  instead of a second search from the browser)?

## Slice 6 · Settings, storage, per-source settings, system states (2026-10-22)

Scope agreed beforehand: retention / disk cap / purge in the UI over the slice 2
job, live storage usage, per-source settings, General, failure states with
`/api/system`, and a memory review against the 256MB prod limit.

**Persistence and precedence**
- One `settings (k, v JSON, updated, by)` table in `quiet.db`: keys `general`,
  `storage`, `flow_ids`, `source:<name>`. Read into memory at start; a write
  goes to SQLite first, then memory. A value this version can't read is logged
  and skipped, never fatal. Always on disk (even with `--store memory`), like
  accounts.
- Storage precedence: **UI value > `--retention`/`--max-disk` (or env) >
  built-in default.** The UI wins because it is the only place an owner can
  change it without a redeploy, and the page shows the origin of each value
  (*set here / from flag / default*) with "use flag" to delete the saved one.
  Cost: a changed flag looks ignored while a UI value exists; documented in the
  README and the prod compose comments.
- Window choices in the UI are 1h / 24h / 3d / 7d (page 11 boards, decisions
  d-Retention); the API takes any whole hour between 1h and 7d. The cap must be
  ≥ 10 MB. "At the cap" has one behaviour (drop the oldest hour) and is shown
  read-only.
- The retention job reads the settings on every pass and is woken by a change
  (`Notify::notify_one`, so a change during a sweep isn't lost); a shorter
  window or lower cap applies within a second instead of a minute. Search and
  flows read the live window too (`AppState::retention_ms()`).

**Per-source settings**
- Display name (stored lines keep the real name), hidden (left out of the
  sidebar only; still stored, searchable, listed under Sources), pause ingest
  (the pipeline drops the source's lines before parsing and counts them; Docker
  lines dropped while paused are not backfilled), a window ≤ the instance's
  (enforced on save; if the instance window later drops below it, the instance
  window wins), id keys + order, default level filter, export masking.
- Per-source windows delete line by line inside the hourly tables (lines, the
  contentless FTS5 rows via the `'delete'` command with the original text, the
  id index, counters); an hour left empty is dropped whole. Volume per source is
  counted per hour in a new `source_hours` table, written with the lines and
  backfilled once for databases from earlier slices, so Storage never scans lines.
- The stream opens with the source's default level unless the URL has a level;
  `level=all` overrides a default.

**Correlation ids: which keys count, order, match by key**
- Slice 4 showed the id order read-only. Now: Settings → Flow id order (instance)
  and a per-source override choose which of the four keys count and in what
  order. A key left out is not a correlation id for that source: not shown on
  the row, not indexed for new lines, not followed when stitching.
- It is applied inside `normalize` through a process-wide policy (`idpolicy.rs`)
  because stored lines are re-derived with `normalize` on every read; threading
  a handle through every read path (ring, SQLite rows, export, flows) would touch
  all of them for the same result. The server's `Settings` installs it; tests and
  `Settings::memory()` never do. Old index rows for a key that no longer counts
  are ignored by stitching (a line joins only if its re-derived ids carry the id).
- Answers the slice 3 open question (ids matched by value): new **match ids by**
  setting, `value` (default, unchanged behaviour: `data.request_id` on a job
  links it to the request) or `key` (only the same key links; a numeric
  `job_id` 42 never merges with `request_id` 42). An id typed in (`/flow/42`)
  matches any key at the start. Kept `value` as default: Kwaame's worker lines
  carry the request id under `data.request_id`, which is a different spelling
  but the same canonical key, so `key` would also work for them; flip it if
  numeric ids collide.
- Custom id fields (07.8's "Add a field, e.g. x-request-id") are not built: the
  index stores one of four canonical keys. Open question.

**Masking**
- Per source: built-in groups (email, phone, name, ip, user_agent) can be
  switched off and extra keys added (a bare key matches at any depth, a dotted
  path matches exactly). Applied server-side in exports (members always masked,
  owners when `mask=pii`). The stream, flows and field card still show values
  unmasked to signed-in users; server-side masking of every line response for
  members is not in this slice (open question).

**Purge**
- `POST /api/storage/purge` (owner, CSRF): everything (`confirm: "purge"`, drops
  every hour including the newest, clears the ring) or one source
  (`confirm: <name>`). The writer is flushed first so a line from a moment ago
  goes too. Logged at warn with who did it.

**System states**
- `GET /api/system` (any signed-in user) → issues: Docker unavailable (error
  text from the socket discovery merged from main), disk near cap (≥ 90%), at
  cap (the cap dropped hours within the last hour, or ≥ 100%), data volume low
  (`statvfs`: < 500MB or < 5% free; `libc` added), store write errors (the
  SQLite writer and refused appends; `database or disk is full` is recognised),
  ingest requests refused in the last 15 min.
- Refused ingest requests are recorded in memory, grouped per minute by
  endpoint/status/reason/source/token preview, kept 24h (≤ 2000 groups);
  bodies and remote addresses are not kept (the receiver has no peer address
  without extra plumbing). The source is known when the request named it
  (`X-Quiet-Source`); token-bound sources can't be attributed on a 401 because
  the token didn't resolve. Restart forgets them.
- UI: one banner per issue across the top of the app, dismissible per tab
  (sessionStorage) until the issue clears; Docker has troubleshooting steps.

**Memory (256MB prod limit)**
- Slice 2's ring was 10k lines per source with no byte bound. A parsed line
  costs roughly raw + 3× raw (serde_json map) + summary + ids; at ~800 B lines
  that is ~3–4 KB, so 10k lines ≈ 35 MB per source and 6–8 sources would pass
  256 MB on the ring alone.
- Now: `--ring-memory` / `QUIET_RING_MEMORY`, default **64MB** (estimated) for
  every ring together, split evenly between sources; a ring over its share drops
  its oldest live lines (stored lines are untouched; the stream backlog just
  starts later for chatty sources). `QUIET_RING` (lines per source) stays as a
  second bound. That leaves room for SQLite caches (~2 MB × 5 connections), the
  broadcast fan-out (Arcs), search/flow/export pages and the runtime. The
  estimate is a heuristic (`line_cost`), not measured allocation.

**UI**
- Settings nav (v0.1 boards): General · Account · Members · Ingest tokens ·
  Flow id order · Storage · Appearance. General is per 07.10 minus public URL,
  timestamp format, max line size and keep-non-JSON (not in scope); theme moved
  to Appearance. About (07.6) is not built; the version shows in Appearance.
- `/sources/$name?tab=` (06.2 / 06.5 / 06.6, modest): Overview (stats,
  connection), Rejected, Settings. No fields-detected table, histogram or
  malformed-lines tab yet.
- Timezone: `fmtTime`/`fmtClock` take the instance zone (Intl, cached
  formatters); `local` keeps the browser's.
- Stream direction: instance default from General, per-browser flip stored in
  localStorage; `j`/`k` follow the visual order.
- Instance name: tab title (`legivent · quiet`), user menu header, invite page
  "Join legivent"; exposed signed out via `/api/auth/state` (it's shown on the
  invite page anyway).

## Slice 5 · Accounts, auth, members (2026-10-22)

Scope agreed beforehand: local email + password accounts, first-run owner
setup, roles owner/member, copy-link invites (SMTP invites are v0.2), owner
reset links + a CLI for locked-out owners, every `/api` route behind a
session, `qi_`/`qx_` tokens keep working without one.

**Storage**
- Four tables in `quiet.db`: `users`, `sessions`, `invites`, `password_resets`.
  Accounts are always on disk under `--data-dir`, even with `--store memory`:
  forgetting them on restart would hand owner setup to whoever arrives first.
- Passwords: argon2id with the `argon2` crate's defaults (19 MiB, t=2, p=1,
  OWASP's recommendation), PHC strings, random 16-byte salt. Unknown emails
  are verified against a dummy hash so they cost the same as a wrong password.
  `argon2`/`blake2` are compiled with opt-level 3 in dev builds (tests and
  `make dev` would otherwise take seconds per hash).
- Session ids, invite and reset tokens: 32 random bytes, hex; only SHA-256 is
  stored. Prefixes `inv_` / `rst_` for links (the design's `inv_` kept);
  session cookies have none.
- Minimum password length 12 (as on the design boards), max 256.

**Sessions**
- Cookie `quiet_session`: HttpOnly, SameSite=Lax, Path=/, `Secure` when
  `X-Forwarded-Proto: https` (`QUIET_COOKIE_SECURE=auto`, default; `on`/`off`
  force it). quiet itself never terminates TLS, so the proxy header is the
  only signal; trusting it is safe because a spoofed `https` only makes the
  attacker's own cookie stricter.
- "Keep me signed in" (default on): 30 days absolute. Off: browser-session
  cookie, forgotten server-side after 12 hours. No sliding expiry; `last_seen`
  is written at most once a minute (the sessions list and members list show it).
- Open WebSocket streams re-check their session every 30 s and close with code
  4401 when it ended; the UI then shows "session expired" instead of reconnecting
  forever with a stale cookie.

**CSRF**
- Two layers. (1) Same-origin: unsafe methods and WebSocket upgrades must carry
  an `Origin` (or `Referer`) whose host matches `Host` or `X-Forwarded-Host`;
  `Origin: null` and `Sec-Fetch-Site: cross-site` are refused. Requests with
  neither header (curl, scripts) pass layer 1. (2) Cookie-authenticated unsafe
  requests must send the session's CSRF token in `X-Quiet-Csrf` (random per
  session, handed out by `/api/auth/state` and every sign-in response,
  compared in constant time).
- The public auth routes (setup, login, invite/reset accept) get layer 1 only,
  which stops login CSRF.
- No CORS is configured, so a cross-site page can't send the custom header at
  all; layer 2 holds even if a proxy rewrites `Host` oddly.

**Login backoff**
- In memory, per `email:` and per `ip:` key. 5 free failures per email, 20 per
  address inside a 15 min window, then 1 s, 2 s, 4 s … capped at 15 min
  (429 + `Retry-After`). A success clears the email key only. Unknown invite and
  reset tokens count against the address too.
- Client address: the socket peer, or with `QUIET_TRUST_PROXY=on` the rightmost
  `X-Forwarded-For` hop (what the trusted proxy itself saw) / `X-Real-IP`.
  Off by default because a spoofable header must not decide lockouts.
- Not persisted: a restart forgives failures. Accepted for v0.1.

**Gating**
- Router split: `/health` and `/ready` open; public auth routes behind the
  origin check; everything else behind `auth::gate` (a `route_layer`, so it
  runs before extractors; an unauthenticated WebSocket upgrade is a 401, not a
  half-open socket).
- `GET /api/export` with an `Authorization` header skips the session; the
  handler already rejects anything but a valid `qx_` token for that exact
  query. Any other route ignores bearer tokens.
- Ingest endpoints belong to the receivers and were never under `/api`; they
  keep using `qi_` tokens (`QUIET_INGEST_AUTH`). Unchanged.
- `/api/health` now needs a session (it lists receivers, disk use and token
  counts). The signed-out pages read version (and, during first run only, host
  checks) from `/api/auth/state` instead.

**Members' rights** (owner decides everything; members read)
- Member: reads every source, the stream, search, flows; exports with PII
  always masked (server-side; a member's `qx_` token is only issued for a
  `mask=pii` query, else 403 `mask_required`); sees the members list (no
  invites) and the ingest token list (previews only); manages only their own
  name, email, password and sessions.
- Owner only: create/revoke ingest tokens, create/revoke invites, change roles,
  remove members, make reset links. Several owners are allowed (the design's
  "1 per instance" became "at least 1"); the last owner can't be demoted or
  removed, and an owner can't remove themselves (ask another owner).
- Every role change, removal, invite, reset link and token change is logged
  with who did it (`tracing` info lines; no secrets).

**Passwords and recovery**
- Changing your password needs the current one and signs out every *other*
  session (the board said other sessions stay; signing them out is what makes
  a password change useful after a leak, and the copy now says so).
- Changing your sign-in email needs the current password.
- Owner reset link: `POST /api/members/:id/reset-link`, one use, 24 h, a newer
  link voids older ones; using it sets the password and signs that user out
  everywhere. No email.
- Locked-out owner: `quiet admin reset-password <email> [--data-dir] [--url]`
  prints a one-time link valid for 1 hour. It writes to the same `quiet.db`
  (SQLite WAL), so it works while the server runs. The design's
  `quiet user reset-password` printing a one-time *password* became a link:
  same flow as owner resets, no password in terminal scrollback, nothing to
  force-change at next sign-in.

**`QUIET_AUTH=off`**
- Kept, for local development only: every request is a synthetic local owner,
  no cookie, no CSRF. The server refuses to start with `off` unless `--addr` is
  a loopback address, or `QUIET_AUTH_OFF_ANY_ADDR=on` is set: in a container
  quiet must listen on `0.0.0.0` and cannot see that the port is published on
  the host's loopback only, so `QUIET_AUTH=off make up-history` needs the
  opt-out (set in `docker-compose.history.yml`). Default `on` everywhere, including `make dev` and both
  compose files (setup takes ten seconds once per data dir).

**Listening address**
- With sign-in on, binding `0.0.0.0` is safe; the README, compose files and
  connect panel no longer say "loopback until accounts". The binary's default
  stays `127.0.0.1:7070` (the image uses `0.0.0.0`). TLS stays the proxy's job.
- Every response carries `X-Frame-Options: DENY`, `X-Content-Type-Options:
  nosniff` and `Referrer-Policy: same-origin` (invite/reset tokens are in the
  path and must not leak through a Referer).

**UI**
- Routes `/setup`, `/signin?redirect=`, `/invite/$token`, `/reset/$token`
  render without the app shell. The root route's `beforeLoad` reads
  `/api/auth/state` (cached in React Query, updated by the mutations, never
  polled) and redirects: no users → setup, no session → sign in with
  `redirect` = where you were (only same-origin paths are accepted).
- A 401 `session_expired`/`session_required` from any call (or stream close
  4401) opens the "session expired" dialog over the current page (board 01.5);
  signing in again keeps the page and refetches.
- Invite page locks the email when the invite names one; expired/used/revoked
  invites show the board 01.4 card with who created it and when. Path params
  are zod schemas: a malformed link renders "This link is broken" without a
  request.
- Members (07.2): an invite link is shown once (only its hash is kept), so the
  design's "Copy invite link" on a pending row became "New link" (creates a
  fresh link with the same email/role and revokes the old). Rows: role select
  and a ⋯ menu (reset link, remove) for owners; read-only for members.
- Account (07.1): profile, password (meter), sessions with sign out / sign out
  everywhere else.
- New `components/ui/dropdown-menu.tsx` on Base UI Menu with no GroupLabel
  export (the legivent #162 crash); a jsdom test opens it.

## Source grouping (2026-10-22, PR #11)

Asked by Kwaame (modelled on a container manager's Containers view), then made
configurable because it ships as an update. Boards v0.1-06.7, 06.8, 03.8,
03.9, 07.11.

- **Labels, not names.** Docker sources keep the first container's labels
  (server memory only, never sent to the browser). The group is worked out on
  every `/api/sources` read, so changing the setting regroups live with no
  restart and no change to stored lines.
- **Modes** (Settings → General → Source grouping): **auto** (default):
  `quiet.group` label → `com.docker.compose.project` → `com.docker.stack.namespace`
  → Standalone. Compose comes before stack because Kwaame listed it that way
  (the first cut had stack first; a container rarely has both). The
  `quiet.group` override in auto was asked for "if trivial": it is one lookup.
  **label**: one Docker label key the owner names (default suggestion
  `quiet.group`); containers without it are Standalone. **off**: no groups;
  `group`/`group_kind` are `null` and every list is flat.
- **Pushed sources** (HTTP, Vector, Fluent Bit, OTLP) are one **Ingest** group
  in auto and label mode: they have no Docker labels.
- **Precedence: env wins and locks.** `QUIET_GROUP_BY` / `QUIET_GROUP_LABEL`
  (or `--group-by` / `--group-label`), when set, override the saved value and
  the control becomes read-only ("set by env"); `PUT /api/settings/grouping`
  answers 400. This is the opposite of storage (UI wins over flags). Kwaame
  first asked for UI > env, then the 07.11 board and his follow-up said env
  wins and locks; the later instruction is what is built.
- **Preview** (`GET /api/sources/grouping-preview?mode=&label=`) groups the
  current sources with a draft mode/label on the server, plus "found on N of
  M" for the label, so the Settings preview updates as the owner types without
  exposing labels (they can hold secrets, e.g. proxy auth).
- **UI**: Sources page (group rows with kind tag compose / stack / label /
  docker / push, `N/M sending · K shown`, aggregate lines/s, Search this group
  · 24h, ⋯ menu: search these N sources, collapse group, collapse all, copy
  project name, ignore all N; member dots on collapsed headers; "all stopped"
  tag + explanation row; indent guide on nested 36px rows), sidebar (compact
  headers, single-line 28px items, collapse/expand all), stream top-bar source
  picker (group / name; ↑↓ move, ← → fold, ↵ streams), ⌘K (sources under their
  group, a Groups section that opens `/sources?group=…`, "Search <group> ·
  24h"), and the All · Standalone · Compose / Stack filter (custom-label groups
  count as Compose / Stack). "Sending" = a line in the last 60 s.
- **Collapse state** is one list in localStorage (`quiet.source-groups.collapsed`),
  shared live by the Sources page, sidebar and picker. The open source stays
  visible in a collapsed sidebar group. Collapsed rows on the Sources page stay
  mounted (hidden) so the Erroring count and stopped banner still see them.
- **Ignore all N** = pause ingest + hide each source (the per-source settings
  already have both), after a confirm dialog; reversible per source. Stored
  lines stay until they expire.
- **Decided out for v0.1**: streaming a whole group. The stream stays one
  source at a time; a group in ⌘K opens Sources, never the stream.
- Docker grouping could not be checked on screen with real containers in the
  build sandbox (no Docker there); it is covered by server tests on label
  sets and by UI tests.
- The Sources page keeps the 06.1 stat cards above the filters (06.7 omits
  them; both are v0.1 boards).
- **Field card values copy on click** (Fields tab only; keys and types unchanged): the value is its own button over a row-wide pick button, since a button can't nest in the row button; the rest of the row still picks the field for Filter by value.

## Custom source groups (2026-10-23, boards v0.1-06.9 – 06.12, 07.10)

- **Model.** `source_groups` in the settings table: `{ groups: [{ id, name,
  order }], assigned: { source → group id } }`. Ids are `g_` + 8 hex, so a
  rename keeps assignments and the UI's collapse state (`manual:<id>`).
  Names: 1–48 characters, trimmed, unique ignoring case; at most 64 groups.
- **Placement.** `/api/sources` applies assignments on each read: a moved
  source gets `group_kind: "manual"`, `group_id`, and its automatic group in
  `auto_group` / `auto_group_kind` (for "Automatic" and "N moved to …").
  Assignment wins over `quiet.group` → Compose → Stack → Standalone, and over
  Ingest for pushed sources. Custom groups sort first, in their own order;
  `custom_groups` is listed in `/api/sources` so every view orders the same.
- **Off** leaves `group` null (flat) but keeps groups and assignments; they
  return when the mode does. **`QUIET_GROUP_BY` locks the mode only**, never
  custom groups.
- **Delete** drops the group and its assignments; sources fall back to
  automatic grouping, lines are untouched. The UI offers Undo (recreate with
  the same name, sources and position).
- **Permissions.** "Owners and admins" = the owner role (v0.1 has owner and
  member only). Writes are owner-only (403 `owner_only`) and need CSRF; any
  signed-in user reads.
- **API.** `GET/POST /api/source-groups`, `PATCH/DELETE /api/source-groups/:id`
  (`{ name?, order? }`), `PUT /api/source-groups/assign` (`{ sources, group |
  null }`). Create takes the dialog's picked sources in the same write.
- **UI deviations from the boards.** The New group checklist narrows to the
  filter (the board shows non-matching rows too); Settings → General keeps the
  full Source grouping controls inline (as before) and adds the "make your own
  groups from Sources · N custom groups" row with a Sources → link, rather
  than a compact select row; the Type column still shows the receiver
  (`docker`), not `swarm`.

## JSON sent as a string (2026-10-23)

- **Display only, never stored rewritten.** Lines are stored as sent; the UI
  parses string values that, trimmed, start with `{`/`[` (or a double-encoded
  `"…"` holding one) and yield an object or array (`web/src/lib/json-string.ts`).
  Caps: 256 KB per string, depth 32, 200 strings per line, 4 levels of strings
  inside strings; an LRU of 500 parses plus a WeakMap per fields object.
- **Where.** Field card Fields / JSON / Diagram (one toggle, "Show as sent",
  shared by the three tabs; Copy and Download .json follow what is shown), and
  the stream row preview. Raw is untouched.
- **Search can't see inside.** Server filters (`key:value`, SQL `json_extract`)
  only reach real fields, so a value from inside a string filters as a text
  search for the value (Fields: "Search for <key>"; Diagram: Filter / Exclude
  value). Making `json_extract` step into string JSON was left out (needs
  per-path `json()` nesting in SQL; not small).
- **Ingest ids.** `collect_ids` and custom dotted id keys step into a string
  field holding a JSON **object** (≤ 64 KB, arrays not looked into), so a
  `message` carrying `{"request_id":…}` joins its flow. Top-level ids still
  win the display id. Applies to lines ingested after the upgrade.

## Histogram click → jump (2026-10-23)

- **Stream.** A bar is a button only when it has lines for the levels on.
  Clicking pauses (the existing `follow = false` state), then: if the buffer's
  oldest line is older than the minute, scroll there; otherwise fetch
  `/api/search?source&levels&q&since=<minute>&until=<oldest buffered>&order=oldest&limit=1000`
  and show those lines above the buffer (deduped by id) until the stream goes
  back to live. No server change: search already takes the stream's filters.
  If the gap is wider than one 1000-line page, the footer says so; the rows in
  between are not loaded (scroll on Search for those).
- **Scroll target.** The first row of the minute in display order goes to the
  top (newest-at-bottom: its first line; newest-on-top: its newest line). If
  every line of the minute is hidden client-side (muted), the nearest row.
  The programmatic scroll is ignored for 400 ms so it never reads as "back at
  the live edge".
- **Search.** A bar overlapping the loaded results scrolls there; otherwise the
  page is re-anchored with `at=` (unix ms): newest first `until = at` (the
  bar's last ms), oldest first `since = at` (the bar's start). The histogram,
  total and searched/took come from a separate one-line overview query over
  the whole range while `at` is set; "now" stays pinned so the histogram does
  not move. Changing query, source, range or order clears `at`; an `at`
  outside the range is ignored.

## Muted lines: row hover mute + two scopes (2026-10-23, built)
Kwaame approved building the proposed boards (2026-10-23 16:39). Built: Stream 03.15–03.23, Sources 06.13–06.25, Settings 07.12–07.20, light 09.6–09.8 (light boards follow from the theme tokens). Mobile (iOS / Android) boards are not in this change.
- **Data model.** `MuteRule { id, scope: source | global, enabled, shape: route | method_route | message | field | text, field, value, method, created_by, created_at, origin: hover | manual }`. Global rules are the `muted_global` settings key; each source keeps `muted_global_off: [{ id, by, at }]` ("Don't apply here"). A line is hidden when any enabled rule that applies matches (global ∪ source). Old `{ field, value }` rules load as `field` (or `text` without a field, `message` for `msg`) with the same matching, and get ids on first start (saved once). The instance include-in-search default stays in `general.search_include_muted` (written by `PUT /api/mute/search`), so no data moves.
- **Route rules.** Every route field (`route`, `path`, `http.route`, `req.url`, `url`) is tried, reduced to its path (scheme, host, `?query`, `#hash` dropped); the hover button picks the first one found for the label and `from <field>`. `*` matches within one path segment (route) or any run (field rules). Method + route is a two-field rule (`method`, `http.method`, `req.method`, `request.method`, `http.request.method`).
- **Counts.** `/api/mute/stats` and `/api/mute/preview` scan the stored window newest first, at most 60k lines per request spread over the sources (≥ 2k each), scaling up and marking `~` when a source has more. Stats are cached for a minute and dropped on any rule change. Chosen over an ingest-time counter so counts survive restarts and match previews.
- **Roles.** quiet has owner and member only: owners do everything (including global rules), members are read-only. The designed "admin can mute this source only" state is built into the menu (All sources locked with "Only owners can add global rules") but no role reaches it until an admin role exists.
- **Source edit.** Edit opens a 520px sheet (General · Flow id order · Muted lines); the Settings tab keeps every other per-source setting and links to the Muted lines tab. Settings-tab saves keep the newest muted rules so the two never clobber each other.
