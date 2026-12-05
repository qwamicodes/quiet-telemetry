import type { ReactNode } from 'react'
import { CopyButton } from '@/components/copy-button'
import { Tag } from './kit'

/** The same request line, as the app prints it: one line of JSON (for Copy). */
const ONE_LINE = JSON.stringify({
  timestamp: '2026-12-01T14:07:34.231Z',
  level: 'error',
  service: 'legivent-api',
  env: 'production',
  version: '1.4.0',
  commit_sha: 'a1b2c3d',
  request_id: 'req_8f2a8c',
  flow: 'create_order',
  method: 'POST',
  path: '/orders',
  request: {
    route: '/orders',
    query: {},
    headers: { authorization: '[REDACTED]' },
    ip: '41.66.12.8',
    body: { items: ['vip-1'], card: '[REDACTED]' },
  },
  order: { id: 'ord_1182', total_minor: 45000 },
  error: { name: 'PaymentDeclined', message: 'card declined', code: 'PAYMENT_DECLINED' },
  response: { headers: { 'x-request-id': 'req_8f2a8c' }, body: { error: 'PAYMENT_DECLINED' } },
  status_code: 402,
  duration_ms: 142,
  sample_reason: 'error',
})

const K = ({ children }: { children: string }) => <span className="text-syntax-key">"{children}"</span>
const N = ({ children }: { children: ReactNode }) => <span className="text-syntax-number">{children}</span>
const Red = () => <span className="text-muted-foreground">"[REDACTED]"</span>
const mono = 'font-mono text-foreground text-xs'

/** The board's request line, printed on several lines here; the app prints it on one. */
function RequestLine() {
  return (
    // soft · 11.3: a white card; the JSON sits in a grey well with its own Copy.
    <section aria-label="A request line" className="flex min-w-0 flex-col gap-3 rounded-2xl bg-card p-4">
      <div className="flex items-center justify-between gap-4">
        <h3 className="font-semibold text-sm leading-[18px]">A request line</h3>
        <span className="truncate font-mono text-[11px] text-muted-foreground leading-3.5">
          POST /orders · declined card · printed on one line
        </span>
      </div>
      <div className="flex min-w-0 flex-col rounded-[11px] bg-hover">
        <div className="flex h-9 items-center justify-between pr-1.5 pl-3">
          <span className="font-mono text-[11px] text-muted-foreground">JSON · 1 line</span>
          <CopyButton text={ONE_LINE} what="Line" variant="outline" />
        </div>
        <pre className="overflow-x-auto px-3 pb-3 font-mono text-syntax-string text-xs leading-5">
          {'{\n  '}
          <K>timestamp</K>: "2026-12-01T14:07:34.231Z",{'\n  '}
          <K>level</K>: <span className="text-level-error">"error"</span>,{'\n  '}
          <K>service</K>: "legivent-api", <K>env</K>: "production",{'\n  '}
          <K>version</K>: "1.4.0", <K>commit_sha</K>: "a1b2c3d",{'\n  '}
          <K>request_id</K>: "req_8f2a8c",{'\n  '}
          <K>flow</K>: "create_order",{'\n  '}
          <K>method</K>: "POST", <K>path</K>: "/orders",{'\n  '}
          <K>request</K>
          {': {\n    '}
          <K>route</K>: "/orders", <K>query</K>
          {': {},\n    '}
          <K>headers</K>
          {': { '}
          <K>authorization</K>: <Red />
          {', … },\n    '}
          <K>ip</K>: "41.66.12.8",{'\n    '}
          <K>body</K>
          {': { '}
          <K>items</K>: ["vip-1"], <K>card</K>: <Red />
          {' }\n  },\n  '}
          <K>order</K>
          {': { '}
          <K>id</K>: "ord_1182", <K>total_minor</K>: <N>45000</N>
          {' },\n  '}
          <K>error</K>
          {': {\n    '}
          <K>name</K>: "PaymentDeclined", <K>message</K>: "card declined",{'\n    '}
          <K>code</K>: <span className="text-level-error">"PAYMENT_DECLINED"</span>
          {'\n  },\n  '}
          <K>response</K>
          {': {\n    '}
          <K>headers</K>
          {': { '}
          <K>x-request-id</K>
          {': "req_8f2a8c", … },\n    '}
          <K>body</K>
          {': { '}
          <K>error</K>
          {': "PAYMENT_DECLINED" }\n  },\n  '}
          <K>status_code</K>: <N>402</N>,{'\n  '}
          <K>duration_ms</K>: <N>142</N>,{'\n  '}
          <K>sample_reason</K>: <span className="text-syntax-literal">"error"</span>
          {'\n}'}
        </pre>
      </div>
    </section>
  )
}

const LEVELS: ['err' | 'warn' | 'brand', string, string][] = [
  ['err', 'error', 'Any 4xx or 5xx, or a failed job attempt.'],
  ['warn', 'warn', "It worked, but an error was handled, or it was slower than its threshold or its flow's goal."],
  ['brand', 'info', 'It worked cleanly.'],
]

const REASONS: [string, string][] = [
  ['error', 'failed, or an error was handled'],
  ['slow_request', 'slower than its threshold or goal'],
  ['vital_operation_sampled', 'marked keep, or a goal flow'],
  ['sampled', 'clean success, at the rate'],
]

/** The line (v0.1.2-11.3): one JSON line per request, job attempt or scheduled run. */
export function TheLine() {
  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
      <RequestLine />
      <aside className="flex flex-col gap-4">
        <section aria-label="level" className="flex flex-col gap-1 rounded-2xl bg-card p-4">
          <h3 className="pb-2 font-medium font-mono text-xs leading-[18px]">level</h3>
          {LEVELS.map(([tone, l, d]) => (
            <div key={l} className="flex gap-3 py-1.5">
              <span className="flex w-[52px] shrink-0">
                <Tag tone={tone}>{l}</Tag>
              </span>
              <p className="text-[13px] text-muted-foreground leading-[18px]">{d}</p>
            </div>
          ))}
        </section>
        <section aria-label="sample_reason" className="flex flex-col gap-1 rounded-2xl bg-card p-4">
          <div className="flex items-center justify-between pb-2">
            <h3 className="font-medium font-mono text-xs leading-[18px]">sample_reason</h3>
            <span className="font-mono text-[11px] text-muted-foreground leading-3.5">why this line was kept</span>
          </div>
          {REASONS.map(([k, d]) => (
            <div key={k} className="flex gap-3 py-1">
              <span className="w-[168px] shrink-0 font-mono text-[11px] text-syntax-literal leading-[18px]">{k}</span>
              <span className="text-[13px] text-muted-foreground leading-[18px]">{d}</span>
            </div>
          ))}
          <p className="mt-2 rounded-[11px] bg-hover px-3 py-2.5 text-muted-foreground text-xs leading-[18px]">
            A sampled line also carries sample_rate, the share it was kept at, so quiet counts it as 1 ÷ sample_rate
            lines. Dropped lines are never written, so quiet can't show them. Only clean successes can be dropped.
          </p>
        </section>
        <section aria-label="Job attempts and scheduled runs" className="flex flex-col gap-2.5 rounded-2xl bg-card p-4">
          <h3 className="font-semibold text-sm leading-[18px]">Job attempts and scheduled runs</h3>
          <pre className="overflow-x-auto rounded-[11px] bg-hover px-3 py-2.5 font-mono text-syntax-string text-xs leading-5">
            <K>queue</K>: "emails", <K>job_id</K>: "1300",{'\n'}
            <K>attempt</K>: <N>2</N>, <K>queue_wait_ms</K>: <N>380</N>,{'\n'}
            <K>retry</K>
            {': { '}
            <K>retries_left</K>: <N>1</N>
            {' }  '}
            <span className="text-muted-foreground">or</span>
            {'  '}
            <K>final</K>: <span className="text-syntax-literal">true</span>
          </pre>
          <p className="text-[13px] text-muted-foreground leading-5">
            Same base fields, no <span className={mono}>request</span> or <span className={mono}>response</span>. The{' '}
            <span className={mono}>request_id</span> of the request that enqueued the job joins them into one flow.
          </p>
        </section>
      </aside>
    </div>
  )
}
