import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { UsedFor } from '@/components/fields/used-for'
import { CoverageBar } from '@/components/metrics/coverage-bar'
import { LegendItem } from '@/components/metrics/legend'
import { MetricValue } from '@/components/metrics/metric-value'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

describe('v0.2 metric atoms', () => {
  it('cn keeps a colour next to the metric and micro type steps', () => {
    expect(cn('text-micro text-brand')).toBe('text-micro text-brand')
    expect(cn('text-metric text-err')).toBe('text-metric text-err')
    expect(cn('rounded-card rounded-row')).toBe('rounded-row')
  })

  it('metric value never wraps and takes its tone', () => {
    render(<MetricValue value="0.41%" tone="err" context="5xx" />)
    const value = screen.getByText('0.41%')
    expect(value).toHaveClass('text-metric', 'text-err', 'shrink-0', 'whitespace-pre')
    expect(screen.getByText('5xx')).toHaveClass('truncate')
  })

  it('micro pill is 11px mono and keeps its variant colour', () => {
    render(
      <Badge variant="zoom" size="micro">
        13:38–13:52 · reset
      </Badge>,
    )
    expect(screen.getByText('13:38–13:52 · reset')).toHaveClass(
      'font-mono',
      'text-micro',
      'text-brand',
      'bg-chart-zoom',
    )
  })

  it('coverage bar writes the share and fills to it', () => {
    const { container } = render(<CoverageBar share={0.016} tone="err" />)
    expect(screen.getByText('1.6%')).toBeInTheDocument()
    const fill = container.querySelector('.bg-err') as HTMLElement
    expect(fill.style.width).toBe('1.6%')
  })

  it('coverage bar draws no fill at 0%', () => {
    const { container } = render(<CoverageBar share={0} />)
    expect(screen.getByText('0%')).toBeInTheDocument()
    expect(container.querySelector('.bg-brand')).toBeNull()
  })

  it('used for: pills for roles, plain words for search only and mixed types', () => {
    render(
      <>
        <UsedFor kind="join" label="join key" />
        <UsedFor kind="metric" label="metric · latency" />
        <UsedFor kind="search" label="search only" />
        <UsedFor kind="conflict" label="mixed types" />
      </>,
    )
    expect(screen.getByText('join key')).toHaveClass('bg-sunken', 'text-ink-2')
    expect(screen.getByText('metric · latency')).toHaveClass('bg-brand-tint', 'text-brand')
    expect(screen.getByText('search only')).toHaveClass('text-faint', 'bg-transparent')
    expect(screen.getByText('mixed types')).toHaveClass('text-warn-ink', 'bg-transparent')
  })

  it('legend: a swatch per series, a dashed rule for deploys', () => {
    const { container } = render(
      <>
        <LegendItem tone="warn">p99</LegendItem>
        <LegendItem marker="deploy">deploy</LegendItem>
      </>,
    )
    expect(container.querySelector('.bg-warn.h-0\\.5.w-2')).not.toBeNull()
    expect(container.querySelector('.border-dashed.w-px')).not.toBeNull()
  })
})
