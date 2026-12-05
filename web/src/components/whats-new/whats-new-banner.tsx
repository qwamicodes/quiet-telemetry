import { useNavigate } from '@tanstack/react-router'
import { XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useSources } from '@/lib/api'
import { openChangelog } from '@/lib/releases'
import { cn } from '@/lib/utils'
import { OLD_FORMAT, RELEASE, useWhatsNew } from '@/lib/whats-new'

/**
 * The one-time banner after an upgrade (v0.1.1-00.1): logs already sent keep
 * working, how many sources still write the old format, and the way in.
 * It sits on the Guide overview, where the sidebar's `updated` marker leads;
 * × hides it for good (per account).
 */
export function WhatsNewBanner({ className }: { className?: string }) {
  const w = useWhatsNew()
  const navigate = useNavigate()
  const old = (useSources().data ?? []).filter((s) => s.format === 'v0.1.0')
  if (!w.showBanner) return null
  return (
    <section
      aria-label="What's new"
      className={cn(
        // soft: a brand-tinted card at radius 16, no rail.
        'flex shrink-0 items-center gap-4 rounded-2xl bg-brand-tint px-4 py-3.5',
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-medium text-foreground text-sm leading-5">
          quiet is now v{RELEASE} · flows, search and sources in the soft look
        </span>
        <span className="text-[13px] text-muted-foreground leading-4.5">
          Nothing changes in the logs you send. The changelog now lives in the app, and a card in the sidebar says when
          a newer release is out.
          {old.length > 0 &&
            ` ${old.length === 1 ? '1 source still uses' : `${old.length} sources still use`} the ${OLD_FORMAT} format.`}
        </span>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={() =>
          old.length > 0
            ? navigate({ to: '/sources/$name/upgrade', params: { name: old[0].name } })
            : navigate({ to: '/guide', search: { tab: 'verify' } })
        }
      >
        Check my sources
      </Button>
      <Button size="sm" onClick={() => openChangelog(RELEASE)}>
        What changed
      </Button>
      <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={w.dismissBanner}>
        <XIcon />
      </Button>
    </section>
  )
}
