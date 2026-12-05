import { CheckIcon, PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { CopyButton } from '@/components/copy-button'
import { PageHeader } from '@/components/settings/kit'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import type { CreatedIngestToken, IngestToken } from '@/gen'
import { isOwner, useMe } from '@/lib/auth-api'
import { fmtAgo, fmtDay } from '@/lib/format'
import { toast } from '@/lib/toast'
import { useCreateToken, useRestoreToken, useRevokeToken, useTokens } from '@/lib/tokens-api'
import { cn } from '@/lib/utils'

/** soft · 07.27: each scope is a canvas row; the picked one is brand-tinted with a ring. */
const SCOPE = 'flex h-9 cursor-pointer items-center gap-2.5 rounded-[11px] bg-canvas px-3 text-[13px]'
const SCOPE_ON = 'bg-brand-tint shadow-[0_0_0_2px_rgb(79_85_224/35%)]'

function CreateDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onCreated: (c: CreatedIngestToken) => void
}) {
  const create = useCreateToken()
  const [name, setName] = useState('')
  const [scope, setScope] = useState<'any' | 'one'>('any')
  const [source, setSource] = useState('')
  const valid = name.trim() && (scope === 'any' || source.trim())
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!valid) return
    try {
      const c = await create.mutateAsync({
        name: name.trim(),
        source: scope === 'one' ? source.trim() : undefined,
      })
      onCreated(c)
      onOpenChange(false)
      setName('')
      setSource('')
      setScope('any')
    } catch (err) {
      toast.error('Could not create the token', { description: (err as Error).message })
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Create ingest token</DialogTitle>
            <DialogDescription>Send-only: it can push lines, nothing else. You see it once.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="token-name" className="font-medium text-xs">
              Name
            </label>
            <Input
              id="token-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="vector · edge-1"
              aria-label="Token name"
              className="h-9 rounded-[11px]"
              maxLength={80}
              autoFocus
            />
          </div>
          <div className="flex flex-col gap-2">
            <span className="font-medium text-xs">Scope</span>
            <RadioGroup value={scope} onValueChange={(v) => setScope(v as 'any' | 'one')} className="gap-2">
              {/* biome-ignore lint/a11y/noLabelWithoutControl: the Base UI radio inside is the control */}
              <label className={cn(SCOPE, scope === 'any' && SCOPE_ON)}>
                <RadioGroupItem value="any" aria-label="All sources" />
                <span>
                  <span className="font-semibold">All sources</span>{' '}
                  <span className="text-muted-foreground">· the shipper names each source</span>
                </span>
              </label>
              {/* biome-ignore lint/a11y/noLabelWithoutControl: the Base UI radio inside is the control */}
              <label className={cn(SCOPE, scope === 'one' && SCOPE_ON)}>
                <RadioGroupItem value="one" aria-label="One source" />
                <span>
                  <span className="font-semibold">One source</span>{' '}
                  <span className="text-muted-foreground">· every line lands there</span>
                </span>
              </label>
            </RadioGroup>
            {scope === 'one' && (
              <Input
                value={source}
                onChange={(e) => setSource(e.target.value)}
                placeholder="cron-runner"
                aria-label="Source name"
                className="h-9 rounded-[11px] font-mono"
                maxLength={128}
              />
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || create.isPending}>
              {create.isPending ? 'Creating…' : 'Create token'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function RevokeDialog({ token, onOpenChange }: { token: IngestToken | null; onOpenChange: (o: boolean) => void }) {
  const revoke = useRevokeToken()
  const restore = useRestoreToken()
  const undo = (t: IngestToken) =>
    restore.mutate(t.id, {
      onSuccess: () => toast.success('Token restored', { description: `${t.name} can send lines again.` }),
      onError: (err) => toast.error('Could not undo', { description: (err as Error).message }),
    })
  const confirm = async () => {
    if (!token) return
    const t = token
    try {
      await revoke.mutateAsync(t.id)
      // Board 08.3: the error toast carries Undo (the server allows it for a minute).
      toast.error('Token revoked', {
        description: `${t.name} can no longer send lines.`,
        duration: 15_000,
        button: { title: 'Undo', onClick: () => undo(t) },
      })
      onOpenChange(false)
    } catch (err) {
      toast.error('Could not revoke the token', { description: (err as Error).message })
    }
  }
  return (
    <Dialog open={token != null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Revoke “{token?.name}”?</DialogTitle>
          <DialogDescription>
            Anything sending with {token?.preview} gets 401 from its next request. Lines already received stay. You can
            undo it for a minute; after that, create a new token instead.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Keep it
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={revoke.isPending}>
            Revoke token
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** Settings → Ingest tokens: create (secret shown once), list, revoke. */
export function IngestTokens() {
  const { data: tokens, isPending, error } = useTokens()
  const owner = isOwner(useMe())
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<CreatedIngestToken | null>(null)
  const [revoking, setRevoking] = useState<IngestToken | null>(null)
  return (
    <section className="flex max-w-190 flex-col gap-5" aria-label="Ingest tokens">
      <PageHeader
        title="Ingest tokens"
        sub="Vector, Fluent Bit, OTLP over HTTP and NDJSON pushes authenticate with these. Docker needs none."
        aside={
          owner ? (
            <Button onClick={() => setCreating(true)}>
              <PlusIcon /> Create token
            </Button>
          ) : (
            <span className="inline-flex h-[18px] items-center rounded-full bg-track px-1.5 font-medium font-mono text-[11px] text-muted-foreground">
              owners manage tokens
            </span>
          )
        }
      />

      {created && (
        <div className="flex flex-col gap-2.5 rounded-2xl bg-ok-tint p-3.5" role="status">
          <div className="flex items-center gap-2">
            <CheckIcon className="size-3.5 text-status-ok" />
            <span className="font-semibold text-[13px]">Token “{created.token.name}” created</span>
            <span className="text-muted-foreground text-xs">· copy it now, it won't be shown again</span>
          </div>
          <div className="flex h-9 items-center gap-2 rounded-[11px] bg-surface pr-1 pl-3">
            <code className="flex-1 truncate font-mono text-[13px]" data-testid="new-secret">
              {created.secret}
            </code>
            <CopyButton text={created.secret} what="Token" variant="default" />
          </div>
        </div>
      )}

      <table className="w-full border-separate border-spacing-0 rounded-2xl bg-card text-left">
        <thead className="font-medium font-mono text-[11px] text-muted-foreground">
          <tr className="h-9 [&>th]:font-medium">
            <th className="px-3">Name</th>
            <th>Token</th>
            <th>Scope</th>
            <th>Created</th>
            <th>Last used</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {tokens?.map((t) => (
            <tr
              key={t.id}
              className={cn(
                'h-[33px] text-[13px] [&:hover>td]:bg-row-hover [&>td:first-child]:rounded-l-[10px] [&>td:last-child]:rounded-r-[10px]',
                t.revoked && 'text-muted-foreground opacity-70',
              )}
            >
              <td className="px-3 font-medium">{t.name}</td>
              <td className="font-mono text-muted-foreground text-xs">{t.preview}</td>
              <td>
                <span className="inline-flex h-[18px] items-center rounded-full bg-track px-1.5 font-medium font-mono text-[11px] text-muted-foreground">
                  {t.source ?? 'all sources'}
                </span>
              </td>
              <td className="font-mono text-muted-foreground text-xs">{fmtDay(t.created)}</td>
              <td className="font-mono text-muted-foreground text-xs">{t.last_used ? fmtAgo(t.last_used) : 'never'}</td>
              <td className="pr-3 text-right">
                {t.revoked ? (
                  <span className="inline-flex h-[18px] items-center rounded-full bg-err-bg px-1.5 font-medium font-mono text-[11px] text-err-ink">
                    revoked
                  </span>
                ) : owner ? (
                  <Button size="xs" variant="ghost" onClick={() => setRevoking(t)} aria-label={`Revoke ${t.name}`}>
                    Revoke
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
          {tokens?.length === 0 && (
            <tr>
              <td colSpan={6} className="px-4 py-6 text-muted-foreground text-xs">
                No tokens yet. Create one, or connect a source and quiet makes one for you.
              </td>
            </tr>
          )}
          {isPending && (
            <tr>
              <td colSpan={6} className="px-4 py-6 text-muted-foreground text-xs">
                Loading…
              </td>
            </tr>
          )}
          {error && (
            <tr>
              <td colSpan={6} className="px-4 py-6 text-destructive text-xs">
                {error.message}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="text-muted-foreground text-xs">
        Tokens only allow sending lines. They can't read logs or change settings. Revoking takes effect on the next
        request.
      </p>

      <CreateDialog open={creating} onOpenChange={setCreating} onCreated={setCreated} />
      <RevokeDialog token={revoking} onOpenChange={(o) => !o && setRevoking(null)} />
    </section>
  )
}
