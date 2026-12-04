import { ArrowDownToLineIcon, ArrowUpToLineIcon, FilterIcon, WrapTextIcon, XIcon } from 'lucide-react'
import type { Ref } from 'react'
import { Kbd } from '@/components/ui/kbd'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { LevelTally } from '@/gen'
import { LEVEL_FILTERS } from '@/lib/format'
import { isOn, type LevelChip } from '@/lib/levels'
import { cn } from '@/lib/utils'

// soft · Filter bar · states: a chip that is on wears its level colour with its 6px dot.
const tone: Record<LevelChip, { on: string; dot: string }> = {
  debug: { on: 'bg-track text-ink-2', dot: 'bg-muted-foreground' },
  info: { on: 'bg-brand-tint text-brand', dot: 'bg-brand' },
  warn: { on: 'bg-warn-bg text-warn-ink', dot: 'bg-warn' },
  error: { on: 'bg-err-bg text-err-ink', dot: 'bg-err' },
}

/** One `key:value` chip: key coloured, `-` negated in red, operators kept (`status:≥400`). */
export function FilterChip({ chip, onRemove }: { chip: string; onRemove?: () => void }) {
  const neg = chip.startsWith('-')
  const body = neg ? chip.slice(1) : chip
  const i = body.indexOf(':')
  const key = body.slice(0, i)
  const value = body
    .slice(i + 1)
    .replace(/^>=/, '≥')
    .replace(/^<=/, '≤')
    .replace(/^"|"$/g, '')
  return (
    <span
      data-testid="filter-chip"
      className={cn(
        // soft · input · query: tokens are small pills inside the field; key in brand, value in ink, both mono.
        'flex h-6 shrink-0 items-center gap-1 rounded-full px-2 font-mono text-small',
        neg ? 'bg-err-bg' : 'bg-brand-tint',
      )}
    >
      <span className={neg ? 'text-err-ink' : 'text-brand'}>
        {neg ? '-' : ''}
        {key}
      </span>
      <span className="text-muted-foreground">:</span>
      <span>{value}</span>
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${chip}`}
          onClick={onRemove}
          className="-mr-0.5 rounded-full text-muted-foreground hover:text-foreground"
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  )
}

function IconToggle({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string
  pressed?: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            aria-pressed={pressed}
            onClick={onClick}
            className="flex size-control-lg shrink-0 items-center justify-center rounded-lg bg-surface text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/35 aria-pressed:bg-track aria-pressed:text-foreground [&_svg]:size-3.5"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/**
 * Chips (`status:≥400`, `-path:/health`; click any value in a row to add one),
 * free text, multi-select level chips with the window's counts, the view
 * (newest at bottom / top) and wrap.
 */
export function FilterBar({
  chips,
  text,
  onText,
  onRemoveChip,
  onSubmitChip,
  levels,
  onToggleLevel,
  counts,
  inputRef,
  direction,
  onDirection,
  wrap,
  onWrap,
}: {
  chips: string[]
  text: string
  onText: (t: string) => void
  onRemoveChip: (c: string) => void
  /** Enter on a typed `key:value` turns it into a chip. */
  onSubmitChip: (c: string) => void
  levels: LevelChip[]
  onToggleLevel: (l: LevelChip) => void
  counts: LevelTally | null
  inputRef?: Ref<HTMLInputElement>
  direction?: 'bottom' | 'top'
  onDirection?: (d: 'bottom' | 'top') => void
  wrap: boolean
  onWrap: (w: boolean) => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-2 px-5 pt-3">
      {/* soft · Filter bar: a white 38px field at radius 11 on the canvas; focus adds the brand ring. */}
      <div className="flex h-control-lg min-w-0 flex-1 items-center gap-2.5 rounded-lg bg-surface px-3.5 focus-within:ring-2 focus-within:ring-ring/35">
        <FilterIcon className="size-3.5 shrink-0 text-muted-foreground" />
        {chips.map((c) => (
          <FilterChip key={c} chip={c} onRemove={() => onRemoveChip(c)} />
        ))}
        <input
          ref={inputRef}
          aria-label="Filter text"
          placeholder="Filter text, or click any value in a row"
          className="h-full min-w-24 flex-1 bg-transparent font-mono text-ui outline-none placeholder:font-sans placeholder:text-body placeholder:text-muted-foreground"
          value={text}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => {
            const t = e.currentTarget.value.trim()
            if (e.key === 'Enter' && /^-?[^\s:/"]+:\S+$/.test(t)) {
              onSubmitChip(t)
              onText('')
            }
            if (e.key === 'Backspace' && !e.currentTarget.value && chips.length) onRemoveChip(chips[chips.length - 1])
            if (e.key === 'Escape') e.currentTarget.blur()
          }}
        />
        {text || chips.length ? (
          <button
            type="button"
            aria-label="Clear filter"
            onClick={() => {
              onText('')
              for (const c of chips) onRemoveChip(c)
            }}
            className="rounded-full text-muted-foreground hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        ) : (
          <Kbd>/</Kbd>
        )}
      </div>
      {/* Multi-select: any combination of levels; all on = no level filter. */}
      <fieldset aria-label="Levels" className="m-0 flex shrink-0 items-center gap-0.5 rounded-lg bg-surface p-1">
        {LEVEL_FILTERS.map((l, i) => {
          const on = isOn(levels, l)
          return (
            <Tooltip key={l}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-pressed={on}
                    aria-label={`${l} lines`}
                    onClick={() => onToggleLevel(l)}
                    className={cn(
                      'flex h-chip items-center gap-1.5 rounded-md px-2.5 text-ui capitalize transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/35',
                      on ? cn('font-medium', tone[l].on) : 'text-muted-foreground opacity-60 hover:opacity-100',
                    )}
                  />
                }
              >
                <span
                  aria-hidden
                  className={cn('size-1.5 shrink-0 rounded-full', on ? tone[l].dot : cn(tone[l].dot, 'opacity-40'))}
                />
                {l}
                <span className={cn('font-normal tabular-nums', on ? 'opacity-70' : 'opacity-60')}>
                  {counts ? counts[l].toLocaleString() : '–'}
                </span>
              </TooltipTrigger>
              <TooltipContent>
                {on ? 'Hide' : 'Show'} {l} lines · {i + 1}
              </TooltipContent>
            </Tooltip>
          )
        })}
      </fieldset>
      {direction && onDirection && (
        <IconToggle
          label={direction === 'bottom' ? 'Newest at bottom' : 'Newest at top'}
          onClick={() => onDirection(direction === 'bottom' ? 'top' : 'bottom')}
        >
          {direction === 'bottom' ? <ArrowDownToLineIcon /> : <ArrowUpToLineIcon />}
        </IconToggle>
      )}
      <IconToggle label={wrap ? 'Wrap long lines: on' : 'Wrap long lines'} pressed={wrap} onClick={() => onWrap(!wrap)}>
        <WrapTextIcon />
      </IconToggle>
    </div>
  )
}
