import type { LogLine } from '@/gen'

/**
 * Stand-in data for skeletons (P4.3). skullet renders the real component from
 * these, hides the text and draws a bar over each line, so the loading state
 * has the shape the content will. Never shown as text: keep the lengths
 * realistic and the words generic, and the levels calm (a skeleton
 * shouldn't flash error tints before anything has failed). Ids are negative so a sample row never
 * answers a query for a real one (`[data-line-id="2"]`).
 */

const T0 = Date.UTC(2026, 0, 1, 12)

function line(
  id: number,
  level: LogLine['level'],
  msg: string,
  fields: Record<string, unknown> | undefined,
  display = `req_${String(id).padStart(8, '0')}`,
): LogLine {
  const ids = [{ key: 'request_id', value: display }]
  return {
    id: -id,
    ts: T0 + id * 1_500,
    received: T0 + id * 1_500,
    source: 'sample-api',
    level,
    display_id: ids[0],
    ids,
    msg,
    fields,
    raw: JSON.stringify(fields ?? { msg }),
  }
}

const http = (method: string, path: string, status: number, duration_ms: number, event: string) => ({
  event,
  method,
  path,
  status,
  duration_ms,
})

/** A few stream rows of every common shape: requests, a slow one, a 5xx, a job, plain text. */
export const SAMPLE_LINES: LogLine[] = [
  line(1, 'info', 'list_items', http('GET', '/api/v1/items?page=2', 200, 42, 'list_items')),
  line(2, 'info', 'create_item', http('POST', '/api/v1/items', 201, 118, 'create_item')),
  line(3, 'info', 'sync_account', http('GET', '/api/v1/accounts/sync', 200, 1_840, 'sync_account')),
  line(4, 'info', 'send_digest', { event: 'send_digest', queue: 'mailers', job: 'send_digest', duration_ms: 310 }),
  line(5, 'info', 'charge_card', http('POST', '/api/v1/payments/charge', 502, 2_410, 'charge_card')),
  line(6, 'info', 'get_profile', http('GET', '/api/v1/profile', 200, 18, 'get_profile')),
  line(7, 'info', 'update_settings', http('PATCH', '/api/v1/settings/notifications', 200, 64, 'update_settings')),
  line(8, 'debug', 'cache warmed for 128 keys', undefined),
]

/** `n` rows cycling through the samples, each with its own id. */
export function sampleLines(n: number): LogLine[] {
  return Array.from({ length: n }, (_, i) => ({ ...SAMPLE_LINES[i % SAMPLE_LINES.length], id: -(i + 1) }))
}

/** A short request flow: the request and the two steps it ran. */
export const SAMPLE_FLOW_LINES: LogLine[] = [
  line(11, 'info', 'create_item', http('POST', '/api/v1/items', 201, 240, 'create_item'), 'req_00000011'),
  line(12, 'info', 'validate_item', { event: 'validate_item', duration_ms: 12 }, 'req_00000011'),
  line(13, 'info', 'store_item', { event: 'store_item', table: 'items', duration_ms: 96 }, 'req_00000011'),
  line(14, 'info', 'index_item', { event: 'index_item', job: 'index_item', duration_ms: 130 }, 'req_00000011'),
]

/** The sanitized sample a redaction policy preview prints. */
export const SAMPLE_EVENT = {
  event: 'create_item',
  method: 'POST',
  path: '/api/v1/items',
  status: 201,
  duration_ms: 118,
  request: {
    headers: { authorization: '[redacted]', 'content-type': 'application/json', 'user-agent': 'sample/1.0' },
    body: { name: 'Sample item', email: '[redacted]', quantity: 2 },
  },
  response: { status: 201, body: { id: 'item_000000000000', created: true } },
  user: { id: 'usr_000000000000', email: '[redacted]', ip: '[redacted]' },
}
