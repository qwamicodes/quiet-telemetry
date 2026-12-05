import { MonitorIcon, SmartphoneIcon } from 'lucide-react'
import { type FormEvent, type ReactNode, useState } from 'react'
import { PasswordChecklist, passwordRules } from '@/components/auth/password-checklist'
import { MIN_PASSWORD, PasswordInput } from '@/components/auth/password-input'
import { PageHeader } from '@/components/settings/kit'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { SessionInfo } from '@/gen'
import {
  useAuth,
  useChangePassword,
  useSessions,
  useSignOutOthers,
  useSignOutSession,
  useUpdateProfile,
} from '@/lib/auth-api'
import { fmtAgo, fmtDay } from '@/lib/format'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

const err = (e: unknown) => (e as Error).message

/** soft · 07.1: fields inside a white card are canvas shapes, 32 tall at radius 11. */
const FIELD = 'h-8 rounded-[11px] text-[13px]'

function Card({
  title,
  sub,
  aside,
  children,
}: {
  title: string
  sub?: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="flex flex-col gap-3.5 rounded-2xl bg-card p-5" aria-label={title}>
      <header className="flex items-end justify-between gap-4">
        <span className="flex flex-col gap-1">
          <h3 className="font-semibold text-[13px] leading-[18px]">{title}</h3>
          {sub && <span className="text-muted-foreground text-xs leading-[18px]">{sub}</span>}
        </span>
        {aside}
      </header>
      {children}
    </section>
  )
}

function Labeled({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <label htmlFor={id} className="font-medium text-xs leading-4">
        {label}
      </label>
      {children}
    </div>
  )
}

/** `Chrome · macOS` from a user agent, good enough to tell sessions apart. */
export function describeAgent(ua: string | null): { label: string; mobile: boolean } {
  if (!ua) return { label: 'Unknown browser', mobile: false }
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : /curl\//.test(ua)
            ? 'curl'
            : 'Browser'
  const os = /iPhone|iPad/.test(ua)
    ? 'iPhone'
    : /Android/.test(ua)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(ua)
        ? 'macOS'
        : /Windows/.test(ua)
          ? 'Windows'
          : /Linux/.test(ua)
            ? 'Linux'
            : null
  return { label: os ? `${browser} · ${os}` : browser, mobile: /iPhone|Android|Mobile/.test(ua) }
}

function Profile() {
  const user = useAuth().data?.user
  const update = useUpdateProfile()
  const [name, setName] = useState(user?.name ?? '')
  const [email, setEmail] = useState(user?.email ?? '')
  const [password, setPassword] = useState('')
  if (!user) return null
  const emailChanged = email.trim().toLowerCase() !== user.email
  const submit = (e: FormEvent) => {
    e.preventDefault()
    update.mutate(
      { name, email, password: emailChanged ? password : undefined },
      {
        onSuccess: () => {
          setPassword('')
          toast.success('Profile saved')
        },
        onError: (e) => toast.error('Could not save', { description: err(e) }),
      },
    )
  }
  return (
    <Card
      title="Profile"
      aside={
        <span className="inline-flex h-5 items-center rounded-full bg-track px-1.5 font-medium font-mono text-[11px] text-muted-foreground">
          {user.role}
        </span>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4" aria-label="Profile">
        <div className="flex items-end gap-3">
          <span
            aria-hidden
            className="flex size-14 shrink-0 items-center justify-center rounded-full bg-track font-mono font-semibold text-xl"
          >
            {(user.name || user.email).slice(0, 1).toUpperCase()}
          </span>
          <Labeled id="acc-name" label="Name">
            <Input id="acc-name" className={FIELD} value={name} onChange={(e) => setName(e.target.value)} required />
          </Labeled>
          <Labeled id="acc-email" label="Email">
            <Input
              id="acc-email"
              type="email"
              className={cn(FIELD, 'font-mono')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </Labeled>
        </div>
        {emailChanged && (
          <Labeled id="acc-email-password" label="Current password (to change your sign-in email)">
            <PasswordInput
              id="acc-email-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </Labeled>
        )}
        <div className="flex justify-end">
          <Button type="submit" variant="secondary" disabled={update.isPending}>
            Save profile
          </Button>
        </div>
      </form>
    </Card>
  )
}

function ChangePasswordCard() {
  const user = useAuth().data?.user
  const change = useChangePassword()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const rules = passwordRules(current, next, confirm)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!rules.ready) return
    change.mutate(
      { current, password: next },
      {
        onSuccess: () => {
          setCurrent('')
          setNext('')
          setConfirm('')
          toast.success('Password updated', {
            description: 'Other sessions stay signed in. Sign them out under Sessions.',
          })
        },
        onError: (e) => toast.error('Could not update the password', { description: err(e) }),
      },
    )
  }
  return (
    <Card
      title="Change password"
      sub="Signing in again isn’t needed. Other sessions stay signed in unless you sign them out below."
    >
      <form onSubmit={submit} className="flex flex-col gap-3.5" aria-label="Change password">
        {/* soft · password field, option 3: fields stack, the rules tick beside them. */}
        <div className="flex items-start gap-5 max-md:flex-col">
          <div className="flex w-[340px] shrink-0 flex-col gap-3 max-md:w-full">
            <Labeled id="pw-current" label="Current password">
              <PasswordInput
                id="pw-current"
                className={FIELD}
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                autoComplete="current-password"
                required
              />
            </Labeled>
            <Labeled id="pw-new" label="New password">
              <PasswordInput
                id="pw-new"
                className={FIELD}
                value={next}
                onChange={(e) => setNext(e.target.value)}
                autoComplete="new-password"
                minLength={MIN_PASSWORD}
                aria-invalid={rules.common === 'fail' || rules.different === 'fail'}
                required
              />
            </Labeled>
            <Labeled id="pw-confirm" label="Confirm new password">
              <PasswordInput
                id="pw-confirm"
                className={FIELD}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                autoComplete="new-password"
                aria-invalid={rules.match === 'fail'}
                required
              />
            </Labeled>
          </div>
          <div className="flex min-w-0 flex-1 pt-[22px] max-md:w-full max-md:pt-0">
            <PasswordChecklist rules={rules} length={next.length} />
          </div>
        </div>
        <div className="flex items-center justify-between">
          <span className="font-mono text-[11px] text-muted-foreground">
            {user ? `last changed ${fmtDay(user.password_changed)} · argon2id` : ''}
          </span>
          <Button type="submit" disabled={change.isPending || !rules.ready}>
            Update password
          </Button>
        </div>
      </form>
    </Card>
  )
}

function SessionRow({ s }: { s: SessionInfo }) {
  const signOut = useSignOutSession()
  const { label, mobile } = describeAgent(s.user_agent)
  return (
    <li className="flex h-11 items-center gap-3 rounded-[10px] px-1" aria-label={s.current ? 'This browser' : label}>
      <span className="text-muted-foreground [&_svg]:size-3.5">{mobile ? <SmartphoneIcon /> : <MonitorIcon />}</span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium text-[13px] leading-[18px]">{s.current ? 'This browser' : label}</span>
        <span className="truncate font-mono text-[11px] text-muted-foreground">
          {[s.current ? label : null, s.ip].filter(Boolean).join(' · ')}
        </span>
      </div>
      <span className="w-24 text-right font-mono text-muted-foreground text-xs">
        {s.current ? 'now' : fmtAgo(s.last_seen)}
      </span>
      {s.current ? (
        <span className="flex w-[88px] justify-end">
          <span className="inline-flex h-[18px] items-center rounded-full bg-status-ok/14 px-1.5 font-medium font-mono text-[11px] text-status-ok">
            current
          </span>
        </span>
      ) : (
        <Button
          variant="ghost"
          size="xs"
          className="ml-auto"
          disabled={signOut.isPending}
          onClick={() =>
            signOut.mutate(s.id, {
              onSuccess: () => toast.success('Session signed out'),
              onError: (e) => toast.error('Could not sign it out', { description: err(e) }),
            })
          }
        >
          Sign out
        </Button>
      )}
    </li>
  )
}

function Sessions() {
  const { data: sessions } = useSessions()
  const others = useSignOutOthers()
  const count = sessions?.filter((s) => !s.current).length ?? 0
  return (
    <Card
      title="Sessions"
      aside={
        <Button
          variant="secondary"
          size="xs"
          disabled={count === 0 || others.isPending}
          onClick={() =>
            others.mutate(undefined, {
              onSuccess: (r) =>
                toast.success(`Signed out ${r.signed_out} other session${r.signed_out === 1 ? '' : 's'}`),
              onError: (e) => toast.error('Could not sign out', { description: err(e) }),
            })
          }
        >
          Sign out everywhere else
        </Button>
      }
    >
      <ul aria-label="Signed-in sessions">
        {sessions?.map((s) => (
          <SessionRow key={s.id} s={s} />
        ))}
      </ul>
    </Card>
  )
}

/** Settings → Account: profile, password, signed-in sessions. */
export function Account() {
  const auth = useAuth().data
  return (
    <section className="flex max-w-190 flex-col gap-5" aria-label="Account">
      <PageHeader title="Account" sub="Your profile and password on this quiet instance." />
      {auth?.auth === 'off' ? (
        <p className="rounded-2xl bg-hover p-4 text-muted-foreground text-sm">
          Sign-in is off on this server (<code className="font-mono">QUIET_AUTH=off</code>, local development only), so
          there are no accounts. Restart without it to use accounts.
        </p>
      ) : (
        <>
          <Profile />
          <ChangePasswordCard />
          <Sessions />
        </>
      )}
    </section>
  )
}
