// Sample events for local testing, shaped like an app set up with every phase
// of the quiet-logging skill (skills/quiet-logging), plus the process noise a
// real service has around it. Everything is random: users, ids, routes,
// outcomes, latencies, traffic, deploys and incidents. No dependencies.
//   bun deploy/sample/generate.mjs [api|worker|both]
// Env:
//   RATE         average requests per second (default 3; traffic drifts around it)
//   SAMPLE_RATE  share of clean successes kept, 0–1, for both sources (overrides the two below)
//   API_SAMPLE_RATE     sample-api's share (default 0.1: sampled, so quiet weights it)
//   WORKER_SAMPLE_RATE  sample-worker's share (default 1: every line kept)
//   QUIET_URL    POST lines to <url>/ingest/ndjson (X-Quiet-Source: sample-api / sample-worker)
//   QUIET_TOKEN  an ingest token (qi_…); not needed when quiet runs with QUIET_INGEST_AUTH=open
//   STDOUT_SOURCE  lines of this source go to stdout only (read by quiet's Docker
//                  receiver); the rest are POSTed. Without QUIET_URL everything
//                  goes to stdout.
// Both sources come from one process so a job carries the request_id and
// trace_id of the request that enqueued it, and flows stitch across sources.
//
// What the lines carry:
//   layout         service · env · version · commit_sha · host · region · timestamp · level
//   request event  one line per request: method · path · status_code · duration_ms ·
//                  request { route, params, query, headers, ip, body } · response { headers, body }
//   flow           a business name per route (`create_order`), ~45 of them
//   breadcrumbs    user, org and per-flow entities; money as integer minor units
//   errors         error { name, message, code, details, cause }; validation lists
//                  issues, never the values sent; a handled error stays on a success
//   levels         error for any 4xx/5xx or failed job attempt, warn for slow or handled, else info
//   redaction      credentials (authorization, cookie, password, token…) are "[REDACTED]"
//   sampling       sample_reason on every line; clean successes kept at the source's rate,
//                  written as sample_rate on every `sampled` line (1 at 100%)
//   job event      one line per attempt over 9 queues: retry { retries_left, backoff_ms }
//                  or final: true; jobs enqueued by a request keep its ids
//   scheduled runs queue "schedule", job_id "<flow>:<started at>", attempt 1
//   goals          create_order 500 ms, checkout 800 ms, search_products 300 ms
//   process lines  startup, shutdown, deploys, pool and cache stats, slow queries,
//                  circuit breakers, trace-level SQL, the odd crash; some as logfmt
//                  or plain text instead of JSON
//   incidents      every few minutes something goes wrong for a while: a slow
//                  database, a payment provider outage, a bot scan, a traffic spike

const mode = process.argv[2] ?? 'both'
const rate = Number(process.env.RATE ?? 3)
const url = process.env.QUIET_URL
const token = process.env.QUIET_TOKEN
const stdoutSource = process.env.STDOUT_SOURCE

// Constants, as the skill's constants file has them.
const SLOW_MS = 2000
const JOB_SLOW_MS = 30_000
const SAMPLE_RATE = process.env.SAMPLE_RATE === undefined ? undefined : Number(process.env.SAMPLE_RATE)
/** Each source's share of clean successes kept (tail sampling phase, `SAMPLE_RATE`). */
const RATES = {
  'sample-api': SAMPLE_RATE ?? Number(process.env.API_SAMPLE_RATE ?? 0.1),
  'sample-worker': SAMPLE_RATE ?? Number(process.env.WORKER_SAMPLE_RATE ?? 1),
}
const FLOW_GOAL_MS = { create_order: 500, checkout: 800, search_products: 300 }
const SCHEDULE_QUEUE = 'schedule'
const R = '[REDACTED]'
const API = 'sample-api'
const WORKER = 'sample-worker'

// ---------------------------------------------------------------- randomness

const rand = Math.random
const int = (lo, hi) => Math.floor(lo + rand() * (hi - lo + 1))
const pick = (a) => a[Math.floor(rand() * a.length)]
const chance = (p) => rand() < p
const sleep = (t) => new Promise((r) => setTimeout(r, t))
const hex = (len) => Array.from({ length: len }, () => '0123456789abcdef'[int(0, 15)]).join('')
const b36 = (len) => Array.from({ length: len }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[int(0, 35)]).join('')
const some = (a, lo, hi) => [...a].sort(() => rand() - 0.5).slice(0, int(lo, hi))

/** Weighted pick from [[weight, value], …]. */
function pickW(pairs) {
  let total = 0
  for (const [w] of pairs) total += w
  let r = rand() * total
  for (const [w, v] of pairs) if ((r -= w) < 0) return v
  return pairs[pairs.length - 1][1]
}

/** Log-normal latency around a median, so most are close and a few are far. */
function latency(median, spread = 0.6) {
  const z = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand())
  return Math.max(1, Math.round(median * Math.exp(z * spread) * incidentSlowdown()))
}

// ---------------------------------------------------------------- the world

const FIRST = ['ama', 'kofi', 'yaw', 'efua', 'kwame', 'abena', 'chidi', 'ngozi', 'tunde', 'amara', 'wanjiru', 'otieno', 'thabo', 'lerato', 'fatima', 'omar', 'lena', 'jonas', 'maria', 'diego', 'sofia', 'liam', 'priya', 'arjun', 'mei', 'hiro', 'sara', 'noah', 'zara', 'elif']
const LAST = ['mensah', 'owusu', 'boateng', 'asante', 'okafor', 'adeyemi', 'kamau', 'odhiambo', 'nkosi', 'dlamini', 'haddad', 'schmidt', 'garcia', 'rossi', 'patel', 'chen', 'tanaka', 'kowalski', 'silva', 'yilmaz']
const DOMAINS = ['gmail.com', 'yahoo.com', 'outlook.com', 'proton.me', 'icloud.com', 'example.com', 'acme.co', 'hey.com']
const CURRENCIES = [[5, ['GHS', 500, 900_000]], [3, ['NGN', 50_000, 90_000_000]], [2, ['KES', 5_000, 9_000_000]], [2, ['USD', 100, 250_000]], [1, ['EUR', 100, 200_000]], [1, ['GBP', 100, 150_000]], [1, ['ZAR', 1_000, 2_000_000]]]
const PLANS = [[4, 'free'], [3, 'starter'], [2, 'pro'], [1, 'enterprise']]
const ROLES = [[6, 'dealer'], [3, 'agent'], [2, 'admin'], [1, 'owner'], [2, 'viewer']]
const ORG_NAMES = ['kente motors', 'accra fresh', 'lagos logistics', 'savanna solar', 'harbor pharmacy', 'nairobi books', 'cape tiles', 'volta farms', 'kumasi prints', 'rift coffee', 'atlas freight', 'delta clinics']
const PRODUCTS = ['solar lantern', 'rice 25kg', 'phone case', 'paracetamol', 'kente scarf', 'laptop stand', 'cocoa butter', 'water filter', 'school bag', 'led bulb', 'shea soap', 'usb-c cable', 'cooking gas 12kg', 'face mask', 'bicycle tyre']
const SEARCH_TERMS = ['lantern', 'rice', 'case', 'iphone', 'kente', 'stand', 'butter', 'filter', 'bag', 'bulb', 'soap', 'cable', 'gas', 'mask', 'tyre', 'charger', 'shoes', 'xyzzy', 'solar panel 200w', 'red dress']
const IP_PREFIXES = ['102.176', '41.66', '154.160', '197.251', '105.112', '196.216', '41.90', '102.89', '3.250', '34.89', '89.187', '73.162']

const CLIENTS = [
  [5, () => ({ 'user-agent': `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/${int(128, 133)}.0.0.0 Safari/537.36`, 'x-app-version': `web-${int(2, 3)}.${int(0, 9)}.${int(0, 20)}` })],
  [3, () => ({ 'user-agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/${int(128, 133)}.0.0.0` })],
  [2, () => ({ 'user-agent': `Mozilla/5.0 (X11; Linux x86_64; rv:${int(128, 134)}.0) Gecko/20100101 Firefox/${int(128, 134)}.0` })],
  [4, () => ({ 'user-agent': `ShopApp/${int(5, 6)}.${int(0, 9)}.${int(0, 9)} (iPhone${int(13, 17)},${int(1, 4)}; iOS ${int(17, 18)}.${int(0, 6)})`, 'x-app-version': `${int(5, 6)}.${int(0, 9)}.${int(0, 9)}`, 'x-device-id': `dev_${hex(6)}` })],
  [4, () => ({ 'user-agent': 'okhttp/4.12.0', 'x-app-version': `${int(5, 6)}.${int(0, 9)}.${int(0, 9)}`, 'x-device-id': `dev_${hex(6)}`, 'x-platform': `android ${int(11, 15)}` })],
  [1, () => ({ 'user-agent': `curl/8.${int(4, 11)}.0` })],
  [1, () => ({ 'user-agent': `python-requests/2.3${int(0, 2)}.${int(0, 3)}` })],
  [1, () => ({ 'user-agent': 'Go-http-client/2.0' })],
  [1, () => ({ 'user-agent': `PostmanRuntime/7.${int(36, 43)}.0` })],
  [1, () => ({ 'user-agent': `axios/1.${int(6, 7)}.${int(0, 9)}` })],
]

function money() {
  const [currency, lo, hi] = pickW(CURRENCIES)
  return { amount_minor: int(lo, hi), currency }
}

const randomIp = () =>
  chance(0.08) ? `2a02:c7c:${hex(4)}:${hex(4)}::${hex(3)}` : `${pick(IP_PREFIXES)}.${int(0, 255)}.${int(1, 254)}`

const orgs = ORG_NAMES.map((name) => ({ id: `org_${hex(6)}`, name, plan: pickW(PLANS), seats: int(2, 80) }))
const users = Array.from({ length: 180 }, () => {
  const first = pick(FIRST)
  const last = pick(LAST)
  return {
    id: `usr_${hex(8)}`,
    email: `${first}.${last}${chance(0.4) ? int(1, 99) : ''}@${pick(DOMAINS)}`,
    role: pickW(ROLES),
    org: pick(orgs),
    client: pickW(CLIENTS)(),
    ip: randomIp(),
  }
})

// ---------------------------------------------------------------- deploys and hosts

const env = { name: 'production', region: pick(['eu-west-1', 'af-south-1', 'us-east-1']) }
const release = { major: 1, minor: int(38, 46), patch: int(0, 9), commit: hex(7) }
const newHosts = (prefix, n) => Array.from({ length: n }, () => `${prefix}-${hex(4)}-${b36(5)}`)
const hosts = { [API]: newHosts('api', int(2, 4)), [WORKER]: newHosts('worker', int(1, 3)) }
const staging = { version: null, commit: hex(7) }
const version = () => `${release.major}.${release.minor}.${release.patch}`

function layout(service, staged = chance(0.06)) {
  return staged
    ? { service, env: 'staging', version: staging.version ?? `${release.major}.${release.minor + 1}.0-rc.${int(1, 4)}`, commit_sha: staging.commit, host: `${service === API ? 'api' : 'worker'}-stg-${hex(4)}`, region: 'eu-west-1' }
    : { service, env: env.name, version: version(), commit_sha: release.commit, host: pick(hosts[service]), region: env.region }
}

// ---------------------------------------------------------------- incidents

// Every few minutes something goes wrong for 30–120 s, so the stream changes shape.
const INCIDENTS = ['db_degraded', 'provider_outage', 'bot_scan', 'traffic_spike', 'cache_down', 'email_throttled']
let incident = null
const incidentIs = (name) => incident?.name === name
const incidentSlowdown = () => (incidentIs('db_degraded') ? 3 + rand() * 4 : 1)

function startIncident() {
  incident = { name: pick(INCIDENTS), provider: pick(['paystack', 'flutterwave', 'stripe']) }
  const lines = {
    db_degraded: () => processLine(API, 'warn', 'db pool saturated', { db: { pool: 'primary', active: 20, idle: 0, waiting: int(15, 80) } }),
    provider_outage: () => processLine(API, 'error', 'circuit breaker opened', { breaker: { name: incident.provider, state: 'open', failures: int(5, 20), window_s: 30 } }),
    bot_scan: () => {},
    traffic_spike: () => processLine(API, 'warn', 'request rate above autoscale target', { autoscale: { rps: Math.round(rate * 4), target: Math.round(rate * 2), replicas: hosts[API].length } }),
    cache_down: () => processLine(API, 'error', 'redis connection lost', { error: { name: 'ConnectionError', code: 'ECONNREFUSED', message: `connect ECONNREFUSED 10.0.${int(0, 9)}.${int(2, 250)}:6379` } }),
    email_throttled: () => processLine(WORKER, 'warn', 'email provider throttling', { provider: 'postmark', limit_per_s: 10 }),
  }
  lines[incident.name]()
  setTimeout(endIncident, int(30, 120) * 1000)
}

function endIncident() {
  if (!incident) return
  if (incident.name === 'provider_outage') processLine(API, 'info', 'circuit breaker closed', { breaker: { name: incident.provider, state: 'closed' } })
  if (incident.name === 'cache_down') processLine(API, 'info', 'redis reconnected', { redis: { attempts: int(3, 40) } })
  if (incident.name === 'db_degraded') processLine(API, 'info', 'db pool recovered', { db: { pool: 'primary', active: int(3, 9), idle: int(8, 15), waiting: 0 } })
  incident = null
  setTimeout(startIncident, int(90, 300) * 1000)
}

// ---------------------------------------------------------------- levels and sampling

/** Levels phase: a failure (any 4xx or 5xx, or a failed job attempt) is always
 *  error, even when slow; a handled error or a slow success is warn. Expected
 *  4xx noise is for sampling to deal with, not the level. */
function levelFor({ failed, slow, handled }) {
  if (failed) return 'error'
  if (slow || handled) return 'warn'
  return 'info'
}

/** Tail sampling phase: decided once the line is complete. */
function sampleReason({ hasError, slow, forced, service }) {
  if (hasError) return 'error'
  if (slow) return 'slow_request'
  if (forced) return 'vital_operation_sampled'
  if (rand() < RATES[service]) return 'sampled'
  return 'dropped'
}

/** `sampleRateFor`: a `sampled` line says the share it was kept at; other lines were never drawn. */
const sampleFields = (reason, service) => (reason === 'sampled' ? { sample_reason: reason, sample_rate: RATES[service] } : { sample_reason: reason })

const slowMsFor = (flow) => FLOW_GOAL_MS[flow] ?? SLOW_MS

// ---------------------------------------------------------------- output

const out = []
process.stdout.on('error', () => process.exit(0)) // e.g. piped into `head`
function emit(source, line) {
  if ((source === API && mode === 'worker') || (source === WORKER && mode === 'api')) return
  const text = typeof line === 'string' ? line : JSON.stringify(line)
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

// ---------------------------------------------------------------- failures

const VALIDATION_SUMMARIES = ['Required', 'Expected integer', 'Expected string', 'Too long (max 255)', 'Invalid email', 'Must be positive', 'Invalid enum value', 'Invalid date', 'Too short (min 8)', 'Unknown field']

function fail(status, name, code, message, { details, cause, headers, publicMessage, breadcrumbs } = {}) {
  return {
    status,
    error: { name, code, message, ...(details ? { details } : {}), ...(cause ? { cause } : {}) },
    response: { error: { code, message: publicMessage ?? message } },
    responseHeaders: headers ?? {},
    breadcrumbs,
  }
}

const validation = (fields) =>
  fail(422, 'ValidationError', 'VALIDATION', 'invalid body', {
    details: { on: 'body', issues: some(fields, 1, Math.min(3, fields.length)).map((f) => ({ path: `/${f}`, summary: pick(VALIDATION_SUMMARIES) })) },
  })

const notFound = (entity, id) => fail(404, 'NotFoundError', 'NOT_FOUND', `${entity} not found`, { details: { entity, id } })

function internal() {
  const cause = pick([
    { name: 'TypeError', message: `Cannot read properties of undefined (reading '${pick(['id', 'items', 'currency', 'email', 'length'])}')` },
    { name: 'DatabaseError', code: '40P01', message: 'deadlock detected' },
    { name: 'PoolTimeoutError', message: `timed out acquiring a connection after ${pick([3000, 5000, 10000])}ms` },
    { name: 'RangeError', message: 'Invalid time value' },
    { name: 'SyntaxError', message: 'Unexpected token < in JSON at position 0' },
    { name: 'DatabaseError', code: '23505', message: `duplicate key value violates unique constraint "${pick(['orders_ref_key', 'users_email_key', 'payouts_idem_key'])}"` },
    { name: 'DatabaseError', code: '57014', message: 'canceling statement due to statement timeout' },
  ])
  return fail(500, 'InternalError', 'INTERNAL', 'unexpected error', { cause, publicMessage: 'something went wrong' })
}

/** Failures any authenticated route can hit, weighted. */
function genericFailure(def, ctx) {
  const pairs = [
    [def.public ? 0 : 5, () => fail(401, 'AuthError', 'TOKEN_EXPIRED', 'access token expired', { details: { expired_s_ago: int(1, 90_000) } })],
    [def.public ? 0 : 1, () => fail(401, 'AuthError', 'UNAUTHENTICATED', 'missing bearer token')],
    [def.public ? 0 : 2, () => fail(403, 'ForbiddenError', 'FORBIDDEN', 'role not allowed', { details: { role: ctx.user.role, required: pick(['admin', 'owner']) } })],
    [3, () => fail(429, 'RateLimitError', 'RATE_LIMITED', 'too many requests', { details: { limit: pick([60, 120, 600]), window_s: 60 }, headers: { 'retry-after': String(int(1, 60)) } })],
    [incidentIs('db_degraded') ? 20 : 2, internal],
    [1, () => fail(502, 'UpstreamError', 'BAD_GATEWAY', 'upstream returned an invalid response', { cause: { name: 'FetchError', message: 'socket hang up' } })],
    [1, () => fail(503, 'UnavailableError', 'UNAVAILABLE', pick(['service draining', 'maintenance window']), { headers: { 'retry-after': '30' } })],
    [incidentIs('db_degraded') ? 8 : 1, () => fail(504, 'TimeoutError', 'GATEWAY_TIMEOUT', 'handler exceeded 30000ms')],
    [1, () => fail(499, 'ClientClosedError', 'CLIENT_CLOSED', 'client closed the connection')],
  ]
  if (def.json && def.fields) pairs.push([4, () => validation(def.fields)])
  return pickW(pairs)()
}

// ---------------------------------------------------------------- routes

// run(ctx) returns the request and the happy path: breadcrumbs, bodies, jobs to
// enqueue. `failures` are this route's own ways to fail; `failRate` how often a
// request fails at all. `keep` marks a vital flow, `json` a JSON body, `public`
// a route that needs no session.
const routes = [
  // ---- orders
  {
    method: 'GET', route: '/api/v1/orders', flow: 'list_orders', weight: 8, latency: [70, 0.5],
    run: () => {
      const count = int(0, 50)
      const page = int(1, 12)
      return { query: { page: String(page), limit: '50', status: pick(['any', 'paid', 'shipped', 'created']) }, breadcrumbs: { orders: { count, page } }, response: { count, next_page: count === 50 ? page + 1 : null } }
    },
  },
  {
    method: 'POST', route: '/api/v1/orders', flow: 'create_order', status: 201, json: true, weight: 4, latency: [220, 0.55],
    fields: ['customer_id', 'items', 'items/0/sku', 'items/0/qty', 'currency'],
    run: () => {
      const id = `ord_${b36(10)}`
      const item_count = int(1, 9)
      const m = money()
      return {
        body: { customer_id: `cus_${b36(8)}`, currency: m.currency, items: Array.from({ length: Math.min(item_count, 3) }, () => ({ sku: `SKU-${int(100, 999)}`, qty: int(1, 4) })) },
        breadcrumbs: { order: { id, item_count, total_minor: m.amount_minor, currency: m.currency, status: 'created' }, inventory: { reserved: true, item_count } },
        responseHeaders: { location: `/api/v1/orders/${id}` },
        response: { id, status: 'created', ...m },
        enqueue: [['send_email', { template: 'order_confirmation' }]],
      }
    },
    failures: [[3, () => fail(409, 'ConflictError', 'OUT_OF_STOCK', 'item out of stock', { details: { sku: `SKU-${int(100, 999)}`, requested: int(2, 9), available: int(0, 1) } })]],
  },
  {
    method: 'GET', route: '/api/v1/orders/:id', flow: 'get_order', weight: 7, latency: [35, 0.5],
    run: () => {
      const id = `ord_${b36(10)}`
      const out = { params: { id }, breadcrumbs: { order: { id, status: pick(['created', 'paid', 'shipped', 'delivered', 'cancelled']) } }, response: { id, status: 'paid' } }
      if (incidentIs('cache_down') || chance(0.05)) {
        out.breadcrumbs.cache = { hit: false, fallback: 'database' }
        out.handled = { name: 'CacheError', code: 'CACHE_UNAVAILABLE', message: 'order cache read failed', cause: { name: 'ConnectionError', message: 'connect ECONNREFUSED 10.0.3.7:6379' } }
        out.duration = latency(140)
      } else out.breadcrumbs.cache = { hit: chance(0.8) }
      return out
    },
    failures: [[6, () => notFound('order', `ord_${b36(10)}`)]],
  },
  {
    method: 'POST', route: '/api/v1/orders/:id/cancel', flow: 'cancel_order', json: true, weight: 1, latency: [90, 0.5],
    fields: ['reason'],
    run: () => {
      const id = `ord_${b36(10)}`
      const reason = pick(['customer_request', 'duplicate', 'fraud_suspected', 'payment_failed'])
      return { params: { id }, body: { reason }, breadcrumbs: { order: { id, status: 'cancelled', reason } }, response: { id, status: 'cancelled' }, enqueue: [['send_email', { template: 'order_cancelled' }]] }
    },
    failures: [[5, () => fail(409, 'ConflictError', 'ALREADY_SHIPPED', 'order already shipped', { breadcrumbs: { order: { status: 'shipped' } } })], [2, () => notFound('order', `ord_${b36(10)}`)]],
    failRate: 0.25,
  },
  {
    method: 'POST', route: '/api/v1/orders/:id/refunds', flow: 'refund_order', status: 201, json: true, keep: true, weight: 1, latency: [480, 0.5],
    fields: ['amount_minor', 'reason'],
    run: () => {
      const id = `ord_${b36(10)}`
      const m = money()
      const provider = pick(['paystack', 'flutterwave', 'stripe'])
      return { params: { id }, body: { ...m, reason: pick(['damaged', 'not_received', 'wrong_item']) }, breadcrumbs: { order: { id }, refund: { id: `rf_${b36(10)}`, ...m, provider, status: 'pending' } }, response: { status: 'pending' } }
    },
    failures: [
      [3, () => fail(409, 'ConflictError', 'ALREADY_REFUNDED', 'order already refunded')],
      [2, () => fail(422, 'RefundError', 'AMOUNT_EXCEEDS_CHARGE', 'refund exceeds captured amount')],
      [incidentIs('provider_outage') ? 30 : 1, () => fail(502, 'ProviderError', 'PROVIDER_UNAVAILABLE', `${incident?.provider ?? 'paystack'} refund failed`, { cause: { name: 'TimeoutError', message: 'request timed out after 10000ms' } })],
    ],
    failRate: 0.2,
  },
  // ---- cart and checkout
  {
    method: 'POST', route: '/api/v1/cart/items', flow: 'add_to_cart', status: 201, json: true, weight: 6, latency: [45, 0.5],
    fields: ['sku', 'qty'],
    run: () => {
      const qty = int(1, 5)
      return { body: { sku: `SKU-${int(100, 999)}`, qty }, breadcrumbs: { cart: { id: `cart_${b36(8)}`, item_count: int(1, 12), added: qty, product: pick(PRODUCTS) } }, response: { ok: true } }
    },
    failures: [[3, () => fail(409, 'ConflictError', 'OUT_OF_STOCK', 'item out of stock')]],
  },
  {
    method: 'PATCH', route: '/api/v1/cart/items/:sku', flow: 'update_cart_item', json: true, weight: 2, latency: [40, 0.5],
    fields: ['qty'],
    run: () => {
      const sku = `SKU-${int(100, 999)}`
      const qty = int(0, 6)
      return { params: { sku }, body: { qty }, breadcrumbs: { cart: { id: `cart_${b36(8)}`, sku, qty, removed: qty === 0 } }, response: { ok: true } }
    },
  },
  {
    method: 'POST', route: '/api/v1/checkout', flow: 'checkout', status: 201, json: true, keep: true, weight: 3, latency: [420, 0.5],
    fields: ['cart_id', 'payment_method', 'shipping_address/line1', 'shipping_address/city'],
    run: () => {
      const order = `ord_${b36(10)}`
      const m = money()
      const provider = pick(['paystack', 'flutterwave', 'stripe'])
      return {
        body: { cart_id: `cart_${b36(8)}`, payment_method: pick(['card', 'mobile_money', 'bank_transfer']), card_token: R, shipping_address: { city: pick(['accra', 'lagos', 'nairobi', 'kumasi', 'cape town']) } },
        breadcrumbs: { order: { id: order, status: 'paid', ...m }, payment: { provider, ...m, status: 'captured', three_ds: chance(0.3) } },
        response: { order_id: order, status: 'paid' },
        enqueue: [['send_email', { template: 'receipt' }], ['send_sms', { kind: 'order_paid' }], ['generate_invoice', { order }]],
      }
    },
    failures: [
      [5, () => fail(402, 'PaymentError', 'CARD_DECLINED', 'card declined', { details: { provider: pick(['paystack', 'stripe']), decline: pick(['insufficient_funds', 'do_not_honor', 'expired_card', 'stolen_card', 'incorrect_cvc']) } })],
      [2, () => fail(409, 'ConflictError', 'PRICE_CHANGED', 'cart prices changed', { details: { items_changed: int(1, 3) } })],
      [1, () => fail(403, 'FraudError', 'FRAUD_BLOCKED', 'payment blocked by risk rules', { details: { score: int(80, 99), rule: pick(['velocity', 'geo_mismatch', 'card_testing']) } })],
      [2, () => fail(402, 'PaymentError', 'THREE_DS_FAILED', '3-D Secure authentication failed')],
      [incidentIs('provider_outage') ? 40 : 1, () => fail(502, 'ProviderError', 'PROVIDER_UNAVAILABLE', `${incident?.provider ?? 'stripe'} charge failed`, { cause: { name: 'FetchError', message: 'connect ETIMEDOUT' } })],
    ],
    failRate: 0.22,
  },
  {
    method: 'POST', route: '/api/v1/payments/charge', flow: 'charge_card', status: 201, json: true, keep: true, weight: 2, latency: [600, 0.45],
    fields: ['order_id', 'amount_minor', 'currency'],
    run: () => {
      const m = money()
      const order = `ord_${b36(10)}`
      return { body: { order_id: order, ...m, card_token: R }, breadcrumbs: { order: { id: order }, payment: { provider: pick(['paystack', 'stripe']), ...m, status: 'captured', card: { brand: pick(['visa', 'mastercard', 'verve']), last4: String(int(1000, 9999)) } } }, response: { status: 'captured' } }
    },
    failures: [
      [8, () => fail(402, 'PaymentError', 'CARD_DECLINED', 'card declined', { details: { decline: pick(['insufficient_funds', 'do_not_honor', 'expired_card', 'lost_card', 'generic_decline']) } })],
      [incidentIs('provider_outage') ? 40 : 1, () => fail(504, 'ProviderError', 'PROVIDER_TIMEOUT', 'payment provider timed out', { cause: { name: 'TimeoutError', message: 'request timed out after 15000ms' } })],
    ],
    failRate: 0.3,
  },
  {
    method: 'POST', route: '/api/v1/webhooks/:provider', flow: 'payment_webhook', json: true, public: true, weight: 3, latency: [30, 0.6],
    run: () => {
      const provider = pick(['paystack', 'stripe', 'flutterwave'])
      const event = pick(['charge.success', 'transfer.success', 'transfer.failed', 'refund.processed', 'charge.dispute.create', 'invoice.paid'])
      const out = { params: { provider }, body: { event, data: { reference: `trf_${b36(10)}` } }, breadcrumbs: { webhook: { provider, event, valid: true } }, response: { received: true }, enqueue: [['deliver_webhook', { event }]] }
      if (chance(0.1)) {
        out.breadcrumbs.webhook.duplicate = true
        out.enqueue = []
        out.handled = { name: 'IdempotencyError', code: 'DUPLICATE_EVENT', message: 'event already processed' }
      }
      return out
    },
    failures: [[6, () => fail(401, 'WebhookError', 'INVALID_SIGNATURE', 'signature does not match', { breadcrumbs: { webhook: { valid: false, reason: 'invalid_signature' } } })], [1, () => fail(400, 'WebhookError', 'UNKNOWN_EVENT', 'unsupported event type')]],
    failRate: 0.12,
  },
  // ---- catalog
  {
    method: 'GET', route: '/api/v1/products', flow: 'search_products', public: true, weight: 9, latency: [120, 0.7],
    run: () => {
      const q = pick(SEARCH_TERMS)
      const results = q === 'xyzzy' || chance(0.1) ? 0 : int(1, 240)
      return { query: { q, sort: pick(['relevance', 'price_asc', 'price_desc', 'newest']), page: String(int(1, 5)) }, breadcrumbs: { search: { term_length: q.length, results, engine: 'meilisearch', zero_results: results === 0 } }, response: { count: results } }
    },
  },
  {
    method: 'GET', route: '/api/v1/products/:id', flow: 'get_product', public: true, weight: 7, latency: [25, 0.5],
    run: () => {
      const id = `prd_${b36(8)}`
      return { params: { id }, breadcrumbs: { product: { id, name: pick(PRODUCTS), in_stock: chance(0.85), variant_count: int(1, 6) } }, response: { id } }
    },
    failures: [[1, () => notFound('product', `prd_${b36(8)}`)]],
  },
  {
    method: 'PUT', route: '/api/v1/products/:id', flow: 'update_product', json: true, weight: 1, latency: [110, 0.5],
    fields: ['name', 'price_minor', 'stock', 'category'],
    run: () => {
      const id = `prd_${b36(8)}`
      const changed = some(['name', 'price_minor', 'stock', 'category', 'images'], 1, 3)
      return { params: { id }, body: { name: pick(PRODUCTS) }, breadcrumbs: { product: { id, changed } }, response: { id }, enqueue: [['index_product', { id }]] }
    },
  },
  {
    method: 'POST', route: '/api/v1/products/:id/images', flow: 'upload_product_image', status: 201, weight: 1, latency: [700, 0.6],
    run: () => {
      const id = `prd_${b36(8)}`
      const bytes = int(40_000, 9_000_000)
      return { params: { id }, breadcrumbs: { product: { id }, upload: { bytes, content_type: pick(['image/jpeg', 'image/png', 'image/webp', 'image/heic']) } }, response: { image_id: `img_${b36(8)}` }, enqueue: [['resize_image', { bytes }]] }
    },
    failures: [[3, () => fail(413, 'UploadError', 'TOO_LARGE', 'file exceeds 8 MB', { details: { bytes: int(8_400_000, 30_000_000), limit: 8_388_608 } })], [2, () => fail(415, 'UploadError', 'UNSUPPORTED_TYPE', 'unsupported media type', { details: { content_type: pick(['image/gif', 'application/pdf', 'video/mp4']) } })]],
    failRate: 0.15,
  },
  // ---- identity
  {
    method: 'POST', route: '/api/v1/users', flow: 'sign_up', status: 201, json: true, public: true, weight: 2, latency: [260, 0.4],
    fields: ['email', 'password', 'name'],
    run: (ctx) => ({ body: { email: ctx.user.email, password: R, name: R }, breadcrumbs: { user: { id: `usr_${hex(8)}`, plan: 'free', referred: chance(0.2) } }, response: { id: `usr_${hex(8)}` }, enqueue: [['send_email', { template: 'welcome' }]] }),
    failures: [[4, () => fail(409, 'ConflictError', 'EMAIL_TAKEN', 'email already registered')], [3, () => fail(422, 'ValidationError', 'WEAK_PASSWORD', 'password too weak', { details: { on: 'body', issues: [{ path: '/password', summary: 'Too short (min 8)' }] } })]],
    failRate: 0.15,
  },
  {
    method: 'POST', route: '/api/v1/sessions', flow: 'sign_in', status: 201, json: true, public: true, weight: 5, latency: [180, 0.4],
    fields: ['email', 'password'],
    run: (ctx) => ({ body: { email: ctx.user.email, password: R }, breadcrumbs: { session: { method: pickW([[6, 'password'], [2, 'google'], [1, 'apple'], [1, 'magic_link']]), mfa: chance(0.25), new_device: chance(0.1) } }, responseHeaders: { 'set-cookie': R }, response: { user_id: ctx.user.id, token: R } }),
    failures: [
      [8, () => fail(401, 'AuthError', 'INVALID_CREDENTIALS', 'email or password is wrong', { details: { failed_attempts: int(1, 5) } })],
      [1, () => fail(423, 'AuthError', 'ACCOUNT_LOCKED', 'too many failed attempts', { details: { locked_for_s: 900 } })],
      [2, () => ({ ...fail(401, 'AuthError', 'MFA_REQUIRED', 'second factor required'), breadcrumbs: { session: { mfa: true, step: 'otp' } } })],
    ],
    failRate: 0.18,
  },
  {
    method: 'POST', route: '/api/v1/sessions/otp', flow: 'verify_otp', status: 201, json: true, public: true, weight: 1, latency: [60, 0.4],
    fields: ['code'],
    run: () => ({ body: { code: R }, breadcrumbs: { otp: { channel: pick(['sms', 'totp', 'email']), attempt: int(1, 3) } }, responseHeaders: { 'set-cookie': R }, response: { token: R } }),
    failures: [[4, () => fail(401, 'AuthError', 'OTP_INVALID', 'code is wrong')], [2, () => fail(410, 'AuthError', 'OTP_EXPIRED', 'code expired')]],
    failRate: 0.25,
  },
  {
    method: 'POST', route: '/api/v1/password-resets', flow: 'request_password_reset', status: 202, json: true, public: true, weight: 1, latency: [90, 0.4],
    run: (ctx) => ({ body: { email: ctx.user.email }, breadcrumbs: { reset: { account_found: chance(0.85) } }, response: { ok: true }, enqueue: [['send_email', { template: 'password_reset' }]] }),
  },
  {
    method: 'PUT', route: '/api/v1/password-resets/:token', flow: 'reset_password', json: true, public: true, weight: 1, latency: [210, 0.4],
    run: () => ({ params: { token: R }, body: { password: R }, breadcrumbs: { reset: { sessions_revoked: int(0, 6) } }, response: { ok: true } }),
    failures: [[5, () => fail(410, 'AuthError', 'RESET_TOKEN_EXPIRED', 'reset link expired')]],
    failRate: 0.2,
  },
  {
    method: 'GET', route: '/api/v1/oauth/:provider/callback', flow: 'oauth_callback', status: 302, public: true, weight: 1, latency: [340, 0.5],
    run: () => {
      const provider = pick(['google', 'github', 'apple'])
      return { params: { provider }, query: { code: R, state: R }, breadcrumbs: { oauth: { provider, new_account: chance(0.2) } }, responseHeaders: { location: '/dashboard', 'set-cookie': R } }
    },
    failures: [[3, () => fail(400, 'OAuthError', 'STATE_MISMATCH', 'oauth state mismatch')], [1, () => fail(502, 'OAuthError', 'TOKEN_EXCHANGE_FAILED', 'provider token exchange failed', { cause: { name: 'HTTPError', message: 'Response code 400 (Bad Request)' } })]],
    failRate: 0.1,
  },
  {
    method: 'GET', route: '/api/v1/me', flow: 'get_session', weight: 10, latency: [12, 0.5],
    run: (ctx) => ({ response: { id: ctx.user.id, role: ctx.user.role } }),
  },
  {
    method: 'PATCH', route: '/api/v1/me', flow: 'update_profile', json: true, weight: 1, latency: [80, 0.5],
    fields: ['name', 'phone', 'locale', 'timezone'],
    run: () => {
      const changed = some(['name', 'phone', 'locale', 'timezone', 'avatar'], 1, 3)
      return { body: Object.fromEntries(changed.map((k) => [k, R])), breadcrumbs: { profile: { changed } }, response: { ok: true } }
    },
  },
  {
    method: 'DELETE', route: '/api/v1/sessions/me', flow: 'end_session', status: 204, weight: 2, latency: [15, 0.4],
    run: () => ({ breadcrumbs: { session: { age_s: int(30, 1_200_000) } } }),
  },
  // ---- support
  {
    method: 'GET', route: '/api/v1/cases/:id', flow: 'get_case', weight: 3, latency: [50, 0.5],
    run: () => {
      const id = `case_${int(1000, 99999)}`
      return { params: { id }, breadcrumbs: { case: { id, status: pick(['open', 'pending', 'solved', 'escalated']), note_count: int(0, 30), priority: pick(['low', 'normal', 'high', 'urgent']) } }, response: { id } }
    },
    failures: [[2, () => notFound('case', `case_${int(1000, 99999)}`)]],
  },
  {
    method: 'POST', route: '/api/v1/cases/:id/notes', flow: 'add_note', status: 201, json: true, weight: 2, latency: [70, 0.5],
    fields: ['text', 'visibility'],
    run: () => {
      const id = `case_${int(1000, 99999)}`
      return { params: { id }, body: { text: R, visibility: pick(['internal', 'public']) }, breadcrumbs: { case: { id }, note: { id: `note_${b36(8)}`, length: int(5, 2000) } }, response: { ok: true } }
    },
  },
  {
    method: 'POST', route: '/api/v1/cases/:id/assign', flow: 'assign_case', json: true, weight: 1, latency: [65, 0.5],
    run: () => {
      const id = `case_${int(1000, 99999)}`
      return { params: { id }, body: { assignee_id: `usr_${hex(8)}` }, breadcrumbs: { case: { id, reassigned: chance(0.3) } }, response: { ok: true }, enqueue: [['send_email', { template: 'case_assigned' }]] }
    },
  },
  // ---- payouts and billing
  {
    method: 'POST', route: '/api/v1/payouts', flow: 'create_payout', status: 201, json: true, keep: true, weight: 2, latency: [150, 0.5],
    fields: ['dealer_id', 'amount_minor', 'currency', 'bank_account_id'],
    run: () => {
      const dealer = int(10, 999)
      const m = money()
      const id = `po_${b36(10)}`
      return { body: { dealer_id: dealer, ...m, bank_account_id: `ba_${b36(8)}` }, breadcrumbs: { dealer: { id: dealer }, payout: { id, ...m, status: 'queued' } }, response: { id, status: 'queued' }, enqueue: [['settle_dealer_payout', { dealer, id, ...m }]] }
    },
    failures: [[3, () => fail(422, 'PayoutError', 'BELOW_MINIMUM', 'amount below payout minimum')], [2, () => fail(409, 'PayoutError', 'PAYOUT_IN_PROGRESS', 'a payout is already in progress')]],
  },
  {
    method: 'GET', route: '/api/v1/dealers/:id/payouts', flow: 'list_payouts', weight: 2, latency: [600, 0.9],
    run: () => {
      const id = String(int(10, 999))
      const count = int(0, 400)
      return { params: { id }, query: { status: pick(['sent', 'failed', 'queued', 'any']) }, breadcrumbs: { dealer: { id: Number(id) }, payouts: { count } }, response: { count } }
    },
  },
  {
    method: 'POST', route: '/api/v1/subscriptions', flow: 'change_plan', json: true, keep: true, weight: 1, latency: [380, 0.5],
    fields: ['plan', 'interval'],
    run: (ctx) => {
      const to = pick(['starter', 'pro', 'enterprise'])
      return { body: { plan: to, interval: pick(['month', 'year']) }, breadcrumbs: { subscription: { from: ctx.org.plan, to, prorated: chance(0.7) } }, response: { plan: to }, enqueue: [['generate_invoice', {}]] }
    },
    failures: [[2, () => fail(402, 'PaymentError', 'CARD_DECLINED', 'card declined')]],
  },
  {
    method: 'POST', route: '/api/v1/teams/invites', flow: 'invite_member', status: 201, json: true, weight: 1, latency: [120, 0.5],
    fields: ['email', 'role'],
    run: () => ({ body: { email: R, role: pickW(ROLES) }, breadcrumbs: { invite: { id: `inv_${b36(8)}`, role: pickW(ROLES) } }, response: { ok: true }, enqueue: [['send_email', { template: 'invite' }]] }),
    failures: [[3, () => fail(409, 'ConflictError', 'ALREADY_MEMBER', 'already a member')], [2, (ctx) => fail(402, 'BillingError', 'SEAT_LIMIT', 'no seats left on plan', { details: { seats: ctx.org.seats } })]],
    failRate: 0.15,
  },
  // ---- reports and exports
  {
    method: 'GET', route: '/api/v1/reports/:id', flow: 'build_report', weight: 1, latency: [1400, 0.6],
    run: () => {
      const id = `rep_${b36(8)}`
      return { params: { id }, query: { format: pick(['pdf', 'xlsx', 'html']) }, breadcrumbs: { report: { id, page_count: int(1, 80), rows: int(10, 50_000) } }, response: { url: R } }
    },
    failures: [[4, () => ({ ...fail(500, 'ReportError', 'REPORT_BUILD_FAILED', 'renderer timed out', { cause: { name: 'TimeoutError', message: 'render exceeded 3000ms' } }), duration: int(3000, 3600) })]],
    failRate: 0.2,
  },
  {
    method: 'POST', route: '/api/v1/exports', flow: 'request_export', status: 202, json: true, weight: 1, latency: [60, 0.4],
    fields: ['entity', 'format', 'from', 'to'],
    run: () => {
      const entity = pick(['orders', 'customers', 'payouts', 'products'])
      return { body: { entity, format: pick(['csv', 'xlsx']), from: '2026-11-01', to: '2026-12-01' }, breadcrumbs: { export: { id: `exp_${b36(8)}`, entity } }, response: { status: 'queued' }, enqueue: [['export_csv', { entity }]] }
    },
  },
  // ---- misc
  { method: 'GET', route: '/api/v1/notifications', flow: 'list_notifications', weight: 6, latency: [30, 0.5], run: () => ({ query: { unread: 'true' }, breadcrumbs: { notifications: { count: int(0, 40), unread: int(0, 12) } }, response: { ok: true } }) },
  { method: 'POST', route: '/api/v1/notifications/read', flow: 'mark_read', json: true, weight: 2, latency: [20, 0.4], run: () => ({ body: { ids: R }, breadcrumbs: { notifications: { marked: int(1, 30) } }, response: { ok: true } }) },
  { method: 'GET', route: '/api/v1/flags', flow: 'get_flags', weight: 4, latency: [8, 0.4], run: () => ({ breadcrumbs: { flags: { count: int(12, 40), overrides: int(0, 3) } }, response: { ok: true } }) },
  {
    method: 'POST', route: '/graphql', flow: 'graphql', json: true, weight: 4, latency: [90, 0.8],
    run: () => {
      const op = pick(['DashboardQuery', 'OrderDetails', 'InventoryLevels', 'UpdateAddress', 'CustomerTimeline', 'SalesByDay'])
      const out = { body: { operationName: op, variables: R }, breadcrumbs: { graphql: { operation: op, depth: int(2, 9), fields: int(4, 120) } }, response: { data: R } }
      if (chance(0.06)) out.handled = { name: 'GraphQLError', code: 'PARTIAL_RESULT', message: 'some fields failed to resolve', details: { errors: int(1, 4) } }
      return out
    },
  },
  {
    method: 'GET', route: '/api/v1/files/:id', flow: 'download_file', status: 302, weight: 2, latency: [25, 0.5],
    run: () => {
      const id = `file_${b36(10)}`
      return { params: { id }, breadcrumbs: { file: { id, bytes: int(1_000, 50_000_000), kind: pick(['invoice', 'receipt', 'export', 'image']) } }, responseHeaders: { location: R } }
    },
    failures: [[3, () => notFound('file', `file_${b36(10)}`)], [1, () => fail(410, 'GoneError', 'LINK_EXPIRED', 'download link expired')]],
  },
  { method: 'GET', route: '/api/v1/health', flow: 'health', public: true, weight: 6, latency: [2, 0.5], run: () => ({ response: { ok: true } }) },
  { method: 'GET', route: '/metrics', flow: 'metrics', public: true, weight: 2, latency: [6, 0.5], run: () => ({ breadcrumbs: { metrics: { series: int(300, 900) } } }) },
]
const routeWeights = routes.map((r) => [r.weight ?? 1, r])

// ---------------------------------------------------------------- request event

/** Every request header, read when it arrives; credentials already redacted. */
function requestHeaders(def, ctx) {
  const headers = { accept: 'application/json', ...ctx.user.client }
  if (!def.public || chance(0.3)) headers.authorization = R
  if (chance(0.5)) headers.cookie = R
  if (def.json) headers['content-type'] = 'application/json'
  if (chance(0.2)) headers['accept-language'] = pick(['en-GB', 'en-US', 'fr-FR', 'en-GH', 'sw-KE'])
  if (chance(0.15)) headers['idempotency-key'] = R
  return headers
}

/** A bot probing for a page no route matches: no flow, no route. */
function unmatchedEvent() {
  const path = pick(['/wp-admin/setup-config.php', '/.env', '/phpmyadmin/index.php', '/.git/config', '/xmlrpc.php', '/admin/login.asp', '/actuator/health', '/cgi-bin/luci', '/vendor/phpunit/src/Util/PHP/eval-stdin.php', '/server-status', '/api/v1/../../etc/passwd'])
  const request_id = `req_${b36(12)}`
  emit(API, {
    timestamp: new Date().toISOString(),
    level: 'error',
    ...layout(API, false),
    request_id,
    method: pick(['GET', 'GET', 'POST', 'HEAD']),
    path,
    status_code: 404,
    duration_ms: int(1, 4),
    request: { headers: { accept: '*/*', 'user-agent': pick(['Mozilla/5.0 (compatible; scanner/1.0)', 'zgrab/0.x', 'Mozilla/5.0 (compatible; Nuclei)', 'python-httpx/0.27', 'masscan/1.3']) }, ip: randomIp() },
    response: { headers: { 'content-type': 'application/json', 'x-request-id': request_id }, body: { error: { code: 'NOT_FOUND' } } },
    error: { name: 'NotFoundError', code: 'NOT_FOUND', message: 'no route matches' },
    sample_reason: 'error',
  })
}

function markFailed(crumbs = {}) {
  return Object.fromEntries(Object.entries(crumbs).map(([k, v]) => [k, v && typeof v === 'object' && 'status' in v ? { ...v, status: 'failed' } : v]))
}

// One HTTP request = one line, written when the response has gone.
function apiEvent() {
  if (chance(incidentIs('bot_scan') ? 0.5 : 0.02)) {
    unmatchedEvent()
    return null
  }
  const def = pickW(routeWeights)
  const user = pick(users)
  const ctx = { user, org: user.org }
  const ok = { status: def.status ?? 200, ...def.run(ctx) }
  let result = ok
  if (chance(def.failRate ?? 0.07)) {
    const own = (def.failures ?? []).map(([w, f]) => [w, () => f(ctx)])
    const failure = pickW([...own, [own.length ? 4 : 1, () => genericFailure(def, ctx)]])()
    // A request turned away early has nothing to say; one that got further keeps
    // what it touched, marked failed.
    const early = [401, 403, 422, 429, 499].includes(failure.status)
    result = { ...ok, ...failure, enqueue: undefined, handled: undefined, response: failure.response, breadcrumbs: { ...(early ? {} : markFailed(ok.breadcrumbs)), ...failure.breadcrumbs } }
  }

  const status = result.status
  const duration = result.duration ?? latency(...(def.latency ?? [40, 0.5]))
  const failed = status >= 400
  const slow = !failed && duration >= slowMsFor(def.flow)
  const error = result.error ?? result.handled
  const sample_reason = sampleReason({ hasError: Boolean(error) || failed, slow, forced: def.keep === true, service: API })
  const request_id = `req_${b36(12)}`
  const trace_id = hex(32)
  const returned = { request_id, trace_id, enqueue: result.enqueue ?? [], user }
  if (sample_reason === 'dropped') return returned

  let path = def.route
  for (const [key, value] of Object.entries(result.params ?? {})) path = path.replace(`:${key}`, value)
  const anonymous = def.public || error?.code === 'UNAUTHENTICATED' || error?.code === 'TOKEN_EXPIRED'
  const identity = anonymous ? {} : { user: { id: user.id, role: user.role }, org: { id: user.org.id, plan: user.org.plan } }

  emit(API, {
    timestamp: new Date().toISOString(),
    level: levelFor({ failed, slow, handled: Boolean(result.handled) }),
    ...layout(API),
    flow: def.flow,
    request_id,
    trace_id,
    method: def.method,
    path: result.query && chance(0.5) ? `${path}?${new URLSearchParams(result.query)}` : path,
    status_code: status,
    duration_ms: duration,
    ...identity,
    ...result.breadcrumbs,
    request: {
      route: def.route,
      ...(result.params ? { params: result.params } : {}),
      ...(result.query ? { query: result.query } : {}),
      headers: requestHeaders(def, ctx),
      ip: chance(0.85) ? user.ip : randomIp(),
      ...(result.body ? { body: result.body } : {}),
    },
    response: {
      headers: { 'content-type': 'application/json', 'x-request-id': request_id, ...result.responseHeaders },
      ...(result.response ? { body: result.response } : {}),
    },
    ...(error ? { error } : {}),
    ...sampleFields(sample_reason, API),
  })
  return returned
}

// ---------------------------------------------------------------- job event

/** One job attempt's line (job event and queue workers phases). */
function jobLine({ flow, queue, job_id, attempt, parent, queue_wait_ms, duration, breadcrumbs, error, final, retry, forced }) {
  const failed = Boolean(error)
  const slow = !failed && duration >= JOB_SLOW_MS
  const sample_reason = sampleReason({ hasError: failed, slow, forced, service: WORKER })
  if (sample_reason === 'dropped') return null
  return {
    timestamp: new Date().toISOString(),
    level: levelFor({ failed, slow }),
    ...layout(WORKER),
    ...breadcrumbs,
    ...(parent?.request_id ? { request_id: parent.request_id, trace_id: parent.trace_id } : {}),
    ...(parent?.user ? { user: { id: parent.user.id } } : {}),
    flow,
    queue,
    job_id,
    attempt,
    ...(queue_wait_ms !== undefined ? { queue_wait_ms } : {}),
    duration_ms: duration,
    ...(error ? { error } : {}),
    ...(final ? { final: true } : {}),
    ...(retry ? { retry } : {}),
    ...sampleFields(sample_reason, WORKER),
  }
}

const transient = (name, code, message, extra = {}) => ({ error: { name, code, message, ...extra }, retryable: true })
const permanent = (name, code, message, extra = {}) => ({ error: { name, code, message, ...extra }, retryable: false })

// Each job: queue, attempts, and run(payload, attempt) → { duration, breadcrumbs, error?, retryable? }.
const JOBS = {
  settle_dealer_payout: {
    queue: 'payouts', maxAttempts: 3,
    payload: () => ({ dealer: int(10, 999), id: `po_${b36(10)}`, ...money() }),
    run: (p) => {
      const provider = incident?.provider ?? pick(['paystack', 'flutterwave'])
      const crumbs = (status, extra) => ({ dealer: { id: p.dealer }, payout: { id: p.id, amount_minor: p.amount_minor, currency: p.currency, status, ...extra }, transfer: { provider } })
      const r = pickW([[incidentIs('provider_outage') ? 2 : 14, 'ok'], [incidentIs('provider_outage') ? 10 : 2, 'timeout'], [1, 'float'], [1, 'account']])
      if (r === 'ok') return { duration: latency(300), breadcrumbs: crumbs('sent', {}), extra: { transfer: { provider, reference: `trf_${b36(10)}` } } }
      if (r === 'timeout') return { duration: int(10_000, 10_400), breadcrumbs: crumbs('failed', { reason: 'upstream_timeout' }), ...transient('TransferError', 'TRANSFER_TIMEOUT', `${provider} transfer failed`, { cause: { name: 'TimeoutError', message: 'request timed out after 10000ms' } }) }
      if (r === 'float') return { duration: latency(500), breadcrumbs: crumbs('failed', { reason: 'insufficient_float' }), ...transient('TransferError', 'INSUFFICIENT_FLOAT', `${provider} transfer failed`, { details: { provider } }) }
      return { duration: latency(400), breadcrumbs: crumbs('failed', { reason: 'invalid_account' }), ...permanent('TransferError', 'INVALID_ACCOUNT', 'recipient account is invalid', { details: { bank: pick(['gcb', 'ecobank', 'access', 'stanbic', 'mtn_momo']) } }) }
    },
  },
  send_email: {
    queue: 'emails', maxAttempts: 5,
    payload: () => ({ template: pick(['welcome', 'receipt', 'weekly_digest', 'invoice', 'password_reset']) }),
    run: (p) => {
      const provider = pick(['postmark', 'ses', 'resend'])
      const email = { template: p.template, provider, to_domain: pick(DOMAINS) }
      const r = pickW([[incidentIs('email_throttled') ? 3 : 20, 'ok'], [incidentIs('email_throttled') ? 12 : 1, 'throttled'], [1, 'bounce'], [1, 'smtp']])
      if (r === 'ok') return { duration: latency(220), breadcrumbs: { email: { ...email, message_id: `<${hex(16)}@${provider}>` } } }
      if (r === 'throttled') return { duration: latency(80), breadcrumbs: { email }, ...transient('EmailError', 'PROVIDER_THROTTLED', `${provider} returned 429`) }
      if (r === 'smtp') return { duration: int(5000, 5200), breadcrumbs: { email }, ...transient('EmailError', 'SMTP_TIMEOUT', 'smtp connection timed out', { cause: { name: 'TimeoutError', message: 'ETIMEDOUT' } }) }
      return { duration: latency(200), breadcrumbs: { email: { ...email, bounce: pick(['hard', 'mailbox_full', 'spam_complaint']) } }, ...permanent('EmailError', 'EMAIL_BOUNCED', 'recipient rejected the message') }
    },
  },
  send_sms: {
    queue: 'sms', maxAttempts: 3,
    payload: () => ({ kind: pick(['otp', 'order_paid', 'delivery_update']) }),
    run: (p) => {
      const sms = { kind: p.kind, provider: pick(['twilio', 'hubtel', 'africastalking']), country: pick(['GH', 'NG', 'KE', 'ZA', 'UG']), segments: int(1, 3) }
      const r = pickW([[16, 'ok'], [2, 'undeliverable'], [1, 'gateway']])
      if (r === 'ok') return { duration: latency(350), breadcrumbs: { sms: { ...sms, status: 'delivered' } } }
      if (r === 'gateway') return { duration: latency(1500), breadcrumbs: { sms }, ...transient('SmsError', 'GATEWAY_ERROR', 'gateway returned 503') }
      return { duration: latency(300), breadcrumbs: { sms }, ...permanent('SmsError', 'UNDELIVERABLE', 'number cannot receive sms', { details: { carrier: pick(['mtn', 'airtel', 'vodafone', 'safaricom', 'glo']) } }) }
    },
  },
  deliver_webhook: {
    queue: 'webhooks', maxAttempts: 6,
    payload: () => ({ event: pick(['order.created', 'order.paid', 'payout.sent', 'customer.updated']) }),
    run: (p) => {
      const endpoint = { host: pick(['hooks.acme.co', 'api.kente.dev', 'erp.harbor.io', 'n8n.volta.farm', 'webhook.site']), event: p.event }
      const status = pickW([[14, 200], [2, 500], [1, 502], [2, 0], [1, 410], [1, 404]])
      if (status === 200) return { duration: latency(250, 0.8), breadcrumbs: { endpoint: { ...endpoint, status } } }
      if (status === 0) return { duration: int(15_000, 15_200), breadcrumbs: { endpoint }, ...transient('WebhookError', 'DELIVERY_TIMEOUT', 'endpoint did not answer in 15000ms') }
      if (status === 410) return { duration: latency(120), breadcrumbs: { endpoint: { ...endpoint, status, disabled: true } }, ...permanent('WebhookError', 'ENDPOINT_GONE', 'endpoint returned 410, disabled it') }
      return { duration: latency(300), breadcrumbs: { endpoint: { ...endpoint, status } }, ...transient('WebhookError', 'BAD_STATUS', `endpoint returned ${status}`) }
    },
  },
  resize_image: {
    queue: 'media', maxAttempts: 3,
    payload: () => ({ bytes: int(40_000, 9_000_000) }),
    run: (p) => {
      const image = { bytes: p.bytes, format: pick(['jpeg', 'png', 'webp', 'heic']), variants: int(3, 6) }
      const r = pickW([[18, 'ok'], [1, 'corrupt'], [1, 'oom']])
      if (r === 'ok') return { duration: Math.round(p.bytes / int(2_000, 8_000)) + latency(80), breadcrumbs: { image: { ...image, width: pick([800, 1200, 2400, 4032]) } } }
      if (r === 'oom') return { duration: latency(2000), breadcrumbs: { image }, ...transient('ImageError', 'OUT_OF_MEMORY', 'sharp ran out of memory', { cause: { name: 'Error', message: 'vips: memory area too small' } }) }
      return { duration: latency(60), breadcrumbs: { image }, ...permanent('ImageError', 'CORRUPT_IMAGE', 'input image is corrupt', { cause: { name: 'Error', message: 'Input buffer contains unsupported image format' } }) }
    },
  },
  export_csv: {
    queue: 'exports', maxAttempts: 2,
    payload: () => ({ entity: pick(['orders', 'customers', 'payouts']) }),
    run: (p) => {
      const rows = pickW([[6, int(10, 5_000)], [3, int(5_000, 200_000)], [1, int(200_000, 2_500_000)]])
      const crumbs = { export: { entity: p.entity, rows, bytes: rows * int(80, 300) } }
      if (chance(0.06)) return { duration: int(60_000, 61_000), breadcrumbs: crumbs, ...transient('ExportError', 'QUERY_TIMEOUT', 'export query exceeded 60s', { cause: { name: 'DatabaseError', code: '57014', message: 'canceling statement due to statement timeout' } }) }
      return { duration: Math.round(rows / int(30, 90)) + latency(400), breadcrumbs: crumbs }
    },
  },
  index_product: {
    queue: 'search', maxAttempts: 4,
    payload: () => ({ id: `prd_${b36(8)}` }),
    run: (p) => {
      if (chance(0.05)) return { duration: latency(3000), breadcrumbs: { product: { id: p.id } }, ...transient('SearchError', 'INDEX_UNAVAILABLE', 'meilisearch returned 503') }
      return { duration: latency(40), breadcrumbs: { product: { id: p.id }, index: { name: 'products', documents: 1, task_uid: int(10_000, 99_999) } } }
    },
  },
  generate_invoice: {
    queue: 'billing', maxAttempts: 3,
    payload: () => ({}),
    run: () => {
      const invoice = { id: `inv_${b36(10)}`, ...money(), lines: int(1, 25), pages: int(1, 4) }
      if (chance(0.04)) return { duration: int(3000, 3500), breadcrumbs: { invoice }, ...transient('ReportError', 'RENDER_TIMEOUT', 'pdf render exceeded 3000ms') }
      return { duration: latency(900), breadcrumbs: { invoice } }
    },
  },
  charge_subscription: {
    queue: 'billing', maxAttempts: 4,
    payload: () => ({ org: pick(orgs) }),
    run: (p, attempt) => {
      const sub = { org: p.org.id, plan: p.org.plan === 'free' ? 'starter' : p.org.plan, ...money(), dunning_step: attempt - 1 }
      if (chance(0.15)) return { duration: latency(700), breadcrumbs: { subscription: { ...sub, status: 'past_due' } }, ...transient('PaymentError', 'CARD_DECLINED', 'renewal charge declined', { details: { decline: pick(['insufficient_funds', 'expired_card', 'do_not_honor']) } }) }
      return { duration: latency(650), breadcrumbs: { subscription: { ...sub, status: 'active' } } }
    },
  },
}

// One line per attempt, numbered from 1 as the queue counts it. A failed attempt
// says whether the queue will retry it; the last one, or a permanent error, is final.
// A success after a retry is always kept; payouts are always kept.
async function runJob(type, payload = {}, parent) {
  const def = JOBS[type]
  const p = { ...def.payload(), ...payload }
  const job_id = `${type.replace(/_/g, '-')}-${b36(10)}`
  await sleep(int(30, 1500))
  for (let attempt = 1; attempt <= def.maxAttempts; attempt++) {
    const backoff_ms = 1000 * 2 ** (attempt - 1) + int(0, 500)
    const r = def.run(p, attempt)
    const final = r.error ? !r.retryable || attempt === def.maxAttempts : false
    const line = jobLine({
      flow: type,
      queue: def.queue,
      job_id,
      attempt,
      parent,
      queue_wait_ms: attempt === 1 ? latency(40, 1) : backoff_ms,
      duration: r.duration,
      breadcrumbs: { ...r.breadcrumbs, ...r.extra },
      error: r.error,
      final,
      retry: r.error && !final ? { retries_left: def.maxAttempts - attempt, backoff_ms: 1000 * 2 ** attempt } : undefined,
      forced: attempt > 1 || def.queue === 'payouts',
    })
    if (line) emit(WORKER, line)
    if (!r.error || final) return
    await sleep(Math.min(backoff_ms, 4000) + int(0, 400)) // the real backoff, scaled down
  }
}

// ---------------------------------------------------------------- scheduled runs

// One line per run: queue "schedule", attempt 1, nothing retries it, so a failed
// run is final. Every run is kept ("keep every run").
const schedules = [
  {
    flow: 'reconcile_payouts', everyS: [15, 30],
    run: () => {
      const checked = int(20, 400)
      if (chance(incidentIs('provider_outage') ? 0.7 : 0.08)) return { breadcrumbs: { reconcile: { checked, step: 'fetch_transfers' } }, error: { name: 'ProviderError', code: 'PROVIDER_UNAVAILABLE', message: 'transfers list failed', details: { status: 503 } } }
      return { breadcrumbs: { reconcile: { checked, mismatched: pickW([[8, 0], [2, 1], [1, int(2, 9)]]) } } }
    },
  },
  { flow: 'clean_temp_files', everyS: [30, 60], run: () => ({ breadcrumbs: { cleanup: { removed: int(0, 300), freed_bytes: int(0, 900_000_000) } } }) },
  { flow: 'expire_sessions', everyS: [20, 40], run: () => ({ breadcrumbs: { sessions: { expired: int(0, 120), active: int(200, 4000) } }, duration: latency(120) }) },
  {
    flow: 'refresh_exchange_rates', everyS: [40, 80],
    run: () => chance(0.1)
      ? { breadcrumbs: { rates: { source: 'openexchangerates' } }, error: { name: 'HTTPError', code: 'RATE_LIMITED', message: 'rates api returned 429' } }
      : { breadcrumbs: { rates: { source: 'openexchangerates', pairs: int(20, 40), max_change_bp: int(0, 250) } } },
  },
  { flow: 'sync_inventory', everyS: [25, 50], run: () => ({ breadcrumbs: { inventory: { skus: int(500, 8000), changed: int(0, 140), warehouses: int(1, 4) } }, duration: latency(4000, 0.7) }) },
  {
    flow: 'backup_database', everyS: [90, 150],
    run: () => ({ breadcrumbs: { backup: { bytes: int(2_000_000_000, 9_000_000_000), tables: int(40, 90), destination: 's3' } }, duration: int(20_000, 45_000) }),
  },
  {
    flow: 'renew_subscriptions', everyS: [60, 120],
    run: () => {
      const due = int(0, 6)
      for (let i = 0; i < due; i++) runJob('charge_subscription')
      return { breadcrumbs: { renewals: { due } } }
    },
  },
  {
    flow: 'send_weekly_digest', everyS: [100, 180],
    run: () => {
      const recipients = int(50, 900)
      for (let i = 0; i < int(1, 4); i++) runJob('send_email', { template: 'weekly_digest' })
      return { breadcrumbs: { digest: { recipients, batches: Math.ceil(recipients / 100) } } }
    },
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
    duration: result.duration ?? (result.error ? latency(700) : latency(300)),
    breadcrumbs: result.breadcrumbs,
    error: result.error,
    final: Boolean(result.error),
    forced: true,
  })
  if (line) emit(WORKER, line)
}

// ---------------------------------------------------------------- process lines

// What a service says outside of requests and jobs. Mostly JSON, some logfmt
// and plain text, like the libraries in a real app print.
function processLine(service, level, message, fields = {}) {
  emit(service, { timestamp: new Date().toISOString(), level, ...layout(service, false), message, ...fields })
}

function textLine(service, text) {
  emit(service, `${new Date().toISOString()} ${text}`)
}

const AMBIENT = [
  [6, () => processLine(pick([API, WORKER]), 'debug', 'db pool stats', { db: { pool: pick(['primary', 'replica']), active: int(0, 12), idle: int(2, 15), waiting: incidentIs('db_degraded') ? int(5, 60) : 0 } })],
  [4, () => processLine(API, 'debug', 'cache stats', { cache: { hits: int(1000, 90_000), misses: int(10, 9000), evictions: int(0, 300), keys: int(5000, 80_000) } })],
  [5, () => processLine(pick([API, WORKER]), 'trace', 'sql', { db: { statement: pick(['SELECT * FROM orders WHERE id = $1', 'UPDATE carts SET qty = $1 WHERE id = $2', 'INSERT INTO events (kind, payload) VALUES ($1, $2)', 'SELECT count(*) FROM payouts WHERE dealer_id = $1']), rows: int(0, 50), duration_ms: latency(3, 0.8) } })],
  [3, () => processLine(WORKER, 'debug', 'queue depth', { queues: { emails: int(0, incidentIs('email_throttled') ? 900 : 40), payouts: int(0, 10), webhooks: int(0, 60), media: int(0, 15), exports: int(0, 3) } })],
  [2, () => processLine(pick([API, WORKER]), 'debug', 'gc', { gc: { kind: pick(['minor', 'major']), pause_ms: latency(4, 0.9), heap_mb: int(120, 900) } })],
  [2, () => processLine(API, 'warn', 'slow query', { db: { statement: pick(['SELECT o.* FROM orders o JOIN customers c ON … WHERE c.org_id = $1 ORDER BY created_at DESC', 'SELECT * FROM payouts WHERE status = $1 AND created_at > $2']), duration_ms: int(800, 9000), rows: int(100, 90_000) } })],
  [1, () => processLine(pick([API, WORKER]), 'warn', 'memory high', { memory: { rss_mb: int(700, 1900), limit_mb: 2048 } })],
  [1, () => processLine(API, 'info', 'feature flags refreshed', { flags: { count: int(12, 40), changed: some(['new_checkout', 'momo_payouts', 'dark_mode', 'search_v2', 'bulk_export'], 0, 2) } })],
  [1, () => processLine(API, 'warn', 'deprecated api version used', { client: { app_version: `${int(3, 4)}.${int(0, 9)}.0`, sunset: '2027-03-01' } })],
  [1, () => processLine(API, 'info', 'rate limiter state', { limiter: { buckets: int(200, 4000), throttled_last_min: int(0, 80) } })],
  [2, () => textLine(pick([API, WORKER]), `level=${pick(['info', 'debug'])} msg="${pick(['http keep-alive pool', 'tls session resumed', 'dns cache refresh', 'otel export'])}" count=${int(1, 400)} took=${latency(20, 0.8)}ms`)],
  [1, () => textLine(WORKER, `WARN  [redis] connection reset by peer, reconnecting (attempt ${int(1, 4)})`)],
  [1, () => textLine(API, `INFO  [prisma] query engine started in ${int(30, 300)}ms`)],
  [1, () => processLine(WORKER, 'error', 'unhandled promise rejection', { error: { name: 'Error', message: pick(['aborted', 'write EPIPE', 'Client network socket disconnected before secure TLS connection was established']), stack: R } })],
]

function startupLines(service, reason) {
  const port = service === API ? 8080 : 9090
  textLine(service, `${service} v${version()} (${release.commit}) node ${pick(['22.11.0', '22.12.0', '24.1.0'])} pid ${int(1, 99)}`)
  processLine(service, 'info', 'config loaded', { config: { log_level: 'info', sample_rate: RATES[service], slow_ms: SLOW_MS, reason } })
  processLine(service, 'debug', 'connected to postgres', { db: { host: 'pg-primary.internal', pool_max: 20, took_ms: int(5, 80) } })
  processLine(service, 'debug', 'connected to redis', { redis: { host: 'redis.internal', took_ms: int(1, 20) } })
  if (service === WORKER) processLine(service, 'info', 'workers started', { queues: [...new Set(Object.values(JOBS).map((j) => j.queue))], concurrency: int(4, 16) })
  else processLine(service, 'info', `listening on :${port}`, { routes: routes.length })
}

/** A rollout: the old hosts drain, new ones start on a new version. */
function rollout() {
  const minorBump = chance(0.3)
  for (const service of [API, WORKER]) processLine(service, 'info', 'received SIGTERM, draining', { in_flight: int(0, 20) })
  if (minorBump) {
    release.minor++
    release.patch = 0
  } else release.patch++
  release.commit = hex(7)
  hosts[API] = newHosts('api', int(2, 4))
  hosts[WORKER] = newHosts('worker', int(1, 3))
  for (const service of [API, WORKER]) startupLines(service, 'deploy')
  // A few deploys a day: every one to three hours.
  setTimeout(rollout, int(3600, 10800) * 1000)
}

/** Once in a while a process dies and comes back. */
function crash() {
  const service = pick([API, WORKER])
  const cause = pick([
    ['fatal', 'out of memory', { memory: { rss_mb: int(2040, 2100), limit_mb: 2048 } }],
    ['fatal', 'uncaught exception', { error: { name: 'TypeError', message: "Cannot read properties of null (reading 'close')", stack: R } }],
    ['fatal', 'lost connection to postgres', { error: { name: 'ConnectionError', code: 'ECONNRESET', message: 'Connection terminated unexpectedly' } }],
  ])
  processLine(service, ...cause)
  textLine(service, `FATAL process exited with code ${pick([1, 134, 137])}`)
  const old = hosts[service]
  hosts[service] = [...old.slice(1), `${service === API ? 'api' : 'worker'}-${hex(4)}-${b36(5)}`]
  setTimeout(() => startupLines(service, 'restart'), int(2000, 8000))
  setTimeout(crash, int(300, 900) * 1000)
}

// ---------------------------------------------------------------- main

/** Traffic drifts: a slow wave, a little noise, and spikes during an incident. */
function currentRate() {
  const wave = 0.55 + 0.9 * (0.5 + 0.5 * Math.sin(Date.now() / 1000 / 70))
  const spike = incidentIs('traffic_spike') ? 4 : 1
  return Math.max(0.2, rate * wave * spike * (0.8 + rand() * 0.4))
}

function schedule(fn, everyS) {
  const next = () => setTimeout(() => (fn(), next()), int(everyS[0], everyS[1]) * 1000)
  next()
}

console.log(`sample generator: mode=${mode} rate≈${rate}/s sample_rate api=${RATES[API]} worker=${RATES[WORKER]}${url ? ` ingest=${url}` : ''}`)
setInterval(flush, 500)

const apiOn = mode === 'api' || mode === 'both'
const workerOn = mode === 'worker' || mode === 'both'
if (apiOn) startupLines(API, 'boot')
if (workerOn) startupLines(WORKER, 'boot')

// Poisson arrivals: the gap between requests is random, not a fixed tick.
function nextRequest() {
  const gap = (-Math.log(1 - rand()) * 1000) / currentRate()
  setTimeout(() => {
    if (apiOn) {
      const r = apiEvent()
      // Jobs a request enqueued carry its request_id and trace_id.
      if (r && mode === 'both') for (const [type, payload] of r.enqueue) runJob(type, payload, r)
    }
    // Worker-only mode: standalone jobs with no parent request.
    if (mode === 'worker' && chance(0.4)) runJob(pick(Object.keys(JOBS)))
    nextRequest()
  }, gap)
}
nextRequest()

if (workerOn) {
  for (const s of schedules) schedule(() => scheduledRun(s), s.everyS)
  schedule(() => runJob(pick(['deliver_webhook', 'charge_subscription', 'index_product', 'send_sms'])), [3, 12])
}
schedule(() => {
  const line = pickW(AMBIENT)
  line()
}, [1, 5])
setTimeout(startIncident, int(40, 120) * 1000)
// The first rollout comes within the hour, so a fresh dev run shows a deploy marker.
setTimeout(rollout, int(1200, 2400) * 1000)
setTimeout(crash, int(300, 900) * 1000)
