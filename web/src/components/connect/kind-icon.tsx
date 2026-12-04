import type { ConnectKind } from '@/lib/connect'
import { cn } from '@/lib/utils'

const INK = 'var(--soft-ink)'
const BRAND = 'var(--soft-brand)'
const FAINT = 'var(--soft-faint)'

/** Strokes per kind, from the soft connect boards (02.1, 02.11–02.14): ink outline, one brand accent. */
const PATHS: Record<ConnectKind, [d: string, stroke: string][]> = {
  docker: [
    ['M16 5 27 10.5 16 16 5 10.5Z', INK],
    ['M5 10.5v11L16 27l11-5.5v-11M16 16v11', INK],
    ['M21.5 13.7v9.6', BRAND],
  ],
  vector: [
    ['M5 8.5c7 0 7 7.5 13 7.5M5 23.5c7 0 7-7.5 13-7.5', INK],
    ['M18 16h9M23 12l4 4-4 4', BRAND],
  ],
  fluentbit: [
    ['M4 10c2.7-2.6 5.3-2.6 8 0s5.3 2.6 8 0 5.3-2.6 8 0', INK],
    ['M4 17c2.7-2.6 5.3-2.6 8 0s5.3 2.6 8 0 5.3-2.6 8 0', BRAND],
    ['M4 24c2.7-2.6 5.3-2.6 8 0s5.3 2.6 8 0 5.3-2.6 8 0', FAINT],
  ],
  otlp: [
    ['M6 14 21 6.5l2.6 5.2-15 7.5Z', INK],
    ['M25 4.8l2.6 5.2', BRAND],
    ['M15.5 16 11 27.5M15.5 16 20 27.5', INK],
  ],
  file: [
    ['M7.5 4h11l6.5 6.5V28h-17.5Z', INK],
    ['m12 15.5 3.5 3.5-3.5 3.5', BRAND],
    ['M17.5 22.5h3.5', INK],
  ],
}

/** The source-kind mark in its canvas tile: 28px r8 on the list, 36px r9 on the welcome cards. */
export function KindIcon({ kind, size = 'sm' }: { kind: ConnectKind; size?: 'sm' | 'lg' }) {
  const px = size === 'lg' ? 22 : 20
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center bg-canvas dark:bg-sunken',
        size === 'lg' ? 'size-9 rounded-md' : 'size-7 rounded-[8px]',
      )}
    >
      <svg
        aria-hidden
        width={px}
        height={px}
        viewBox="0 0 32 32"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {PATHS[kind].map(([d, stroke]) => (
          <path key={d} d={d} stroke={stroke} />
        ))}
      </svg>
    </span>
  )
}
