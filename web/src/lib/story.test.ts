import { describe, expect, it } from 'vitest'
import type { LogLine } from '@/gen'
import { copyable, inline, money, repeatKey, storyOf, valueTone } from '@/lib/story'

const line = (fields: Record<string, unknown> | undefined, level: LogLine['level'] = 'info', raw = ''): LogLine => ({
  id: 1,
  ts: 0,
  received: 0,
  source: 'api',
  level,
  display_id: null,
  ids: [],
  msg: '',
  fields,
  raw: raw || JSON.stringify(fields ?? {}),
})

describe('storyOf (DS expanded row · 5 states)', () => {
  it('A · success: status pill, entities in line order, in and out', () => {
    const s = storyOf(
      line({
        timestamp: 't',
        service: 'legivent-api',
        flow: 'create_order',
        request_id: 'req_1',
        method: 'POST',
        path: '/api/v1/orders',
        request: { route: '/api/v1/orders', headers: { authorization: '[REDACTED]', host: 'x' }, body: { items: [1] } },
        user: { id: 'usr_2041', role: 'dealer' },
        order: { id: 'ord_1182', total_minor: 45000, currency: 'GHS' },
        status_code: 201,
        response: { headers: { 'content-type': 'application/json' }, body: { id: 'ord_1182' } },
        duration_ms: 142,
        sample_reason: 'sampled',
      }),
    )
    expect(s?.pill).toEqual({ label: '201 Created', tone: 'ok' })
    expect(s?.flow).toBe('create_order')
    expect(s?.kept).toBe('sampled')
    expect(s?.recorded.map((e) => e.name)).toEqual(['user', 'order'])
    expect(s?.failedAt).toBeNull()
    expect(s?.http?.reqHeaders).toMatchObject({ authorization: '[REDACTED]' })
    expect(s?.groups.map((g) => g.title)).toEqual(['Line', 'In and out', 'Recorded', 'Other'])
  })

  it('B · failed step: the last entity moves above the error', () => {
    const s = storyOf(
      line(
        {
          flow: 'charge_card',
          method: 'POST',
          path: '/api/v1/payments/charge',
          user: { id: 'usr_1' },
          order: { id: 'ord_1' },
          payment: { provider: 'paystack', status: 'declined' },
          error: { name: 'PaymentDeclined', message: 'card declined', code: 'PAYMENT_DECLINED' },
          status_code: 402,
        },
        'error',
      ),
    )
    expect(s?.pill).toEqual({ label: '402 Payment Required', tone: 'err' })
    expect(s?.recorded.map((e) => e.name)).toEqual(['user', 'order'])
    expect(s?.failedAt?.name).toBe('payment')
    expect(s?.error).toMatchObject({ name: 'PaymentDeclined', code: 'PAYMENT_DECLINED' })
  })

  it('C · slow against its goal: a warn success reads slow', () => {
    const s = storyOf(line({ flow: 'list_payouts', status_code: 200, duration_ms: 1900, goal_ms: 500 }, 'warn'))
    expect(s?.slow).toBe(true)
    expect(s?.goal).toBe(500)
  })

  it('D · job retry: attempt pill, queue fields, attempts in all', () => {
    const s = storyOf(
      line(
        {
          flow: 'settle_dealer_payout',
          queue: 'payouts',
          job_id: '4471',
          attempt: 2,
          queue_wait_ms: 380,
          retry: { retries_left: 1 },
          request_id: 'req_8f2a5b',
          transfer: { provider: 'paystack' },
          error: { name: 'TransferTimeout', cause: { name: 'TimeoutError', message: 'The operation timed out.' } },
        },
        'error',
      ),
    )
    expect(s?.pill).toEqual({ label: 'Attempt 2 failed', tone: 'err' })
    expect(s?.job).toMatchObject({
      queue: 'payouts',
      jobId: '4471',
      attempt: 2,
      retriesLeft: 1,
      total: 3,
      final: false,
    })
    expect(s?.http).toBeNull()
    expect(s?.error?.cause).toEqual({ name: 'TimeoutError', message: 'The operation timed out.' })
    expect(s?.groups.map((g) => g.title)).toEqual(['Line', 'Job', 'Recorded', 'Error'])
  })

  it('E · plain text: no story', () => {
    expect(storyOf(line(undefined, null, 'pg pool: 18 of 20 connections in use'))).toBeNull()
  })
})

describe('story helpers', () => {
  it('spells money out next to its currency', () => {
    expect(
      money([
        ['amount_minor', 380000],
        ['currency', 'GHS'],
      ]),
    ).toBe('GHS 3,800.00')
    expect(money([['id', 'x']])).toBeNull()
  })

  it('underlines ids, codes, paths and names, not words or numbers', () => {
    expect(copyable('id', 'usr_2041')).toBe(true)
    expect(copyable('code', 'PAYMENT_DECLINED')).toBe(true)
    expect(copyable('flow', 'create_order')).toBe(true)
    expect(copyable('role', 'dealer')).toBe(false)
    expect(copyable('count', 3)).toBe(false)
  })

  it('tones values', () => {
    expect(valueTone('status', 'declined')).toBe('err')
    expect(valueTone('status', 'success')).toBe('ok')
    expect(valueTone('total_minor', 45000)).toBe('number')
  })

  it('previews bodies on one line', () => {
    expect(inline({ items: [1, 2, 3], pickup: true })).toBe('{ items: [3], pickup: true }')
    expect(inline({ card: '[REDACTED]' })).toBe('{ card: [REDACTED] }')
  })

  it('folds repeats that differ only in time', () => {
    const a = line({ timestamp: '1', msg: 'health', status_code: 200 })
    const b = line({ timestamp: '2', msg: 'health', status_code: 200 })
    const c = line({ timestamp: '3', msg: 'health', status_code: 500 })
    expect(repeatKey(a)).toBe(repeatKey(b))
    expect(repeatKey(a)).not.toBe(repeatKey(c))
  })
})
