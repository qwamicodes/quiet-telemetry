import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COL_SPEC, fitWidth, LogTable, PathText, REQUEST_COL } from '@/components/stream/log-table'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { LogLine } from '@/gen'
import { makeQueryClient } from '@/providers'

const line = (id: number, fields: Record<string, unknown>): LogLine => ({
  id,
  ts: 1_792_000_000_000 + id,
  received: 1_792_000_000_000 + id,
  source: 'api',
  level: 'info',
  display_id: null,
  ids: [],
  msg: '',
  fields,
  raw: JSON.stringify(fields),
})

const api = [
  line(1, { flow: 'list_orders', method: 'GET', path: '/api/v1/orders', status_code: 200, duration_ms: 39 }),
  line(2, { flow: 'list_payouts', method: 'GET', path: '/api/v1/dealers/88/payouts/history', status_code: 200 }),
]
const worker = [
  line(3, { flow: 'settle_dealer_payout', queue: 'payouts', job_id: 'payout-88-1300', attempt: 1, duration_ms: 640 }),
]

function renderTable(lines: LogLine[]) {
  const actions = { onSelect: vi.fn(), onOpenFlow: vi.fn(), onOpenDiagram: vi.fn(), onCopy: vi.fn(), onFilter: vi.fn() }
  return render(
    <QueryClientProvider client={makeQueryClient()}>
      <TooltipProvider>
        <LogTable
          lines={lines}
          selectedId={null}
          expandedId={null}
          follow
          onFollow={() => {}}
          empty="empty"
          actions={actions}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  )
}

describe('LogTable columns (v0.1.1-03.x)', () => {
  beforeEach(() => localStorage.clear())

  it('reads REQUEST · FLOW · RESULT for an HTTP source and JOB for a worker', () => {
    const { unmount } = renderTable(api)
    expect(screen.getByText('Request')).toBeInTheDocument()
    expect(screen.getByText('Flow · result')).toBeInTheDocument()
    unmount()
    const { unmount: unmountWorker } = renderTable(worker)
    expect(screen.getByText('Job')).toBeInTheDocument()
    unmountWorker()
    renderTable([...api, ...worker])
    expect(screen.getByText('Request · job')).toBeInTheDocument()
  })

  it('resizes the REQUEST column from the keyboard, remembers it and resets', () => {
    renderTable(api)
    const handle = screen.getByRole('separator', { name: 'Resize Request column' })
    expect(handle).toHaveAttribute('aria-valuenow', String(REQUEST_COL.def))
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(handle).toHaveAttribute('aria-valuenow', String(REQUEST_COL.def + 16))
    expect(localStorage.getItem(REQUEST_COL.key)).toBe(String(REQUEST_COL.def + 16))
    fireEvent.keyDown(handle, { key: 'ArrowLeft', shiftKey: true })
    expect(handle).toHaveAttribute('aria-valuenow', String(REQUEST_COL.def + 16 - 64))
    fireEvent.keyDown(handle, { key: 'Home' })
    expect(handle).toHaveAttribute('aria-valuenow', String(REQUEST_COL.def))
    expect(within(handle).getByRole('tooltip', { hidden: true })).toHaveTextContent(
      `${REQUEST_COL.def} px · double-click to fit`,
    )
  })

  it('resizes every fixed column; the ones right of flow widen as you drag left', () => {
    renderTable(api)
    for (const name of ['Time', 'Lvl', 'Id', 'Duration'])
      expect(screen.getByRole('separator', { name: `Resize ${name} column` })).toBeInTheDocument()
    const time = screen.getByRole('separator', { name: 'Resize Time column' })
    fireEvent.keyDown(time, { key: 'ArrowRight' })
    expect(time).toHaveAttribute('aria-valuenow', String(COL_SPEC.time.def + 16))
    expect(localStorage.getItem(COL_SPEC.time.key)).toBe(String(COL_SPEC.time.def + 16))
    const id = screen.getByRole('separator', { name: 'Resize Id column' })
    fireEvent.keyDown(id, { key: 'ArrowLeft' })
    expect(id).toHaveAttribute('aria-valuenow', String(COL_SPEC.id.def + 16))
    fireEvent.doubleClick(id)
    expect(id).toHaveAttribute('aria-valuenow', String(COL_SPEC.id.def))
    expect(within(id).getByRole('tooltip', { hidden: true })).toHaveTextContent('double-click to reset')
  })

  it('fits to the widest request and stays within limits', () => {
    expect(fitWidth(api)).toBeGreaterThan(REQUEST_COL.def)
    expect(fitWidth([])).toBe(REQUEST_COL.def)
    const long = line(9, { method: 'GET', path: `/${'x'.repeat(400)}`, status_code: 200 })
    expect(fitWidth([long])).toBe(REQUEST_COL.max)
  })
})

describe('LogTable follow (v0.1.1-03.17 / 03.19)', () => {
  const table = (lines: LogLine[], onFollow: (f: boolean) => void) => (
    <QueryClientProvider client={makeQueryClient()}>
      <TooltipProvider>
        <LogTable
          lines={lines}
          selectedId={null}
          expandedId={null}
          follow={false}
          onFollow={onFollow}
          empty="empty"
          actions={{
            onSelect: vi.fn(),
            onOpenFlow: vi.fn(),
            onOpenDiagram: vi.fn(),
            onCopy: vi.fn(),
            onFilter: vi.fn(),
          }}
        />
      </TooltipProvider>
    </QueryClientProvider>
  )

  it('rows leaving the list (a mute) never resume live; the user scrolling to the edge does', () => {
    const onFollow = vi.fn()
    const { rerender, container } = render(table(api, onFollow))
    // A mute hides rows; the shorter list scrolls to the edge on its own.
    rerender(table(api.slice(0, 1), onFollow))
    const scroller = container.querySelector('.overflow-y-auto') as HTMLElement
    fireEvent.scroll(scroller)
    expect(onFollow).not.toHaveBeenCalled()
    // The user scrolls down to the edge: live again.
    fireEvent.wheel(scroller)
    fireEvent.scroll(scroller)
    expect(onFollow).toHaveBeenCalledWith(true)
  })
})

describe('PathText (v0.1.1-03.15)', () => {
  it('mutes the query string after the path', () => {
    render(<PathText path="/api/v1/health?probe=1" />)
    const q = screen.getByText('?probe=1')
    expect(q).toHaveClass('text-muted-foreground')
    expect(q.parentElement).toHaveTextContent('/api/v1/health?probe=1')
  })
})
