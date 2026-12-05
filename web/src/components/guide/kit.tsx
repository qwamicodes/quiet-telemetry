import { CheckIcon, CopyIcon } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { copyInstallCommand } from '@/lib/skill'
import { cn } from '@/lib/utils'

/** ⌘⇧C, as on the Copy install command buttons. */
export function InstallKeys() {
  return (
    <span className="ml-0.5 flex gap-0.5" aria-hidden>
      {['⌘', '⇧', 'C'].map((k) => (
        <Kbd
          key={k}
          className="h-[18px] min-w-[18px] rounded-[6px] bg-white/14 px-1 font-mono text-[11px] text-primary-foreground dark:bg-black/14"
        >
          {k}
        </Kbd>
      ))}
    </span>
  )
}

/** Copy install command ⌘⇧C (boards v0.1.2-11.x); a green "Copied" for a moment. */
export function CopyInstallButton({ size }: { size?: 'sm' }) {
  const [done, setDone] = useState(false)
  return (
    <Button
      type="button"
      size={size ?? 'lg'}
      variant={done ? 'outline' : 'default'}
      className={cn(size !== 'sm' && 'h-8 text-xs', !done && 'pr-1.5', done && 'text-ok-ink')}
      onClick={async () => {
        if (await copyInstallCommand()) {
          setDone(true)
          setTimeout(() => setDone(false), 1500)
        }
      }}
    >
      {done ? <CheckIcon /> : <CopyIcon />}
      {done ? 'Copied' : 'Copy install command'}
      {!done && <InstallKeys />}
    </Button>
  )
}

/** One shell line: a muted prompt sign, then the command. */
export function Command({
  sign = '$',
  children,
  className,
  copy,
}: {
  sign?: string
  children: ReactNode
  className?: string
  /** Text for a white Copy pill at the right (11.2). */
  copy?: string
}) {
  return (
    <div
      className={cn(
        // soft · 11.1: a 36px grey well at radius 11, no rule.
        'flex h-9 max-w-full items-center gap-2 self-start rounded-[11px] bg-hover pl-3 font-mono text-[11px] leading-3.5',
        copy ? 'pr-1.5' : 'pr-3',
        className,
      )}
    >
      <span className="text-muted-foreground" aria-hidden>
        {sign}
      </span>
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-pre">{children}</code>
      {copy && <CopyButton text={copy} what="Command" variant="outline" />}
    </div>
  )
}

/** A small tag: `16 phases`, `ready`, `pass`. */
export function Tag({
  tone = 'muted',
  children,
  className,
}: {
  tone?: 'ok' | 'warn' | 'err' | 'brand' | 'muted'
  children: ReactNode
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center rounded-full px-1.5 font-medium font-mono text-[11px] leading-3',
        tone === 'ok' && 'bg-ok-bg text-ok-ink',
        tone === 'warn' && 'bg-warn-bg text-warn-ink',
        tone === 'err' && 'bg-err-bg text-err-ink',
        tone === 'brand' && 'bg-brand-tint text-brand',
        tone === 'muted' && 'bg-track text-muted-foreground',
        className,
      )}
    >
      {children}
    </span>
  )
}

/** A code block: a grey well at radius 11. */
export function Code({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <pre
      className={cn(
        'overflow-x-auto whitespace-pre rounded-[11px] bg-hover px-3 py-2.5 font-mono text-[12px] leading-[19px]',
        className,
      )}
    >
      {children}
    </pre>
  )
}
