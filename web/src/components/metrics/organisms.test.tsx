import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { CELL_TONE, CellRoute, type Column, DataTable } from '@/components/metrics/data-table'
import { type ErrorGroup, ErrorGroupPanel } from '@/components/metrics/error-group-panel'
import { FigureCard } from '@/components/metrics/figure-card'
import { PillToggle } from '@/components/metrics/pill-toggle'
import { StackedBars } from '@/components/metrics/stacked-bars'

describe('stacked bars', () => {
  it('stacks completed, then retried, then failed, from the bottom', () => {
    const { container } = render(<StackedBars label="Jobs" steps={[{ completed: 40, retried: 5, failed: 3 }]} />)
    const [done, retried, failed] = [...container.querySelectorAll('rect')].map((r) => ({
      fill: r.getAttribute('fill'),
      y: Number(r.getAttribute('y')),
    }))
    expect([done.fill, retried.fill, failed.fill]).toEqual(['var(--soft-brand)', 'var(--soft-warn)', 'var(--soft-err)'])
    expect(retried.y).toBeLessThan(done.y)
    expect(failed.y).toBeLessThan(retried.y)
  })

  it('bands a spike over its steps and skips empty kinds', () => {
    const steps = Array.from({ length: 6 }, () => ({ completed: 10, retried: 0, failed: 0 }))
    const { container } = render(<StackedBars label="Jobs" steps={steps} band={[2, 3]} />)
    expect(container.querySelectorAll('rect:not([data-band])')).toHaveLength(6)
    const band = container.querySelector('rect[data-band]')
    expect(band).toHaveAttribute('fill', 'var(--soft-chart-band)')
    expect(band).toHaveAttribute('x', String(2 * 18 - 4))
  })
})

type Row = { method: string; path: string; rpm: number; bad?: boolean }
const cols: Column<Row>[] = [
  { id: 'route', header: 'Route', cell: (r) => <CellRoute method={r.method} path={r.path} /> },
  {
    id: 'rpm',
    header: 'rpm',
    width: 64,
    align: 'right',
    cell: (r) => <span className={r.bad ? CELL_TONE.err : undefined}>{r.rpm}</span>,
  },
]
const rows: Row[] = [
  { method: 'GET', path: '/api/v1/orders', rpm: 812 },
  { method: 'GET', path: '/api/v1/reports/:id', rpm: 12, bad: true },
]

describe('data table', () => {
  it('renders a real table: column titles, cells, numbers right-aligned', () => {
    render(<DataTable title="Routes" meta="2 routes" columns={cols} rows={rows} rowKey={(r) => r.path} />)
    const table = screen.getByRole('table')
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Route', 'rpm'])
    expect(within(table).getByRole('columnheader', { name: 'rpm' })).toHaveClass('text-right')
    expect(within(table).getByRole('columnheader', { name: 'Route' })).toHaveClass('text-left')
    expect(within(table).getByText('12')).toHaveClass('text-err')
    expect(screen.getByText('2 routes')).toBeInTheDocument()
  })

  it('opens a row by click or Enter and marks the open one selected', async () => {
    const onRowClick = vi.fn()
    render(
      <DataTable
        title="Routes"
        columns={cols}
        rows={rows}
        rowKey={(r) => r.path}
        rowLabel={(r) => `${r.method} ${r.path}`}
        selected="/api/v1/orders"
        onRowClick={onRowClick}
      />,
    )
    const open = screen.getByRole('row', { name: 'GET /api/v1/orders' })
    expect(open).toHaveAttribute('aria-selected', 'true')
    const other = screen.getByRole('row', { name: 'GET /api/v1/reports/:id' })
    expect(other).toHaveAttribute('aria-selected', 'false')
    await userEvent.click(other)
    other.focus()
    await userEvent.keyboard('{Enter}')
    expect(onRowClick).toHaveBeenCalledTimes(2)
    expect(onRowClick).toHaveBeenLastCalledWith(rows[1])
  })

  it('shows its empty message when there are no rows', () => {
    render(<DataTable title="Error groups" columns={cols} rows={[]} rowKey={(r) => r.path} empty="No muted groups." />)
    expect(screen.getByText('No muted groups.')).toBeInTheDocument()
  })

  it('keeps room for its columns instead of spilling out', () => {
    render(<DataTable title="Routes" columns={cols} rows={rows} rowKey={(r) => r.path} />)
    // 64 fixed + 160 for the growing column + one 12px gap + 36 inset.
    expect(screen.getByRole('table')).toHaveStyle({ minWidth: '272px' })
  })

  it('while loading, rows do not open', async () => {
    const onRowClick = vi.fn()
    render(
      <DataTable
        title="Routes"
        columns={cols}
        rows={rows}
        rowKey={(r) => r.path}
        onRowClick={onRowClick}
        loading
        sample={rows}
      />,
    )
    // skullet hides the measured table from screen readers while it loads ("Loading Routes" is read instead).
    expect(screen.getByRole('table', { hidden: true })).toHaveAttribute('aria-busy', 'true')
    for (const row of screen.getAllByRole('row', { hidden: true }).slice(1)) expect(row).not.toHaveAttribute('tabindex')
  })
})

describe('figure card and pill toggle', () => {
  it('a figure takes its tone; with no value it reads a faint dash', () => {
    const { rerender } = render(<FigureCard title="Retries" value="1,331 /h" tone="warn" context="notify_job is 83%" />)
    expect(screen.getByText('1,331 /h')).toHaveClass('text-warn-ink')
    rerender(<FigureCard title="Retries" />)
    expect(screen.getByText('—')).toHaveClass('text-faint')
  })

  it('the pill toggle switches between its options', async () => {
    const onChange = vi.fn()
    render(
      <PillToggle
        label="Groups"
        value="open"
        onChange={onChange}
        options={[
          { value: 'open', label: 'Open 5' },
          { value: 'muted', label: 'Muted 1' },
        ]}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Muted 1' }))
    expect(onChange).toHaveBeenCalledWith('muted')
  })
})

const base: ErrorGroup = {
  badge: 'error',
  meta: 'fp_3e91c0 · 41 events',
  title: "TypeError: Cannot read properties of undefined (reading 'lineItems')",
  histogram: [1, 2, 9, 3],
  window: ['yesterday 14:00', 'now'],
  evidence: {
    kind: 'frames',
    title: 'Top frames · from error.stack',
    frames: 'TypeError: …\n  at build (build.ts:118:31)',
  },
  affected: [['GET /api/v1/reports/:id', '41 · 500']],
  latest: { at: '14:07:31', id: 'req_8f2a7d', note: '3.4s' },
}

describe('error group panel', () => {
  it('shows frames as written, what it touched and the latest line; actions call back', async () => {
    const onOpenLatest = vi.fn()
    const onToggleMute = vi.fn()
    const onClose = vi.fn()
    render(<ErrorGroupPanel group={base} onOpenLatest={onOpenLatest} onToggleMute={onToggleMute} onClose={onClose} />)
    const panel = screen.getByRole('complementary', { name: /Error group: TypeError/ })
    expect(within(panel).getByText(/at build \(build\.ts:118:31\)/)).toBeInTheDocument()
    expect(within(panel).getByRole('region', { name: 'Affected' })).toHaveTextContent('41 · 500')
    expect(within(panel).getByText('req_8f2a7d')).toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'Open latest flow' }))
    await userEvent.click(within(panel).getByRole('button', { name: 'Mute group' }))
    await userEvent.click(within(panel).getByRole('button', { name: 'Close' }))
    expect(onOpenLatest).toHaveBeenCalled()
    expect(onToggleMute).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('without a stack it lists the line’s fields and why it is grouped so; a muted group offers unmute', () => {
    render(
      <ErrorGroupPanel
        group={{
          ...base,
          badge: '503',
          muted: { note: 'Muted by kwaame on Dec 2. Comes back if it doubles.', reopenAt: 4 },
          evidence: {
            kind: 'fields',
            title: 'What the line says · a 503 with no error object',
            fields: [['status_code', '503']],
            note: 'Grouped by route and status.',
          },
        }}
      />,
    )
    expect(screen.getByText('status_code').tagName).toBe('DT')
    expect(screen.getByText('Grouped by route and status.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Unmute' })).toBeInTheDocument()
    expect(screen.getByText('muted')).toBeInTheDocument()
    expect(screen.getByText('Muted by kwaame on Dec 2. Comes back if it doubles.')).toBeInTheDocument()
    expect(screen.getByText('unmutes at 2× rate')).toBeInTheDocument()
  })
})
