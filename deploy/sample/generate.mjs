// Sample events for local testing, shaped like an app set up with every phase
// of the quiet-logging skill (skills/quiet-logging). No dependencies.
//   bun deploy/sample/generate.mjs [api|worker|both]
// Env:
//   RATE         requests per second (default 3)
//   SAMPLE_RATE  share of clean successes kept, 0–1 (default 1: keep all)
//   QUIET_URL    POST lines to <url>/ingest/ndjson (X-Quiet-Source: sample-api / sample-worker)
//   QUIET_TOKEN  an ingest token (qi_…); not needed when quiet runs with QUIET_INGEST_AUTH=open
//   STDOUT_SOURCE  lines of this source go to stdout only (read by quiet's Docker
//                  receiver); the rest are POSTed. Without QUIET_URL everything
//                  goes to stdout.
// Both sources come from one process so a payout job carries the request_id of
// the API request that enqueued it, and flows stitch across sources.
//
// What each phase adds to the lines:
//   layout         service · env · version · commit_sha · timestamp · level
//   request event  one line per request: method · path · status_code · duration_ms ·
//                  request { route, params, query }
//   flow           a business name per route (`create_order`)
//   breadcrumbs    entities (`order`, `payment`, `payout`…): ids, counts, statuses,
//                  reasons, money as integer minor units with a currency
//   errors         error { name, message, code, details, cause }; validation lists
//                  issues, never the values sent; a handled error stays on a success
//   levels         error for any 4xx/5xx or failed job, warn for slow or handled, else info
//   headers        every request header and the client ip under `request`
//   redaction      credentials (authorization, cookie, password, token…) are "[REDACTED]"
//   sampling       sample_reason on every line; clean successes kept at SAMPLE_RATE
//   job event      one line per job attempt: queue · job_id · attempt · queue_wait_ms ·
//                  retry { retries_left } or final: true
//   scheduled runs queue "schedule", job_id "<flow>:<started at>", attempt 1
//   bodies         request.body, response.headers and response.body
//   goals          create_order has a 500 ms speed goal: slower is warn + slow_request

const mode = process.argv[2] ?? 'both'
const rate = Number(process.env.RATE ?? 3)
const url = process.env.QUIET_URL
const token = process.env.QUIET_TOKEN
const stdoutSource = process.env.STDOUT_SOURCE

// Constants, as the skill's constants file has them.
const SLOW_MS = 2000
const JOB_SLOW_MS = 30_000
const SAMPLE_RATE = Number(process.env.SAMPLE_RATE ?? 1)
const FLOW_GOAL_MS = { create_order: 500 } // goals phase: speed goal per flow
const SCHEDULE_QUEUE = 'schedule'
const PAYOUT_MAX_ATTEMPTS = 3
const deploy = { env: 'production', version: '1.42.0', commit_sha: 'a1b2c3d' }

const pick = (a) => a[Math.floor(Math.random() * a.length)]
const ms = (lo, hi) => Math.round(lo + Math.random() * (hi - lo))
const chance = (p) => Math.random() < p
const sleep = (t) => new Promise((r) => setTimeout(r, t))
const reqId = (n) => `req_${((n * 2654435761) % 0xfffff).toString(16).padStart(5, '0')}`
const R = '[REDACTED]'

// ---------------------------------------------------------------- levels and sampling

/** Levels phase: a failure is always error, even when slow. */
function levelFor({ failed, slow, handled }) {
  if (failed) return 'error'
  if (slow) return 'warn'
  if (handled) return 'warn'
  return 'info'
}

/** Tail sampling phase: decided once the line is complete. */
function sampleReason({ hasError, slow, forced }) {
  if (hasError) return 'error'
  if (slow) return 'slow_request'
  if (forced) return 'vital_operation_sampled'
  if (Math.random() < SAMPLE_RATE) return 'sampled'
  return 'dropped'
}

/** Goals phase: a flow's speed goal replaces SLOW_MS for that flow only. */
function slowMsFor(flow) {
  if (flow in FLOW_GOAL_MS) return FLOW_GOAL_MS[flow]
  return SLOW_MS
}

// ---------------------------------------------------------------- output

const out = []
process.stdout.on('error', () => process.exit(0)) // e.g. piped into `head`
function emit(source, line) {
  const text = JSON.stringify(line)
  if (!url || source === stdoutSource) console.log(text)
  else out.push([source, text])
}

async function flush() {
  if (!url || out.length === 0) return
  const bySource = new Map()
  for (const [s, t] of out.splice(0)) bySource.set(s, [...(bySource.get(s) ?? []), t])
  for (const [source, lines] of bySource) {
    try {
      await fetch(`${url.replace(/\/$/, '')}/ingest/ndjson`, {
        method: 'POST',
        headers: { 'x-quiet-source': source, ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: lines.join('\n'),
      })
    } catch (e) {
      console.error(`ingest failed: ${e.message}`)
    }
  }
}

// ---------------------------------------------------------------- routes

const clients = [
  { 'user-agent': 'legivent-web/2.3', 'x-app-version': '2.3.0' },
  { 'user-agent': 'okhttp/4.12', 'x-app-version': '5.8.1', 'x-device-id': 'dev_7f3a91' },
  { 'user-agent': 'curl/8.7' },
]

const validationError = (path, summary) => ({
  name: 'ValidationError',
  code: 'VALIDATION',
  message: 'invalid body',
  details: { on: 'body', issues: [{ path, summary }] },
})

// Each route returns what the handler would have added: breadcrumbs, bodies, an error.
// `keep` marks a vital flow (always kept), `json` a JSON request body.
const routes = [
  {
    method: 'GET', route: '/api/v1/orders', flow: 'list_orders', status: 200, weight: 2,
    run: (n) => ({
      query: { page: '1', limit: '50' },
      breadcrumbs: { orders: { count: 50, page: 1 } },
      response: { count: 50, next_page: 2 },
    }),
  },
  {
    method: 'POST', route: '/api/v1/orders', flow: 'create_order', status: 201, json: true,
    run: (n, id) => {
      const items = 1 + (n % 4)
      const total = 2500 * items + (n % 7) * 100
      return {
        body: { customer_id: `cus_${n % 97}`, currency: 'GHS', items: [{ sku: 'SKU-118', qty: items }] },
        breadcrumbs: {
          order: { id: `ord_${id}`, item_count: items, total_minor: total, currency: 'GHS', status: 'created' },
          inventory: { reserved: true, item_count: items }, // our own service: it got our x-request-id
        },
        responseHeaders: { location: `/api/v1/orders/ord_${id}` },
        response: { id: `ord_${id}`, status: 'created', total_minor: total, currency: 'GHS' },
        // Phase 15 goal is 500 ms; one in five is slower, so it shows up as slow_request.
        duration: chance(0.2) ? ms(520, 900) : ms(60, 320),
      }
    },
  },
  {
    method: 'GET', route: '/api/v1/orders/:id', flow: 'get_order', status: 200,
    run: (n, id) => {
      const out = {
        params: { id: `ord_${id}` },
        breadcrumbs: { order: { id: `ord_${id}`, status: pick(['created', 'paid', 'shipped']) } },
        response: { id: `ord_${id}`, status: 'paid' },
      }
      // A handled error: the cache was down, the order came from the database instead.
      if (chance(0.15)) {
        out.breadcrumbs.cache = { hit: false, fallback: 'database' }
        out.handled = {
          name: 'CacheError',
          code: 'CACHE_UNAVAILABLE',
          message: 'order cache read failed',
          cause: { name: 'ConnectionError', message: 'connect ECONNREFUSED 10.0.3.7:6379' },
        }
      }
      return out
    },
  },
  {
    method: 'GET', route: '/api/v1/cases/:id', flow: 'get_case', status: 200,
    run: (n, id) => ({
      params: { id: `case_${id}` },
      breadcrumbs: { case: { id: `case_${id}`, status: 'open', note_count: n % 6 } },
      response: { id: `case_${id}`, status: 'open' },
    }),
  },
  {
    method: 'POST', route: '/api/v1/cases/:id/notes', flow: 'add_note', status: 201, json: true,
    run: (n, id) => ({
      params: { id: `case_${id}` },
      body: { text: 'Customer called back, confirmed the address.' },
      breadcrumbs: { case: { id: `case_${id}` }, note: { id: `note_${n % 10000}` } },
      response: { id: `note_${n % 10000}` },
    }),
  },
  {
    method: 'POST', route: '/api/v1/sessions', flow: 'sign_in', status: 201, json: true,
    run: (n) => ({
      body: { email: `dealer${n % 97}@example.com`, password: R },
      breadcrumbs: { user: { id: `usr_${(n % 97).toString(16)}`, email: `dealer${n % 97}@example.com` }, session: { method: 'password' } },
      responseHeaders: { 'set-cookie': R },
      response: { user_id: `usr_${(n % 97).toString(16)}`, token: R },
    }),
  },
  {
    method: 'GET', route: '/api/v1/me', flow: 'get_session', status: 200,
    run: (n) => ({
      breadcrumbs: { user: { id: `usr_${(n % 97).toString(16)}`, email: `dealer${n % 97}@example.com` } },
      response: { id: `usr_${(n % 97).toString(16)}`, role: 'dealer' },
    }),
  },
  {
    method: 'DELETE', route: '/api/v1/sessions/me', flow: 'end_session', status: 204,
    run: (n) => ({ breadcrumbs: { user: { id: `usr_${(n % 97).toString(16)}` } } }),
  },
  {
    method: 'POST', route: '/api/v1/payouts', flow: 'create_payout', status: 201, json: true, keep: true,
    run: (n) => {
      const dealer = 80 + (n % 9)
      const amount = 50_000 + (n % 40) * 1000
      return {
        body: { dealer_id: dealer, amount_minor: amount, currency: 'GHS' },
        breadcrumbs: {
          dealer: { id: dealer },
          payout: { id: `po_${n % 10000}`, amount_minor: amount, currency: 'GHS', status: 'queued' },
        },
        response: { id: `po_${n % 10000}`, status: 'queued' },
        payout: { dealer, amount, id: `po_${n % 10000}` },
      }
    },
  },
  {
    method: 'GET', route: '/api/v1/dealers/:id/payouts', flow: 'list_payouts', status: 200,
    run: (n) => ({
      params: { id: '88' },
      query: { status: 'sent' },
      breadcrumbs: { dealer: { id: 88 }, payouts: { count: 120 + (n % 30) } },
      response: { count: 120 + (n % 30), next_page: 2 },
      // Slower than SLOW_MS (2000) four times in ten: warn + slow_request.
      duration: chance(0.4) ? ms(2100, 3200) : ms(180, 900),
    }),
  },
  {
    method: 'GET', route: '/api/v1/health', flow: 'health', status: 200,
    run: () => ({ response: { ok: true }, duration: ms(1, 4) }),
  },
  {
    method: 'POST', route: '/api/v1/webhooks/paystack', flow: 'verify_signature', status: 401, json: true,
    run: (n) => ({
      body: { event: 'transfer.success', data: { reference: `trf_${n % 10000}` } },
      breadcrumbs: { webhook: { provider: 'paystack', event: 'transfer.success', valid: false, reason: 'invalid_signature' } },
      response: { error: { code: 'INVALID_SIGNATURE', message: 'signature does not match' } },
      error: { name: 'WebhookError', code: 'INVALID_SIGNATURE', message: 'signature does not match', details: { provider: 'paystack' } },
    }),
  },
  {
    method: 'POST', route: '/api/v1/payments/charge', flow: 'charge_card', status: 402, json: true, keep: true,
    run: (n) => ({
      body: { order_id: `ord_${n % 300}`, amount_minor: 12_500, currency: 'GHS', card_token: R },
      breadcrumbs: {
        order: { id: `ord_${n % 300}` },
        payment: { provider: 'paystack', amount_minor: 12_500, currency: 'GHS', status: 'declined', reason: 'insufficient_funds' },
      },
      response: { error: { code: 'CARD_DECLINED', message: 'card declined' } },
      error: { name: 'PaymentError', code: 'CARD_DECLINED', message: 'card declined', details: { provider: 'paystack' } },
    }),
  },
  {
    method: 'GET', route: '/api/v1/reports/:id', flow: 'build_report', status: 500,
    run: (n, id) => ({
      params: { id: `rep_${id}` },
      breadcrumbs: { report: { id: `rep_${id}`, format: 'pdf', page_count: 14, step: 'render' } },
      error: {
        name: 'ReportError',
        code: 'REPORT_BUILD_FAILED',
        message: 'renderer timed out',
        details: { renderer: 'pdf' },
        cause: { name: 'TimeoutError', message: 'render exceeded 3000ms' },
      },
      duration: ms(3000, 3600),
    }),
  },
]
const weighted = routes.flatMap((r) => Array(r.weight ?? 1).fill(r))

// ---------------------------------------------------------------- request event

/** Every request header, read when it arrives; credentials already redacted. */
function requestHeaders(json) {
  const headers = { accept: 'application/json', authorization: R, cookie: R, ...pick(clients) }
  if (json) headers['content-type'] = 'application/json'
  return headers
}

/** A route's line when the body failed validation instead (4% of requests with a body). */
function asValidationFailure(result) {
  return {
    ...result,
    status: 422,
    breadcrumbs: {},
    response: { error: { code: 'VALIDATION', message: 'invalid body' } },
    responseHeaders: {},
    error: validationError('/amount_minor', 'Expected integer'),
    payout: undefined,
  }
}

/** A bot probing for a page no route matches: no flow, no route. */
function unmatchedEvent(n) {
  const path = pick(['/wp-admin/setup-config.php', '/.env', '/phpmyadmin/index.php'])
  const request_id = reqId(n)
  emit('sample-api', {
    timestamp: new Date().toISOString(),
    level: 'error',
    service: 'sample-api',
    ...deploy,
    request_id,
    method: 'GET',
    path,
    status_code: 404,
    duration_ms: ms(1, 3),
    request: { headers: { accept: '*/*', 'user-agent': 'Mozilla/5.0 (compatible; scanner/1.0)' }, ip: '185.220.101.4' },
    response: { headers: { 'content-type': 'application/json', 'x-request-id': request_id }, body: { error: { code: 'NOT_FOUND' } } },
    error: { name: 'NotFoundError', code: 'NOT_FOUND', message: 'no route matches' },
    sample_reason: 'error',
  })
}

// One HTTP request = one line, written when the response has gone.
function apiEvent(n) {
  if (chance(0.03)) {
    unmatchedEvent(n)
    return {}
  }
  const def = pick(weighted)
  const id = 1000 + (n % 300)
  let result = { status: def.status, ...def.run(n, id) }
  if (def.json && result.status < 400 && chance(0.04)) result = asValidationFailure(result)

  const status = result.status
  const duration = result.duration ?? ms(9, 160)
  const failed = status >= 400
  const slow = !failed && duration >= slowMsFor(def.flow)
  const error = result.error ?? result.handled
  const sample_reason = sampleReason({ hasError: Boolean(error) || failed, slow, forced: def.keep === true })
  const request_id = reqId(n)
  const returned = { flow: def.flow, status, request_id, payout: result.payout }
  if (sample_reason === 'dropped') return returned

  let path = def.route
  for (const [key, value] of Object.entries(result.params ?? {})) path = path.replace(`:${key}`, value)

  emit('sample-api', {
    timestamp: new Date().toISOString(),
    level: levelFor({ failed, slow, handled: Boolean(result.handled) }),
    service: 'sample-api',
    ...deploy,
    flow: def.flow,
    request_id,
    method: def.method,
    path,
    status_code: status,
    duration_ms: duration,
    ...result.breadcrumbs,
    request: {
      route: def.route,
      ...(result.params ? { params: result.params } : {}),
      ...(result.query ? { query: result.query } : {}),
      headers: requestHeaders(def.json),
      ip: `102.176.${n % 250}.${(n * 7) % 250}`,
      ...(result.body ? { body: result.body } : {}),
    },
    response: {
      headers: { 'content-type': 'application/json', 'x-request-id': request_id, ...result.responseHeaders },
      ...(result.response ? { body: result.response } : {}),
    },
    ...(error ? { error } : {}),
    sample_reason,
  })
  return returned
}

// ---------------------------------------------------------------- job event

/** One job attempt's line (job event and queue workers phases). */
function jobLine({ flow, queue, job_id, attempt, request_id, queue_wait_ms, duration, breadcrumbs, error, final, retriesLeft, forced }) {
  const failed = Boolean(error)
  const slow = !failed && duration >= JOB_SLOW_MS
  const sample_reason = sampleReason({ hasError: failed, slow, forced })
  if (sample_reason === 'dropped') return null
  return {
    timestamp: new Date().toISOString(),
    level: levelFor({ failed, slow, handled: false }),
    service: 'sample-worker',
    ...deploy,
    ...breadcrumbs,
    ...(request_id ? { request_id } : {}),
    flow,
    queue,
    job_id,
    attempt,
    ...(queue_wait_ms !== undefined ? { queue_wait_ms } : {}),
    duration_ms: duration,
    ...(error ? { error } : {}),
    ...(final ? { final: true } : {}),
    ...(retriesLeft !== undefined ? { retry: { retries_left: retriesLeft } } : {}),
    sample_reason,
  }
}

// A payout job: one line per attempt, numbered from 1 as the queue counts it.
// A failed attempt says whether the queue will retry it; the last one is final.
// A success after a retry is always kept. A job enqueued by a request carries
// its request_id; a standalone job (worker mode) has none.
async function payoutJob(n, request_id, payout) {
  const dealer = payout?.dealer ?? 80 + (n % 9)
  const amount = payout?.amount ?? 50_000 + (n % 40) * 1000
  const id = payout?.id ?? `po_${n % 10000}`
  const job_id = `payout-${dealer}-${n % 10000}`
  const fails = pick([0, 0, 0, 1, 2, 3])
  for (let attempt = 1; attempt <= PAYOUT_MAX_ATTEMPTS; attempt++) {
    await sleep(ms(50, 200))
    const queue_wait_ms = attempt === 1 ? ms(5, 120) : 2000 * 2 ** (attempt - 2)
    const base = { flow: 'settle_dealer_payout', queue: 'payouts', job_id, attempt, request_id, queue_wait_ms }
    const payoutCrumb = { id, amount_minor: amount, currency: 'GHS' }

    if (attempt <= fails) {
      const timeout = chance(0.5)
      const final = attempt === PAYOUT_MAX_ATTEMPTS
      const line = jobLine({
        ...base,
        duration: timeout ? ms(10_000, 10_400) : ms(300, 900),
        breadcrumbs: {
          dealer: { id: dealer },
          payout: { ...payoutCrumb, status: 'failed', reason: timeout ? 'upstream_timeout' : 'insufficient_float' },
          transfer: { provider: 'paystack' },
        },
        error: timeout
          ? {
              name: 'TransferError',
              code: 'TRANSFER_TIMEOUT',
              message: 'paystack transfer failed',
              details: { provider: 'paystack' },
              cause: { name: 'TimeoutError', message: 'request timed out after 10000ms' },
            }
          : { name: 'TransferError', code: 'INSUFFICIENT_FLOAT', message: 'paystack transfer failed', details: { provider: 'paystack' } },
        final,
        retriesLeft: final ? undefined : PAYOUT_MAX_ATTEMPTS - attempt,
      })
      if (line) emit('sample-worker', line)
      if (final) return
      continue
    }

    const line = jobLine({
      ...base,
      duration: ms(80, 600),
      breadcrumbs: {
        dealer: { id: dealer },
        payout: { ...payoutCrumb, status: 'sent' },
        transfer: { provider: 'paystack', reference: `trf_${n % 100000}` },
      },
      forced: attempt > 1, // a success after a retry is always kept
    })
    if (line) emit('sample-worker', line)
    return
  }
}

// ---------------------------------------------------------------- scheduled runs

// One line per run: queue "schedule", attempt 1, nothing retries it, so a failed
// run is final. Every run is kept ("keep every run").
const schedules = [
  {
    flow: 'reconcile_payouts',
    everyS: 20,
    run: () => {
      const checked = 40 + Math.floor(Math.random() * 60)
      if (chance(0.1)) {
        return {
          breadcrumbs: { reconcile: { checked, step: 'fetch_transfers' } },
          error: {
            name: 'ProviderError',
            code: 'PROVIDER_UNAVAILABLE',
            message: 'paystack transfers list failed',
            details: { provider: 'paystack', status: 503 },
          },
        }
      }
      return { breadcrumbs: { reconcile: { checked, mismatched: chance(0.2) ? 1 : 0 } } }
    },
  },
  {
    flow: 'clean_temp_files',
    everyS: 45,
    run: () => ({ breadcrumbs: { cleanup: { removed: Math.floor(Math.random() * 12), freed_bytes: ms(0, 40_000_000) } } }),
  },
]

function scheduledRun(schedule) {
  const startedAt = new Date().toISOString()
  const result = schedule.run()
  const line = jobLine({
    flow: schedule.flow,
    queue: SCHEDULE_QUEUE,
    job_id: `${schedule.flow}:${startedAt}`,
    attempt: 1,
    duration: result.error ? ms(200, 1500) : ms(40, 900),
    breadcrumbs: result.breadcrumbs,
    error: result.error,
    final: Boolean(result.error),
    forced: true,
  })
  if (line) emit('sample-worker', line)
}

// ---------------------------------------------------------------- main

let n = Math.floor(Date.now() / 1000)
console.log(`sample generator: mode=${mode} rate=${rate}/s sample_rate=${SAMPLE_RATE}${url ? ` ingest=${url}` : ''}`)
setInterval(flush, 500)
setInterval(() => {
  n++
  if (mode === 'api' || mode === 'both') {
    const r = apiEvent(n)
    // A created payout enqueues its settlement job with the same request_id.
    if (mode === 'both' && r.flow === 'create_payout' && r.status < 400) payoutJob(n, r.request_id, r.payout)
  }
  // Worker-only mode: standalone jobs with no parent request.
  if (mode === 'worker' && n % 3 === 0) payoutJob(n)
}, 1000 / rate)

if (mode === 'worker' || mode === 'both') {
  for (const schedule of schedules) setInterval(() => scheduledRun(schedule), schedule.everyS * 1000)
}
