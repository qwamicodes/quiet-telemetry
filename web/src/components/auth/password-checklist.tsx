import { CheckIcon, XIcon } from 'lucide-react'
import { MIN_PASSWORD } from '@/components/auth/password-input'
import { cn } from '@/lib/utils'

/** A short list of passwords people reach for first; anything on it, or close to it, fails. */
const COMMON = [
  'password',
  'passw0rd',
  'qwerty',
  'letmein',
  'welcome',
  'admin',
  'iloveyou',
  'monkey',
  'dragon',
  'football',
  'baseball',
  'sunshine',
  'princess',
  'abc123',
  'changeme',
  'quiet',
]

/** True for well-known and patterned passwords: `password123…`, `aaaaaaaaaaaa`, `123456789012`. */
export function isCommonPassword(p: string): boolean {
  const s = p.toLowerCase()
  if (!s) return false
  if (/^(.)\1+$/.test(s)) return true
  if (/^(0123456789|1234567890|9876543210)+\d*$/.test(s)) return true
  return COMMON.some((w) => s.replace(/[\d!@#$%^&*._-]+$/, '') === w || s.startsWith(`${w}123`))
}

type State = 'ok' | 'todo' | 'fail' | 'idle'

export interface PasswordRules {
  long: State
  common: State
  different: State
  match: State
  /** Every rule met: the form can be sent. */
  ready: boolean
  /** Rules still to meet. */
  left: number
}

export function passwordRules(current: string, next: string, confirm: string): PasswordRules {
  const long: State = !next ? 'idle' : next.length >= MIN_PASSWORD ? 'ok' : 'todo'
  const common: State = !next ? 'idle' : isCommonPassword(next) ? 'fail' : 'ok'
  const different: State = !next || !current ? 'idle' : next === current ? 'fail' : 'ok'
  const match: State = !confirm ? 'idle' : confirm === next ? 'ok' : next.startsWith(confirm) ? 'todo' : 'fail'
  const all = [long, common, different, match]
  return {
    long,
    common,
    different,
    match,
    ready: all.every((s) => s === 'ok'),
    left: all.filter((s) => s !== 'ok').length,
  }
}

function Mark({ state }: { state: State }) {
  if (state === 'ok')
    return (
      <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-status-ok text-white">
        <CheckIcon className="size-2.5" strokeWidth={3.5} />
      </span>
    )
  if (state === 'fail')
    return (
      <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-status-err text-white">
        <XIcon className="size-2.5" strokeWidth={3.5} />
      </span>
    )
  return (
    <span
      className={cn('size-4 shrink-0 rounded-full border-2', state === 'todo' ? 'border-status-warn' : 'border-track')}
    />
  )
}

function Rule({ state, children, note }: { state: State; children: string; note?: string }) {
  return (
    <li className="flex items-center gap-2" data-state={state}>
      <Mark state={state} />
      <span
        className={cn(
          'text-[13px] leading-[18px]',
          state === 'fail' ? 'text-err-ink' : state === 'idle' ? 'text-muted-foreground' : 'text-foreground',
        )}
      >
        {children}
        {note && <span className="text-warn-ink"> · {note}</span>}
      </span>
    </li>
  )
}

/**
 * soft · 03 molecules → password field, option 3 (checklist): the rules tick
 * as you type, with what is left instead of a score. The server enforces the
 * length; the rest is checked here before the form is sent.
 */
export function PasswordChecklist({ rules, length }: { rules: PasswordRules; length: number }) {
  const started = [rules.long, rules.common, rules.different, rules.match].some((s) => s !== 'idle')
  const more = MIN_PASSWORD - length
  return (
    <section aria-label="Password rules" className="flex min-w-0 flex-1 flex-col gap-2.5 rounded-[11px] bg-hover p-3.5">
      <span className="font-medium text-muted-foreground text-xs">
        {!started || rules.ready ? 'Your new password' : `${rules.left} left`}
      </span>
      <ul className="flex flex-col gap-2.5">
        <Rule state={rules.long} note={rules.long === 'todo' ? `${more} more` : undefined}>
          {`${MIN_PASSWORD} or more characters`}
        </Rule>
        <Rule state={rules.common}>Not a common password</Rule>
        <Rule state={rules.different}>Different from your current one</Rule>
        <Rule state={rules.match}>Both new fields match</Rule>
      </ul>
    </section>
  )
}
