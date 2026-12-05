import { XIcon } from 'lucide-react'
import { ReleasePicture } from '@/components/changelog/release-picture'
import { compareVersions, UPDATE_COMMAND, useAbout, useLatestRelease } from '@/lib/about-api'
import { bare, dismissUpdate, openChangelog, railReleases, useDismissedUpdates } from '@/lib/releases'
import { useSettings } from '@/lib/settings-api'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

/**
 * Sidebar update card (soft · 03 molecules → Update available, variant E):
 * the newest release led by its picture, "What's new →" into the changelog,
 * and the host command. Shown only when Settings → About → Check for updates
 * found a newer release; it stays until you update or dismiss it. Two or more
 * releases behind, the cards behind it peek.
 */
export function UpdateCard() {
  const running = useAbout().data?.version
  const checkOn = useSettings().data?.general.check_updates ?? false
  const latest = useLatestRelease(checkOn).data
  const dismissed = useDismissedUpdates()
  if (!running || !latest || compareVersions(latest.tag_name, running) <= 0) return null
  const version = bare(latest.tag_name)
  if (dismissed.includes(version)) return null
  const releases = railReleases(latest)
  const notes = releases.find((r) => r.version === version)
  // Releases between yours and the newest, newest last: "v0.1.4 and v0.2.0".
  const behind = releases
    .filter((r) => compareVersions(r.version, running) > 0)
    .map((r) => `v${r.version}`)
    .reverse()
  const many = behind.length > 1
  const copy = () =>
    navigator.clipboard
      .writeText(UPDATE_COMMAND)
      .then(() => toast.success('Command copied', { description: 'Run it on the host that runs quiet.' }))
      .catch(() => toast.error('Could not copy'))

  return (
    <div className={cn('relative mx-2 shrink-0', many ? 'pb-4' : 'pb-2.5')}>
      {many && (
        <span aria-hidden className="absolute inset-0">
          <span className="absolute inset-x-2.5 top-2.5 bottom-2 z-1 rounded-2xl bg-hover shadow-[0_3px_10px_rgb(17_18_20/10%),0_0_0_1px_rgb(17_18_20/6%)]" />
          <span className="absolute inset-x-[22px] top-5 bottom-0 z-0 rounded-2xl bg-canvas shadow-[0_3px_8px_rgb(17_18_20/8%),0_0_0_1px_rgb(17_18_20/6%)]" />
        </span>
      )}
      <section
        aria-label={`Update available · v${version}`}
        className="group/card relative z-2 flex flex-col gap-2 rounded-2xl bg-surface px-1.5 pt-1.5 pb-3 shadow-[0_8px_24px_rgb(17_18_20/11%)]"
      >
        {notes?.picture && (
          <button
            type="button"
            aria-label={`What's new in v${version}`}
            onClick={() => openChangelog(version)}
            className="block rounded-[12px] outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
          >
            <ReleasePicture kind={notes.picture} size="card" />
          </button>
        )}
        <button
          type="button"
          aria-label="Dismiss update"
          title="Dismiss · Settings › About still shows it"
          onClick={() => dismissUpdate(version)}
          className={cn(
            'absolute flex size-6 items-center justify-center rounded-full bg-white text-ink-2 opacity-0 shadow-[0_6px_20px_rgb(17_18_20/8%)] outline-none transition-opacity focus-visible:opacity-100 group-hover/card:opacity-100 dark:bg-sunken',
            notes?.picture ? 'top-3.5 right-3.5' : 'top-2 right-2',
          )}
        >
          <XIcon className="size-2.5" strokeWidth={2.5} />
        </button>
        <div className={cn('flex h-[22px] shrink-0 items-center gap-2 px-2', notes?.picture ? 'pt-1' : 'pt-1.5')}>
          <span className="flex h-5 items-center rounded-full bg-brand-tint px-2 font-medium font-mono text-[11px] text-brand">
            v{version}
          </span>
          <span className="flex-1 text-muted-foreground text-xs">
            {many ? `${behind.length} releases behind` : notes?.date.replace(/ \d{4}$/, '')}
          </span>
        </div>
        <p className="px-2 font-medium text-[13px] text-foreground leading-[18px]">{notes?.title}</p>
        <button
          type="button"
          onClick={() => openChangelog(version)}
          className="self-start px-2 text-left font-medium text-brand text-xs outline-none hover:underline focus-visible:underline"
        >
          {many ? `What's new in ${behind.slice(0, -1).join(', ')} and ${behind.at(-1)} →` : "What's new →"}
        </button>
        <p className="px-2 pt-0.5 text-muted-foreground text-xs">
          Update on the host ·{' '}
          <button type="button" onClick={copy} className="font-medium text-foreground hover:underline">
            Copy command
          </button>
        </p>
      </section>
    </div>
  )
}
