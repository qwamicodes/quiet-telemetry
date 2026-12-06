import { type ReactNode, useState } from 'react'
import { UsedFor } from '@/components/fields/used-for'
import { ComputedFrom } from '@/components/metrics/computed-from'
import { CoverageBar } from '@/components/metrics/coverage-bar'
import { Hatch, HatchChip } from '@/components/metrics/hatch'
import { Legend, LegendItem } from '@/components/metrics/legend'
import { MetricValue } from '@/components/metrics/metric-value'
import { type Range, RangePicker } from '@/components/metrics/range-picker'
import { TrendBars } from '@/components/metrics/trend-bars'
import { Badge } from '@/components/ui/badge'
import { MetricParts } from '@/routes/dev-parts-metrics'
import { OrganismParts } from '@/routes/dev-parts-organisms'

/**
 * Dev only (`/dev/parts`, never in a production build): the v0.2 design-system
 * parts with every state, to check against Paper in light and dark.
 */
export function DevPartsPage() {
  const [range, setRange] = useState<Range>('1h')
  return (
    <div className="flex flex-1 flex-col gap-8 overflow-y-auto px-10 py-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-title">Parts · v0.2</h1>
        <p className="text-muted-foreground text-ui">metric chart card atoms and the fields atoms, every state.</p>
      </header>

      <section className="flex flex-col gap-3">
        <div className="flex items-baseline gap-3">
          <h2 className="text-heading">Jobs, tables and error groups</h2>
          <span className="text-muted-foreground text-ui">
            Figures, stacked bars with a spike, the shared table, the error group panel. Click a group.
          </span>
        </div>
        <div className="rounded-xl bg-sunken p-6">
          <OrganismParts />
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-baseline gap-3">
          <h2 className="text-heading">Metric chart card</h2>
          <span className="text-muted-foreground text-ui">
            Kinds, then states: filling in, zoomed, deploy, sampled, nothing in window, not enough structure, loading.
          </span>
        </div>
        <div className="rounded-xl bg-sunken p-8">
          <MetricParts />
        </div>
      </section>

      <Section title="Computed from · window" note="Where the numbers come from, and the window picker.">
        <ComputedFrom className="w-full" aside={<RangePicker value={range} onChange={setRange} />}>
          from status_code and duration_ms on 13,860 request lines in the last {range} · sampled lines weighted by
          sample_rate · 4xx shown, not counted as errors
        </ComputedFrom>
      </Section>

      <Section title="Trend bars" note="24 steps; err marks a bad step; an empty step is a stub.">
        <TrendBars
          label="requests, last 1h"
          values={[12, 14, 11, 13, 12, 15, 12, 13, 11, 14, 12, 13, 15, 12, 13, 11, 14, 12, 13, 14, 12, 13, 15, 13]}
        />
        <TrendBars
          label="job runs, last 1h"
          values={[8, 9, 8, 0, 0, 7, 9, 8, 14, 18, 9, 8, 7, 8, 9, 8, 0, 8, 9, 7, 8, 9, 8, 9]}
          err={new Set([8, 9])}
        />
      </Section>

      <Section title="Metric value" note="26px mono, never wraps; the context line gives way first.">
        <MetricValue value="2,310" context="rpm · +4% vs prev 1h" />
        <MetricValue value="0.41%" tone="err" context="5xx · 4xx 1.9% drawn, not counted" />
        <MetricValue value="212ms" context="p95 · p50 41ms · p99 1.5s" />
        <MetricValue value="~240" context="rpm kept · no sample_rate" />
        <MetricValue value="—" tone="faint" context="no request lines in this window" />
      </Section>

      <Section title="State pills" note="11px mono on a metric card.">
        <Badge variant="zoom" size="micro" render={<button type="button" />}>
          13:38–13:52 · reset
        </Badge>
        <Badge variant="warn" size="micro">
          sampled · unweighted
        </Badge>
        <span className="font-mono text-faint text-micro">filling in · backfill</span>
        <span className="font-mono text-faint text-micro">last 1h</span>
      </Section>

      <Section title="Legend" note="8×2 swatch per series; the deploy marker is a dashed rule.">
        <Legend>
          <LegendItem>per min</LegendItem>
        </Legend>
        <Legend>
          <LegendItem tone="err">5xx</LegendItem>
          <LegendItem tone="warn">4xx</LegendItem>
        </Legend>
        <Legend>
          <LegendItem tone="faint">p50</LegendItem>
          <LegendItem>p95</LegendItem>
          <LegendItem tone="warn">p99</LegendItem>
        </Legend>
        <Legend>
          <LegendItem marker="deploy">deploy</LegendItem>
        </Legend>
      </Section>

      <Section title="Coverage bar" note="Brand for contract fields, ink for custom, err for error fields.">
        <CoverageBar share={1} />
        <CoverageBar share={0.62} tone="ink" />
        <CoverageBar share={0.18} tone="ink" />
        <CoverageBar share={0.023} tone="ink" />
        <CoverageBar share={0.016} tone="err" />
        <CoverageBar share={0} tone="ink" />
      </Section>

      <Section title="Used for" note="What quiet does with a field.">
        <UsedFor kind="join" label="join key" />
        <UsedFor kind="metric" label="metric · group" />
        <UsedFor kind="metric" label="metric · latency" />
        <UsedFor kind="metric" label="deploy marker" />
        <UsedFor kind="metric" label="error groups" />
        <UsedFor kind="search" label="search only" />
        <UsedFor kind="conflict" label="mixed types" />
      </Section>

      <Section title="Hatch" note="Data not there yet, or not drawable. The 64px slot keeps its place.">
        <div className="flex w-full gap-6">
          <Hatch className="h-14 w-49">
            <HatchChip>filling in</HatchChip>
          </Hatch>
          <Hatch className="h-14 flex-1">
            <HatchChip tone="brand" onClick={() => {}}>
              Open logging setup
            </HatchChip>
          </Hatch>
          <div className="flex h-14 flex-1 items-center justify-center border-line border-b border-dashed">
            <HatchChip surface="hover" onClick={() => {}}>
              try last 24h
            </HatchChip>
          </div>
        </div>
      </Section>
    </div>
  )
}

function Section({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-baseline gap-3">
        <h2 className="text-heading">{title}</h2>
        <span className="text-muted-foreground text-ui">{note}</span>
      </div>
      <div className="flex flex-wrap items-center gap-6 rounded-card bg-surface px-4.5 py-4">{children}</div>
    </section>
  )
}
