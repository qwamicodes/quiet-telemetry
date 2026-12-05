# quiet · Hono · Verification

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13 with Bun 1.4,
Node 22 and Cloudflare Workers (wrangler 4), and Python 3.13.

## Goal
One command proves the setup works, without reading the code: it starts the app, sends
real requests, reads the lines the app prints, and checks them. It also sends fake
secrets (in the `authorization` and `cookie` headers, the query and the body) and fails
if any of them reaches the output.

The scripts are in this skill's `scripts/` folder, the same for every framework:
`verify_logging.py` (Python, standard library only) and `verify-logging.ts` (Bun, no
dependencies). They check, for every request:
- exactly one line, with the `request_id` the response's `x-request-id` header gives;
- `timestamp`, `level`, `service`, `method`, `path` without the query string,
  `status_code` matching what the client got, `duration_ms`, a `request` object;
- `level` is `error` for any 4xx or 5xx, and a 5xx has an `error`;
- no old `wideEvents` or `status` fields;
- every job line has `queue`, `flow`, `attempt` and `duration_ms`;
- a line kept by the sample draw (`sample_reason` `sampled`) has its `sample_rate`.

## Step 1 — Choose
Ask the user to select one:
1. **Bun**: `verify-logging.ts`.
2. **Python**: `verify_logging.py`, for a machine or CI step with Python but no Bun.
3. **Both**.

Stop.

## Step 2 — Probes
Write `logging-probes.json` (propose where; the project root or its scripts folder):

```json
{
  "command": ["bun", "src/index.ts"],
  "url": "http://localhost:3000",
  "probes": [
    { "name": "list orders", "method": "GET", "path": "/orders?page=2", "status": 200 },
    { "name": "create order", "method": "POST", "path": "/orders", "body": { "items": ["a"] }, "status": 200 },
    { "name": "create order, invalid", "method": "POST", "path": "/orders", "body": { "items": "nope" }, "status": 400 },
    { "name": "unknown route", "method": "GET", "path": "/nope", "status": 404 }
  ]
}
```

- `command` starts the app the way the project does; `url` is where it listens. For
  example `["bun", "src/index.ts"]` (Bun), `["node", "dist/index.js"]` or
  `["npx", "tsx", "src/index.ts"]` (Node), `["deno", "run", "-A", "src/index.ts"]` (Deno),
  or `["npx", "wrangler", "dev", "--port", "8787"]` (Workers).
- From the Flows section of `docs/logging.md`: for each flow, one request that succeeds
  and, where the route can fail, one that fails. Add one unknown route.
- Routes that need sign-in: add the headers they need to the probe (`"headers": {…}`),
  using a test account, never a real one.
- Each probe is sent twice: as written, then with the fake secrets added.

Stop. The user reviews the probes.

## Step 3 — Run it
Copy the selected script from this skill's `scripts/` folder next to the probes file.
Don't change it. Stop the app if it is running: the script starts it.

Set `SAMPLE_RATE` and `UNMATCHED_SAMPLE_RATE` to `1` in the constants file for this
run, so every line is written and checked, then put them back:

```sh
bun verify-logging.ts logging-probes.json
python3 verify_logging.py logging-probes.json
```

Each problem prints as `FAIL` with the probe's name. Fix it in the phase it belongs to:

| `FAIL` says | Phase |
|---|---|
| no x-request-id header | Request id |
| more than one line, `status_code` differs, `path` has the query | Request event |
| no `error` on a 5xx | Error shape |
| `level` is wrong | Levels |
| a `sampled` line has no `sample_rate` | Tail sampling |
| a fake secret reached the output | Redaction (add the key to `REDACT_KEYS`), or a server's own access log printing the URL: turn it off |
| a job line is missing a field | Job event |
| old `wideEvents` or `status` field | Layout, logger and constants |

`NOTE` lines are not failures: a line dropped by sampling, or output that isn't JSON (a
startup banner, or wrangler's own `[wrangler:info]` lines).

Add a **Verification** section to `docs/logging.md`: the command, and to run it after
changing anything in the logging.

## Done when
- The script prints `0 problem(s)` and exits 0, with both rates at 1.
- The sample rates are back to the values chosen in the sampling phase.
- Every phase in `SKILL.md` is in the Progress section: the setup is complete.
Stop. Show the script's output.
