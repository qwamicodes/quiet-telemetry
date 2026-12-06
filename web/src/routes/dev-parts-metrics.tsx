import { useState } from 'react'
import { Hatch, HatchChip } from '@/components/metrics/hatch'
import { Legend, LegendItem } from '@/components/metrics/legend'
import { MetricCard } from '@/components/metrics/metric-card'
import { EmptyChart, MetricChart } from '@/components/metrics/metric-chart'
import { Badge } from '@/components/ui/badge'

/** Sample values shaped like the Paper boards: steady, with a little noise. */
const wave = (n: number, base: number, amp: number, seed = 1) =>
  Array.from(
    { length: n },
    (_, i) => base + Math.round(Math.sin(i * 1.7 + seed) * amp + Math.cos(i * 0.6 * seed) * amp * 0.5),
  )

const requests = wave(24, 2300, 90)
const fivexx = wave(24, 4, 1, 2).map((v, i) => (i === 14 ? 60 : i === 13 || i === 15 ? 12 : v))
const fourxx = wave(24, 20, 2, 3)
const spike = [3, 4, 8, 22, 48, 54, 40, 18, 6, 4, 3, 3]
const p50 = wave(24, 41, 1, 4)
const p95 = wave(24, 200, 8, 5).map((v, i) => (i === 15 ? 290 : v))
const p99 = wave(24, 1400, 60, 6).map((v, i) => (i === 14 || i === 15 ? 1900 : v))
const after = (xs: number[], at: number, by: number) => xs.map((v, i) => (i >= at ? v + by : v))

const LABELS: [string, string, string] = ['13:15', '13:45', 'now']

/** Dev only: the metric chart card in its three kinds and every state. */
export function MetricParts() {
  const [zoom, setZoom] = useState<[number, number] | null>(null)
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-[repeat(auto-fill,372px)] gap-6">
        <MetricCard
          title="Requests"
          aside={
            <Legend>
              <LegendItem>per min</LegendItem>
            </Legend>
          }
          value="2,310"
          context="rpm · +4% vs prev 1h"
          chart={<MetricChart label="Requests per minute" series={[{ values: requests, tone: 'brand', area: true }]} />}
          labels={LABELS}
        />
        <MetricCard
          title="Server errors"
          aside={
            <Legend>
              <LegendItem tone="err">5xx</LegendItem>
              <LegendItem tone="warn">4xx</LegendItem>
            </Legend>
          }
          value="0.41%"
          tone="err"
          context="5xx · 4xx 1.9% drawn, not counted"
          chart={
            <MetricChart
              label="Server error rate"
              onZoom={(a, b) => setZoom([a, b])}
              series={[
                { values: fourxx, tone: 'warn', faint: true },
                { values: fivexx, tone: 'err', area: true },
              ]}
            />
          }
          labels={LABELS}
        />
        <MetricCard
          title="Latency"
          aside={
            <Legend>
              <LegendItem tone="faint">p50</LegendItem>
              <LegendItem>p95</LegendItem>
              <LegendItem tone="warn">p99</LegendItem>
            </Legend>
          }
          value="212ms"
          context="p95 · p50 41ms · p99 1.5s"
          chart={
            <MetricChart
              label="Latency percentiles"
              scale="sqrt"
              series={[
                { values: p50, tone: 'faint' },
                { values: p95, tone: 'brand' },
                { values: p99, tone: 'warn', stroke: 'dotted' },
              ]}
            />
          }
          labels={LABELS}
        />
      </div>

      <div className="grid grid-cols-[repeat(auto-fill,372px)] gap-6">
        <MetricCard
          title="Requests"
          aside={<span className="font-mono text-faint text-micro">filling in · backfill</span>}
          value="2,310"
          context="rpm · last 10h so far"
          chart={
            <MetricChart
              label="Requests per minute, still counting"
              fillingUntil={0.58}
              series={[{ values: requests.slice(0, 11), tone: 'brand', area: true }]}
            />
          }
          labels={['yesterday 14:00', '04:00', 'now']}
        />
        <MetricCard
          title="Server errors"
          aside={
            zoom ? (
              <Badge variant="zoom" size="micro" render={<button type="button" onClick={() => setZoom(null)} />}>
                13:38–13:52 · reset
              </Badge>
            ) : (
              <span className="font-mono text-faint text-micro">drag a chart to zoom</span>
            )
          }
          value="3.8%"
          tone="err"
          context="5xx · in the zoomed 14 min"
          chart={
            <MetricChart
              label="Server error rate, zoomed"
              series={[
                { values: spike.map(() => 8), tone: 'warn', faint: true },
                { values: spike, tone: 'err', area: true },
              ]}
            />
          }
          labels={['13:38', '13:45', '13:52']}
        />
        <MetricCard
          title="Latency"
          aside={
            <Legend>
              <LegendItem marker="deploy">deploy</LegendItem>
            </Legend>
          }
          value="212ms"
          context="p95 · version a41c at 13:41"
          chart={
            <MetricChart
              label="Latency percentiles, with a deploy"
              scale="sqrt"
              deploys={[{ at: 0.52, label: '3f9a2c1' }]}
              series={[
                { values: p50, tone: 'faint' },
                { values: after(wave(24, 190, 3, 2), 13, -20), tone: 'brand' },
                { values: after(wave(24, 1500, 30, 3), 13, -500), tone: 'warn', stroke: 'dotted' },
              ]}
            />
          }
          labels={LABELS}
        />
      </div>

      <div className="grid grid-cols-[repeat(auto-fill,372px)] gap-6">
        <MetricCard
          title="Requests"
          aside={
            <Badge variant="warn" size="micro">
              sampled · unweighted
            </Badge>
          }
          value="~240"
          context="rpm kept · no sample_rate"
          chart={
            <MetricChart
              label="Lines kept per minute"
              series={[{ values: wave(24, 240, 6, 7), tone: 'brand', area: true, stroke: 'dashed' }]}
            />
          }
          note="Counts are lines kept, not requests served. Add sample_rate to weight them."
          noteTone="warn"
        />
        <MetricCard
          title="Server errors"
          aside={<span className="font-mono text-faint text-micro">last 1h</span>}
          context="no request lines in this window"
          chart={<EmptyChart action="try last 24h" onAction={() => {}} />}
          labels={LABELS}
        />
        <MetricCard
          title="Latency"
          aside={<span className="font-mono text-faint text-micro">needs duration_ms</span>}
          context="0 of 1,204 lines carry duration_ms"
          chart={
            <Hatch className="mt-2 h-14">
              <HatchChip tone="brand" onClick={() => {}}>
                Open logging setup
              </HatchChip>
            </Hatch>
          }
          note="The card stays in place so the layout never jumps."
        />
      </div>

      <div className="grid grid-cols-[repeat(auto-fill,372px)] gap-6">
        <MetricCard title="Requests" loading />
        <MetricCard title="Server errors" loading />
        <MetricCard title="Latency" loading />
      </div>
    </div>
  )
}
