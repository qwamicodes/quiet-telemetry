import { CheckIcon, CopyIcon } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { copyInstallCommand } from '@/lib/skill'
import { cn } from '@/lib/utils'

/** ⌘⇧C, as on the Copy install command buttons. */
export function InstallKeys() {
  return (
    <span className="ml-1 flex gap-0.5" aria-hidden>
      <Kbd>⌘</Kbd>
      <Kbd>⇧</Kbd>
      <Kbd>C</Kbd>
    </span>
  )
}

/** Copy install command ⌘⇧C (boards v0.1.2-11.x); a green "Copied" for a moment. */
export function CopyInstallButton({ size }: { size?: 'sm' }) {
  const [done, setDone] = useState(false)
  return (
    <Button
      type="button"
      size={size}
      variant={done ? 'outline' : 'default'}
      className={cn(done && 'border-status-ok/60 text-status-ok')}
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
}: {
  sign?: string
  children: ReactNode
  className?: string
}) {
  return (
    <code
      className={cn(
        'flex h-8 max-w-full items-center gap-2 self-start overflow-x-auto border bg-code pr-3.5 pl-2.5 font-mono text-[11px] leading-3.5',
        className,
      )}
    >
      <span className="text-muted-foreground" aria-hidden>
        {sign}
      </span>
      <span className="whitespace-pre">{children}</span>
    </code>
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
        'inline-flex h-[18px] shrink-0 items-center px-1.5 font-mono text-[11px] leading-3',
        tone === 'ok' && 'bg-status-ok/15 text-status-ok',
        tone === 'warn' && 'bg-level-warn-muted text-level-warn',
        tone === 'err' && 'bg-level-error-muted text-level-error',
        tone === 'brand' && 'bg-level-info-muted text-brand',
        tone === 'muted' && 'border text-muted-foreground',
        className,
      )}
    >
      {children}
    </span>
  )
}

/** A dark code block. */
export function Code({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <pre
      className={cn(
        'overflow-x-auto whitespace-pre border bg-code px-3 py-2.5 font-mono text-[12px] leading-[19px]',
        className,
      )}
    >
      {children}
    </pre>
  )
}
