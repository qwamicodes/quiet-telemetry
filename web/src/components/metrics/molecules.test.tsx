import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MetricCard } from '@/components/metrics/metric-card'
import { EmptyChart, MetricChart } from '@/components/metrics/metric-chart'
import { RangePicker } from '@/components/metrics/range-picker'
import { TrendBars } from '@/components/metrics/trend-bars'

/** The y of each point on the line path ("M0 10.0 L…"). */
const ys = (d: string | null) =>
  (d ?? '')
    .split(/[ML]/)
    .filter(Boolean)
    .map((p) => Number(p.trim().split(' ')[1]))

describe('metric chart', () => {
  it('draws one line per series, an area under the area series, and a deploy rule', () => {
    const { container } = render(
      <MetricChart
        label="Server error rate"
        deploys={[{ at: 0.5 }]}
        series={[
          { values: [2, 3, 2], tone: 'warn', faint: true },
          { values: [1, 9, 1], tone: 'err', area: true },
        ]}
      />,
    )
    expect(screen.getByRole('img', { name: 'Server error rate' })).toBeInTheDocument()
    const lines = container.querySelectorAll('path[fill="none"]')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toHaveAttribute('stroke', 'var(--soft-chart-faint)')
    expect(container.querySelector('path[fill="var(--soft-chart-err-area)"]')).not.toBeNull()
    expect(container.querySelector('line[stroke-dasharray="2 3"]')).toHaveAttribute('x1', '170')
  })

  it('a higher value sits higher; dotted and dashed strokes keep their dash', () => {
    const { container } = render(
      <MetricChart label="x" series={[{ values: [1, 10], tone: 'warn', stroke: 'dotted' }]} />,
    )
    const line = container.querySelector('path[fill="none"]')
    const [a, b] = ys(line?.getAttribute('d') ?? null)
    expect(b).toBeLessThan(a)
    expect(line).toHaveAttribute('stroke-dasharray', '3 2')
  })

  it('log scale gives p50 room under p99 instead of flattening it to the floor', () => {
    const draw = (scale: 'linear' | 'log') => {
      const { container, unmount } = render(
        <MetricChart
          label="Latency"
          scale={scale}
          series={[
            { values: [41, 41], tone: 'faint' },
            { values: [1500, 1500], tone: 'warn' },
          ]}
        />,
      )
      const y = ys(container.querySelector('path[fill="none"]')?.getAttribute('d') ?? null)[0]
      unmount()
      return y
    }
    // Lower y is higher up: on a log scale p50 lifts off the floor, low like the board (y≈56 of 64).
    const log = draw('log')
    expect(log).toBeLessThan(draw('linear') - 5)
    expect(log).toBeGreaterThan(48)
  })

  it('square-root scale spreads p50, p95 and p99 through the card, like the latency board', () => {
    const { container } = render(
      <MetricChart
        label="Latency"
        scale="sqrt"
        series={[
          { values: [41, 41], tone: 'faint' },
          { values: [212, 212], tone: 'brand' },
          { values: [1500, 1500], tone: 'warn' },
        ]}
      />,
    )
    const [p50, p95, p99] = [...container.querySelectorAll('path[fill="none"]')].map((p) => ys(p.getAttribute('d'))[0])
    // Lower y is higher up: p99 near the top, p95 lower-middle, p50 near the bottom, none touching an edge.
    expect(p99).toBeLessThan(p95)
    expect(p95).toBeLessThan(p50)
    expect(p99).toBeGreaterThan(5)
    expect(p50).toBeLessThan(58)
    expect(p50 - p95).toBeGreaterThan(10)
  })

  it('a backfill hatches the start and says it is filling in', () => {
    render(<MetricChart label="x" fillingUntil={0.5} series={[{ values: [1, 2], tone: 'brand', area: true }]} />)
    expect(screen.getByText('filling in')).toBeInTheDocument()
  })

  it('dragging across the chart zooms to that window; a click does not', () => {
    const onZoom = vi.fn()
    const { container } = render(<MetricChart label="x" onZoom={onZoom} series={[{ values: [1, 2], tone: 'brand' }]} />)
    const box = container.firstElementChild as HTMLDivElement
    box.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, height: 64 }) as DOMRect
    box.setPointerCapture = () => {}
    fireEvent.pointerDown(box, { clientX: 20, button: 0, pointerId: 1 })
    fireEvent.pointerUp(box, { clientX: 20, pointerId: 1 })
    expect(onZoom).not.toHaveBeenCalled()
    fireEvent.pointerDown(box, { clientX: 150, button: 0, pointerId: 1 })
    fireEvent.pointerMove(box, { clientX: 50, pointerId: 1 })
    fireEvent.pointerUp(box, { clientX: 50, pointerId: 1 })
    expect(onZoom).toHaveBeenCalledWith(0.25, 0.75)
  })

  it('an empty chart offers one way out', async () => {
    const onAction = vi.fn()
    render(<EmptyChart action="try last 24h" onAction={onAction} />)
    await userEvent.click(screen.getByRole('button', { name: 'try last 24h' }))
    expect(onAction).toHaveBeenCalled()
  })
})

describe('metric card', () => {
  it('shows the value, context and three time labels', () => {
    render(<MetricCard title="Requests" value="2,310" context="rpm" labels={['13:15', '13:45', 'now']} />)
    const card = screen.getByRole('region', { name: 'Requests' })
    expect(card).toHaveTextContent('2,310')
    expect(card).toHaveTextContent('now')
  })

  it('with no value reads a faint dash; a warn note replaces the labels', () => {
    render(
      <MetricCard title="Requests" note="Add sample_rate to weight them." noteTone="warn" labels={['a', 'b', 'c']} />,
    )
    expect(screen.getByText('—')).toHaveClass('text-faint')
    expect(screen.getByText('Add sample_rate to weight them.')).toHaveClass('text-warn-ink')
    expect(screen.queryByText('a')).toBeNull()
  })

  it('loading keeps the title and lets skullet draw the card from a sample, not the real values', () => {
    render(<MetricCard title="Latency" loading aside={<span>p95</span>} value="212ms" />)
    expect(screen.getByRole('region', { name: 'Latency' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Latency')).toBeInTheDocument()
    expect(screen.queryByText('212ms')).toBeNull()
    expect(screen.queryByText('p95')).toBeNull()
  })
})

describe('trend bars and window picker', () => {
  it('draws a bar per step, err steps in err, empty steps as stubs', () => {
    const { container } = render(<TrendBars label="runs" values={[4, 0, 8]} err={new Set([2])} />)
    const bars = container.querySelectorAll('rect')
    expect(bars).toHaveLength(3)
    expect(bars[1]).toHaveAttribute('height', '2')
    expect(bars[1]).toHaveAttribute('fill', 'var(--soft-track)')
    expect(bars[2]).toHaveAttribute('fill', 'var(--soft-err)')
    expect(bars[2]).toHaveAttribute('height', '18')
  })

  it('picks a window', async () => {
    const onChange = vi.fn()
    render(<RangePicker value="1h" onChange={onChange} />)
    await userEvent.click(screen.getByRole('button', { name: '24h' }))
    expect(onChange).toHaveBeenCalledWith('24h')
  })
})
