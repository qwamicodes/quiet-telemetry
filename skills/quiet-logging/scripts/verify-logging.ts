/**
 * Check an app's quiet logging: start it, send the probes, read its JSON lines.
 *
 * Usage: bun verify-logging.ts logging-probes.json
 * No dependencies. Exits 1 if any check fails.
 */

type Probe = { name: string; method?: string; path: string; headers?: Record<string, string>; body?: unknown; status?: number | null }
type Config = { command: string[]; url: string; probes: Probe[] }
type LogLine = Record<string, unknown>
type Sent = { name: string; status: number; requestId: string | null }

const CANARY = 'quietcanary7c1e'
const LEVELS = new Set(['info', 'warn', 'error'])
const LEGACY_KEYS = ['wideEvents', 'status']
const START_TIMEOUT_MS = 30_000
const SETTLE_MS = 1000

/** Collect every line a stream prints into `lines`. */
async function collect(stream: ReadableStream<Uint8Array>, lines: string[]) {
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true })
    const parts = rest.split('\n')
    rest = parts.pop() ?? ''
    lines.push(...parts)
  }
  if (rest) lines.push(rest)
}

/** Start the app and collect every line it prints, on stdout and stderr: a secret must reach neither. */
function startApp(command: string[]) {
  const app = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' })
  const lines: string[] = []
  const done = Promise.all([collect(app.stdout, lines), collect(app.stderr, lines)])
  return { app, lines, done }
}

async function waitUntilUp(url: string): Promise<boolean> {
  const deadline = Date.now() + START_TIMEOUT_MS
  while (Date.now() < deadline) {
    try {
      await fetch(url, { redirect: 'manual' })
      return true // any HTTP answer means the server is up
    } catch {
      await Bun.sleep(300)
    }
  }
  return false
}

/** The same probe carrying fake secrets in its headers, query and body. */
function withCanaries(probe: Probe): Probe {
  const separator = probe.path.includes('?') ? '&' : '?'
  const headers = { ...probe.headers, authorization: `Bearer ${CANARY}`, cookie: `session=${CANARY}` }
  let body = probe.body
  if (body && typeof body === 'object' && !Array.isArray(body)) body = { ...body, password: CANARY, api_key: CANARY }
  return { ...probe, name: `${probe.name} (with fake secrets)`, path: `${probe.path}${separator}token=${CANARY}`, headers, body, status: null }
}

async function send(url: string, probe: Probe): Promise<{ status: number; requestId: string | null }> {
  const headers: Record<string, string> = { ...probe.headers }
  let body: string | undefined
  if (probe.body !== undefined && probe.body !== null) {
    body = JSON.stringify(probe.body)
    headers['content-type'] ??= 'application/json'
  }
  const response = await fetch(url + probe.path, { method: probe.method ?? 'GET', headers, body, redirect: 'manual' })
  await response.arrayBuffer()
  return { status: response.status, requestId: response.headers.get('x-request-id') }
}

function parseLines(rawLines: string[]) {
  const events: LogLine[] = []
  const other: string[] = []
  for (const raw of rawLines) {
    try {
      const value = JSON.parse(raw)
      if (value && typeof value === 'object' && !Array.isArray(value)) events.push(value)
      else other.push(raw)
    } catch {
      other.push(raw)
    }
  }
  return { events, other }
}

const isObject = (value: unknown) => typeof value === 'object' && value !== null && !Array.isArray(value)

function checkCommon(event: LogLine, problems: string[]) {
  if (typeof event.timestamp !== 'string') problems.push('no `timestamp` string')
  if (!LEVELS.has(String(event.level))) problems.push(`\`level\` is ${JSON.stringify(event.level)}, not info, warn or error`)
  if (typeof event.service !== 'string') problems.push('no `service`')
  for (const key of LEGACY_KEYS) if (key in event) problems.push(`has the old \`${key}\` field`)
  if (typeof event.duration_ms !== 'number') problems.push('no numeric `duration_ms`')
  const rate = event.sample_rate
  if (event.sample_reason === 'sampled' && !(typeof rate === 'number' && rate > 0 && rate <= 1))
    problems.push(`a \`sampled\` line needs a \`sample_rate\` from 0 to 1, has ${JSON.stringify(rate)}`)
}

function checkRequestLine(event: LogLine, status: number): string[] {
  const problems: string[] = []
  checkCommon(event, problems)
  if (typeof event.method !== 'string') problems.push('no `method`')
  if (typeof event.path !== 'string') problems.push('no `path`')
  else if (event.path.includes('?')) problems.push('`path` includes the query string')
  if (event.status_code !== status) problems.push(`\`status_code\` is ${JSON.stringify(event.status_code)}, the client got ${status}`)
  if (!isObject(event.request)) problems.push('no `request` object')
  if (status >= 400 && event.level !== 'error') problems.push(`status ${status} but \`level\` is ${JSON.stringify(event.level)}`)
  if (status >= 500 && !isObject(event.error)) problems.push(`status ${status} but no \`error\``)
  return problems
}

function checkJobLine(event: LogLine): string[] {
  const problems: string[] = []
  checkCommon(event, problems)
  for (const key of ['queue', 'flow']) if (typeof event[key] !== 'string') problems.push(`no \`${key}\``)
  if (!Number.isInteger(event.attempt) || (event.attempt as number) < 1) problems.push('`attempt` is not a number from 1')
  return problems
}

async function main() {
  const config: Config = await Bun.file(Bun.argv[2]).json()
  const url = config.url.replace(/\/$/, '')
  const { app, lines: rawLines, done } = startApp(config.command)
  const failures: string[] = []
  const notes: string[] = []
  const sent: Sent[] = []
  let startupLines = 0

  try {
    if (!(await waitUntilUp(url))) {
      console.log(`FAIL  the app did not answer at ${url} within ${START_TIMEOUT_MS / 1000}s`)
      process.exit(1)
    }
    startupLines = rawLines.length
    for (const probe of config.probes) {
      for (const variant of [probe, withCanaries(probe)]) {
        const { status, requestId } = await send(url, variant)
        if (variant.status != null && status !== variant.status) failures.push(`${variant.name}: expected status ${variant.status}, got ${status}`)
        sent.push({ name: variant.name, status, requestId })
      }
    }
    await Bun.sleep(SETTLE_MS)
  } finally {
    app.kill()
    await done
  }

  const { events, other } = parseLines(rawLines.slice(startupLines))
  const byId = new Map<unknown, LogLine[]>()
  for (const event of events) byId.set(event.request_id, [...(byId.get(event.request_id) ?? []), event])

  for (const { name, status, requestId } of sent) {
    if (!requestId) {
      failures.push(`${name}: the response has no x-request-id header`)
      continue
    }
    const lines = (byId.get(requestId) ?? []).filter((event) => !('job_id' in event))
    if (lines.length > 1) {
      failures.push(`${name}: ${lines.length} lines for one request (expected one)`)
      continue
    }
    if (lines.length === 0) {
      if (status >= 400 && status !== 404) failures.push(`${name}: no line for a ${status} (failures are always kept)`)
      else notes.push(`${name}: no line (${status}); fine if sampling dropped it`)
      continue
    }
    for (const problem of checkRequestLine(lines[0], status)) failures.push(`${name}: ${problem}`)
  }

  for (const event of events) {
    if (!('job_id' in event)) continue
    for (const problem of checkJobLine(event)) failures.push(`job ${event.job_id}: ${problem}`)
  }

  const leaked = rawLines.filter((raw) => raw.includes(CANARY))
  if (leaked.length) failures.push(`a fake secret reached the output in ${leaked.length} line(s): ${leaked[0].slice(0, 160)}`)
  if (other.length) notes.push(`${other.length} output line(s) after startup are not JSON objects, e.g. ${JSON.stringify(other[0].slice(0, 120))}`)

  for (const note of notes) console.log(`NOTE  ${note}`)
  for (const failure of failures) console.log(`FAIL  ${failure}`)
  console.log(`\n${sent.length} requests sent, ${events.length} lines read, ${failures.length} problem(s)`)
  process.exit(failures.length ? 1 : 0)
}

export {}

await main()
