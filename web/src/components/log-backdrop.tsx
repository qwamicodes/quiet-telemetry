import { cn } from '@/lib/utils'

/**
 * The cover's log stream, faded behind the whitespace of signed-out and
 * connect screens (portal · soft 01 and 02). Older lines fade towards the top;
 * the newest one ends in the cursor. Decorative only.
 */
const LINES: { time: string; level: 'info' | 'warn' | 'error' | 'debug'; text: string }[] = [
  {
    time: '14:01:52.118',
    level: 'info',
    text: 'api · GET /api/v1/orders 200 · list_orders · 41ms · req_8f2a17 · usr_2041 · dealer · 3 items · sampled',
  },
  {
    time: '14:01:53.402',
    level: 'info',
    text: 'worker · payouts · settle_dealer_payout · attempt 1 · job_id payout-88-1290 · queue_wait 380ms · done',
  },
  {
    time: '14:01:55.027',
    level: 'warn',
    text: 'api · GET /api/v1/dealers/88/payouts 200 · list_payouts · 1.9s · slow against its 500ms goal · req_8f2a1c',
  },
  {
    time: '14:01:56.640',
    level: 'info',
    text: 'api · POST /api/v1/uploads 201 · presign_upload · 33ms · req_8f2a21 · usr_1182 · image/png · 2.4 MB',
  },
  {
    time: '14:01:58.213',
    level: 'info',
    text: 'sample-api · GET /api/v1/me 200 · get_session · 12ms · req_8f2a2b · usr_2041 · session ok',
  },
  {
    time: '14:01:59.871',
    level: 'error',
    text: 'api · POST /api/v1/webhooks/paystack 401 · verify_signature · invalid_signature · 9ms · req_8f2a30',
  },
  {
    time: '14:02:01.044',
    level: 'info',
    text: 'sample-worker · emails · send_receipt · attempt 1 · job_id mail-4471 · request_id req_8f2a2b · done',
  },
  {
    time: '14:02:02.590',
    level: 'info',
    text: 'api · PATCH /api/v1/dealers/88 200 · update_dealer · 64ms · req_8f2a36 · usr_2041 · dealer 88',
  },
  {
    time: '14:02:04.117',
    level: 'debug',
    text: 'api · GET /api/v1/health 200 · health · 2ms · bot 404s kept at 1% · sampled',
  },
  {
    time: '14:02:05.733',
    level: 'error',
    text: 'api · GET /api/v1/reports/1182 500 · build_report · renderer_timeout · 3.4s · req_8f2a3d · always kept',
  },
  {
    time: '14:02:07.302',
    level: 'info',
    text: 'api · POST /api/v1/orders 201 · create_order · 142ms · req_8f2a42 · usr_2041 · order ord_1182 · GHS 450.00',
  },
  {
    time: '14:02:08.956',
    level: 'info',
    text: 'sample-worker · payouts · settle_dealer_payout · attempt 2 · retry · retries_left 1 · queue_wait 2.0s',
  },
  {
    time: '14:02:10.481',
    level: 'info',
    text: 'quiet · ingest · 1,284 lines in the last 24h · 3 sources · sample-api, sample-worker, quiet',
  },
  { time: '14:02:11.204', level: 'info', text: 'api · GET /flows 200 · list_flows · 12ms · req_8f2a48' },
  {
    time: '14:02:12.019',
    level: 'warn',
    text: 'db · slow query · 840ms · select orders where dealer_id = $1 · req_8f2a4b',
  },
  { time: '14:02:13.102', level: 'error', text: 'auth · token expired · refresh_token · 401 · req_8f2a4f · usr_1182' },
]

const LEVEL = { info: '', debug: '', warn: 'text-status-warn', error: 'text-status-err' } as const

/** `fade` keeps text readable: `left` clears the left half, `top` the upper part. */
export function LogBackdrop({ fade, className }: { fade?: 'left' | 'top'; className?: string }) {
  const mask =
    fade === 'left'
      ? 'linear-gradient(to right, transparent 0%, transparent 52%, black 80%)'
      : fade === 'top'
        ? 'linear-gradient(to bottom, transparent 0%, transparent 60%, black 80%)'
        : undefined
  return (
    <div
      aria-hidden
      data-testid="log-backdrop"
      className={cn(
        'pointer-events-none absolute inset-0 flex select-none flex-col justify-center gap-6 overflow-hidden px-14 font-mono text-[14px] text-muted-foreground leading-5',
        className,
      )}
      style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
    >
      {LINES.map((l, i) => (
        <div key={l.time} className="flex gap-4 whitespace-pre" style={{ opacity: 0.1 + i * 0.02 }}>
          <span>{l.time}</span>
          <span className={cn('w-11 shrink-0', LEVEL[l.level])}>{l.level}</span>
          <span>{l.text}</span>
        </div>
      ))}
      <div className="flex items-center gap-4 whitespace-pre text-ink-2" style={{ opacity: 0.55 }}>
        <span>14:02:13.517</span>
        <span className="w-11 shrink-0 text-brand">info</span>
        <span>web · stream resumed</span>
        <span className="block h-[18px] w-2 bg-brand" />
      </div>
    </div>
  )
}
