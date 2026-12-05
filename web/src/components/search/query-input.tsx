import { SearchIcon, XIcon } from 'lucide-react'
import type { Ref } from 'react'
import { cn } from '@/lib/utils'

/** One chip per `key:value` filter, then free text. Enter searches. */
export function QueryInput({
  chips,
  text,
  onText,
  onRemoveChip,
  onSubmit,
  inputRef,
}: {
  chips: string[]
  text: string
  onText: (t: string) => void
  onRemoveChip: (chip: string) => void
  onSubmit: () => void
  inputRef?: Ref<HTMLInputElement>
}) {
  return (
    // soft · search input (05.1): a white field at radius 11; focus rings it in brand.
    <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[11px] bg-surface px-2.5 focus-within:ring-2 focus-within:ring-brand/35 max-md:order-first max-md:basis-full">
      <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
      {chips.map((c) => {
        const neg = c.startsWith('-')
        const [k, ...v] = c.replace(/^-/, '').split(':')
        return (
          <span
            key={c}
            className={cn(
              'flex h-[22px] shrink-0 items-center gap-0.5 rounded-full pr-1 pl-1.5 font-mono text-small',
              neg ? 'bg-err-bg' : 'bg-canvas',
            )}
          >
            <span className={neg ? 'text-err-ink' : 'text-syntax-key'}>
              {neg ? '-' : ''}
              {k}
            </span>
            <span className="text-muted-foreground">:</span>
            <span>{v.join(':')}</span>
            <button
              type="button"
              aria-label={`Remove ${c}`}
              onClick={() => onRemoveChip(c)}
              className="pl-1 text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3" />
            </button>
          </span>
        )
      })}
      <input
        ref={inputRef}
        aria-label="Search"
        placeholder={
          chips.length ? '' : 'Search stored events: words, "phrases", flow:… job_id:… level:… or any captured field'
        }
        className="h-full min-w-24 flex-1 bg-transparent font-mono text-[13px] outline-none placeholder:font-sans placeholder:text-muted-foreground"
        value={text}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onSubmit()
          // Backspace on empty input removes the last chip.
          if (e.key === 'Backspace' && !text && chips.length) onRemoveChip(chips[chips.length - 1])
        }}
      />
      <span className="hidden shrink-0 font-mono text-[11px] text-muted-foreground xl:inline">
        flow · job_id · level · captured fields
      </span>
    </div>
  )
}
