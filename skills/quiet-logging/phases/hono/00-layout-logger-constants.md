# quiet · Hono · Layout, logger and constants

Follow the style rules and run order in `SKILL.md`. Tested on Hono 4.13 with Bun 1.4,
Node 22 (`@hono/node-server`) and Cloudflare Workers (wrangler 4), with pino 10.

## Step 1 — Map the codebase
Report each row with one real file path as evidence:

| | Finding | Evidence |
|---|---|---|
| Runtime: Bun, Node (`@hono/node-server`), Deno, Cloudflare Workers, or other | | |
| Single app or monorepo (which apps are Hono backends) | | |
| Where shared middleware and utils live (`src/middleware`, `src/lib`, `packages/*`…) | | |
| Where env/config is read (`process.env`, `Bun.env`, `c.env`, `cloudflare:workers`) | | |
| File naming and import aliases | | |
| Entry file where middleware is `app.use()`d and sub-apps are `app.route()`d | | |
| Existing logger or logging middleware (`hono/logger`, `@logtape/hono`, pino…) | | |
| Background jobs: queue, scheduler or cron (package, where workers run) | | |

Then propose a path for: logger, constants, request id middleware, request context
middleware, request event middleware, and the logging helpers (fields, status, and
later errors, level and redact).
If the codebase has no structure yet, start from Hono's own layout: sub-apps per
feature (`src/routes/<feature>.ts`, mounted with `app.route()`), and offer places for
shared middleware as options.
Where more than one path fits, give a numbered list and ask the user to select.

If the map found no background jobs, ask the user:
"Does this project run background jobs or scheduled tasks?"
- **No**: jobs are skipped in every later phase.
- **Not yet, but planned**: record it; the job event phase will offer options then.
- **Yes**: ask where they live, since the map missed them, and add them to the map.
Do not install anything for jobs in this phase.
Stop.

## Step 2 — Choose a logger
Ask the user to select one. The runtime decides which ones work:

1. **pino** (Bun, Node, Deno): already writes quiet's line shape and has built-in
   redaction; one dependency. Not on Cloudflare Workers: there pino uses its browser
   build, and in testing it wrote `{ flow: 'boot' }` with no `level`, `timestamp` or
   `service`.
2. **LogTape** (any runtime, Workers included): zero dependencies; needs a custom
   formatter (its JSON output nests fields under `properties`).
3. **No library** (any runtime): `JSON.stringify` to `console.log`; you build levels
   and redaction later. On Workers each line goes to Workers Logs as it is.

If the project already has a logger, list it as option 0 with what it would need to
match quiet's shape. Do not use access-log middleware (`hono/logger`, `@logtape/hono`)
as the request line: each writes its own line per request.
Stop.

## Step 3 — Set up
In the agreed constants file, reading env the way the runtime does.

Bun, Node or Deno:

```ts
export const SERVICE = process.env.SERVICE_NAME ?? '<package.json name>'
export const ENV = process.env.NODE_ENV ?? 'development'
export const VERSION = process.env.SERVICE_VERSION
export const COMMIT_SHA = process.env.COMMIT_SHA
```

Cloudflare Workers (values from `[vars]` in the wrangler config):

```ts
import { env } from 'cloudflare:workers'

export const SERVICE = env.SERVICE_NAME ?? '<worker name>'
export const ENV = env.ENVIRONMENT ?? 'development'
export const VERSION = env.SERVICE_VERSION
export const COMMIT_SHA = env.COMMIT_SHA
```

Then, on every runtime:

```ts
export const REQUEST_ID_HEADER = 'x-request-id'
export const SLOW_MS = 2000
export const SAMPLE_RATE = 1
export const REQUEST_HEADERS = ['content-type', 'user-agent']
export const REDACT_KEYS = ['authorization', 'cookie', 'password', 'token', 'api_key', 'secret']
```

If the codebase already reads env through one module, read these values through it.

In the agreed logger file, with pino:

```ts
import pino from 'pino'
import { COMMIT_SHA, ENV, SERVICE, VERSION } from '<constants path>'

export const logger = pino({
  base: { service: SERVICE, env: ENV, version: VERSION, commit_sha: COMMIT_SHA },
  timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
  formatters: { level: (label) => ({ level: label }) },
})
```

For another choice, match the same output: top-level fields, a `timestamp` key and a
lowercase `level`.

Existing project: move logging magic values into the constants file and change only
the logger's config. Leave existing log calls as they are.

## Step 4 — Record the layout
Create `docs/logging.md` with:
- **Layout**: the runtime, the agreed paths, the chosen logger, the constants file, and
  the jobs answer (the job system in use, "planned" or "none"). Later phases read this
  first.
- **Progress**: an empty list; the skill appends to it.

## Done when
The app starts and prints one boot line like:
`{"level":"info","timestamp":"…","service":"api","env":"development","version":"1.0.0","flow":"boot"}`
On Workers, the line prints on the first request (`wrangler dev`), since a Worker runs
nothing until it is called.
Stop. Show the diff and the boot line.
