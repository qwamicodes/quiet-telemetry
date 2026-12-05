import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import { useNavigate } from '@tanstack/react-router'
import { ArrowUpRightIcon, CopyIcon, XIcon } from 'lucide-react'
import { type ReactNode, useEffect } from 'react'
import { ReleasePicture } from '@/components/changelog/release-picture'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent } from '@/components/ui/sheet'
import { compareVersions, UPDATE_COMMAND, useAbout, useLatestRelease } from '@/lib/about-api'
import { useSources } from '@/lib/api'
import {
  closeChangelog,
  markReleaseSeen,
  type ReleaseItem,
  type ReleaseNotes,
  railReleases,
  selectRelease,
  useChangelog,
  useSeenReleases,
} from '@/lib/releases'
import type { GuideTab } from '@/lib/search-params'
import { useSettings } from '@/lib/settings-api'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { OLD_FORMAT, RELEASE, useWhatsNew } from '@/lib/whats-new'

const PILL = 'inline-flex shrink-0 items-center rounded-full font-medium'

/** `you're on this`: the release this server runs. */
function OnThis({ big = false }: { big?: boolean }) {
  return (
    <span
      className={cn(PILL, 'gap-1 bg-ok-bg text-ok-ink', big ? 'h-5 px-2 text-xs' : 'h-[18px] px-[7px] text-[11px]')}
    >
      <span className="size-[5px] rounded-full bg-status-ok" />
      you're on this
    </span>
  )
}

/** Text with `code` spans in mono. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/).map((part, i) =>
        part.startsWith('`') && part.endsWith('`') ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed split of one string
          <code key={i} className="font-mono text-ink-2 text-xs">
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        ),
      )}
    </>
  )
}

function Item({ item, onGuide }: { item: ReleaseItem; onGuide: (t: GuideTab) => void }) {
  return (
    <li className="flex flex-col gap-1">
      <span className="font-medium text-body text-foreground leading-5">{item.title}</span>
      {item.fields && <span className="font-mono text-ink-2 text-xs leading-[18px]">{item.fields}</span>}
      {item.text && (
        <span className="text-muted-foreground text-ui leading-5">
          <Rich text={item.text} />
        </span>
      )}
      {item.guide && (
        <button
          type="button"
          onClick={() => onGuide(item.guide as GuideTab)}
          className="self-start pt-0.5 font-medium text-brand text-xs hover:underline"
        >
          Open in guide →
        </button>
      )}
    </li>
  )
}

function Section({ title, dot, items, children }: { title: string; dot: string; items: number; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className={cn('size-1.5 shrink-0 rounded-full', dot)} />
        <h3 className="font-semibold text-foreground text-ui">{title}</h3>
        <span className="font-mono text-faint text-xs">{items}</span>
      </div>
      <ul className="flex flex-col gap-3.5 pl-3.5">{children}</ul>
    </section>
  )
}

/** One release, read top to bottom: picture, changes to your logs, New, Improved, Fixed. */
function ReleaseBody({ r, running }: { r: ReleaseNotes; running: string | undefined }) {
  const navigate = useNavigate()
  const onGuide = (tab: GuideTab) => {
    closeChangelog()
    navigate({ to: '/guide', search: { tab } })
  }
  const newer = running != null && compareVersions(r.version, running) > 0
  return (
    <article aria-label={`v${r.version}`} className="flex flex-col gap-6">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn(PILL, 'h-[22px] bg-brand-tint px-[9px] font-mono text-brand text-xs')}>v{r.version}</span>
          {r.date && <span className="text-muted-foreground text-ui">{r.date}</span>}
          {running === r.version && <OnThis big />}
          {newer && <span className="font-medium text-brand text-xs">newer than yours</span>}
        </div>
        <h2 className="font-semibold text-[28px] text-foreground leading-[34px] tracking-tight">{r.title}</h2>
      </header>
      {r.picture && <ReleasePicture kind={r.picture} size="sheet" />}
      {r.logs && r.logs.length > 0 && (
        <section
          aria-label="Changes to your logs"
          className="flex flex-col gap-3.5 rounded-[11px] bg-warn-tint px-[18px] py-4"
        >
          <div className="flex items-center gap-2">
            <span className="size-1.5 shrink-0 rounded-full bg-status-warn" />
            <h3 className="font-semibold text-foreground text-ui">Changes to your logs</h3>
            <span className="text-warn-ink text-xs">affects code you already wrote</span>
          </div>
          <ul className="flex flex-col gap-3.5 pl-3.5">
            {r.logs.map((i) => (
              <Item key={i.title} item={i} onGuide={onGuide} />
            ))}
          </ul>
        </section>
      )}
      {r.new && r.new.length > 0 && (
        <Section title="New" dot="bg-status-ok" items={r.new.length}>
          {r.new.map((i) => (
            <Item key={i.title} item={i} onGuide={onGuide} />
          ))}
        </Section>
      )}
      {r.improved && r.improved.length > 0 && (
        <Section title="Improved" dot="bg-brand" items={r.improved.length}>
          {r.improved.map((i) => (
            <Item key={i.title} item={i} onGuide={onGuide} />
          ))}
        </Section>
      )}
      {r.fixed && r.fixed.length > 0 && (
        <Section title="Fixed" dot="bg-faint" items={r.fixed.length}>
          {r.fixed.map((i) => (
            <Item key={i.title} item={i} onGuide={onGuide} />
          ))}
        </Section>
      )}
      {r.bullets && r.bullets.length > 0 && (
        <Section title="In this release" dot="bg-brand" items={r.bullets.length}>
          {r.bullets.map((b) => (
            <Item key={b} item={{ title: b }} onGuide={onGuide} />
          ))}
        </Section>
      )}
    </article>
  )
}

function RailItem({
  r,
  selected,
  running,
  unseen,
}: {
  r: ReleaseNotes
  selected: boolean
  running: string | undefined
  unseen: boolean
}) {
  const newer = running != null && compareVersions(r.version, running) > 0
  const on = running === r.version
  return (
    <button
      type="button"
      aria-current={selected ? 'true' : undefined}
      onClick={() => selectRelease(r.version)}
      className={cn(
        'flex flex-col gap-1 rounded-[9px] p-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/35',
        selected ? 'bg-surface shadow-[0_1px_3px_rgb(17_18_20/8%)]' : 'hover:bg-canvas',
      )}
    >
      <span className="flex h-[18px] items-center gap-2">
        <span
          className={cn('flex-1 font-medium font-mono text-ui', selected || newer ? 'text-foreground' : 'text-ink-2')}
        >
          v{r.version}
        </span>
        {newer && <span className={cn(PILL, 'h-[18px] bg-brand-tint px-[7px] text-[11px] text-brand')}>newer</span>}
        {unseen && <span title="not opened yet" className="size-[7px] shrink-0 rounded-full bg-brand" />}
      </span>
      <span className="flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
        {[r.date, r.note].filter(Boolean).join(' · ')}
        {on && <OnThis />}
      </span>
    </button>
  )
}

/** Sources still writing the old log format, with the way to upgrade (from What's new). */
function OldFormatNote() {
  const navigate = useNavigate()
  const old = (useSources().data ?? []).filter((s) => s.format === 'v0.1.0')
  if (old.length === 0) return null
  const name = old[0].display_name ?? old[0].name
  return (
    <div role="status" className="mb-6 flex items-center gap-3 rounded-[11px] bg-warn-tint px-4 py-3">
      <span className="size-1.5 shrink-0 rounded-full bg-status-warn" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium text-[13px] text-foreground">
          {old.length === 1 ? '1 source still logs' : `${old.length} sources still log`} in the {OLD_FORMAT} format
        </span>
        <span className="truncate font-mono text-muted-foreground text-xs">
          {old.map((s) => s.display_name ?? s.name).join(' · ')}
        </span>
      </span>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          closeChangelog()
          navigate({ to: '/sources/$name/upgrade', params: { name: old[0].name } })
        }}
      >
        {old.length === 1 ? `Upgrade ${name}` : 'Upgrade a source'}
      </Button>
    </div>
  )
}

function copyCommand() {
  navigator.clipboard
    .writeText(UPDATE_COMMAND)
    .then(() => toast.success('Command copied', { description: 'Run it on the host that runs quiet.' }))
    .catch(() => toast.error('Could not copy'))
}

function Footer({ r, running }: { r: ReleaseNotes; running: string | undefined }) {
  const newer = running != null && compareVersions(r.version, running) > 0
  const github = (
    <Button
      variant="secondary"
      size="lg"
      className="rounded-[9px]"
      nativeButton={false}
      render={<a href={r.url} target="_blank" rel="noreferrer" />}
    >
      View on GitHub <ArrowUpRightIcon className="size-3" />
    </Button>
  )
  return (
    <div className="flex shrink-0 items-center gap-3 border-line border-t py-3 pr-4 pl-6">
      {newer ? (
        <>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-ui">
              <span className="font-semibold">Update on the host</span>
              <span className="text-muted-foreground"> · you're on v{running}</span>
            </span>
            <span className="truncate font-mono text-muted-foreground text-xs">{UPDATE_COMMAND}</span>
          </span>
          {github}
          <Button size="lg" className="rounded-[9px]" onClick={copyCommand}>
            <CopyIcon /> Copy command
          </Button>
        </>
      ) : (
        <>
          <span className="min-w-0 flex-1 text-muted-foreground text-ui">
            {running === r.version
              ? 'You run this release. Nothing to update here.'
              : running
                ? `An earlier release. You run v${running}.`
                : ''}
          </span>
          {github}
        </>
      )}
    </div>
  )
}

/**
 * Changelog view (soft · 04 organisms, states a–d): a wide right sheet with a
 * rail of releases and one release read top to bottom. Opens on the release
 * you run (Settings → About, What's new) or on the newest (the update card).
 */
export function ChangelogSheet() {
  const { open, selected } = useChangelog()
  const running = useAbout().data?.version
  const checkOn = useSettings().data?.general.check_updates ?? false
  const latest = useLatestRelease(checkOn).data
  const seen = useSeenReleases()
  const releases = railReleases(latest)
  const current =
    releases.find((r) => r.version === selected) ?? releases.find((r) => r.version === running) ?? releases[0]
  const whatsNew = useWhatsNew()
  const { active, markSeen } = whatsNew
  const unseenIds = whatsNew.unseen.map((c) => c.id).join(',')
  useEffect(() => {
    if (open && current) markReleaseSeen(current.version)
    // Reading the notes of the release you upgraded to clears its new / updated markers.
    if (open && current?.version === RELEASE && active && unseenIds) markSeen(unseenIds.split(','))
  }, [open, current, active, unseenIds, markSeen])

  return (
    <Sheet open={open} onOpenChange={(o) => !o && closeChangelog()}>
      <SheetContent width={880} aria-describedby={undefined} className="overflow-clip rounded-l-2xl bg-surface">
        <div className="flex h-[60px] shrink-0 items-center gap-3 pr-4 pl-6">
          <DialogPrimitive.Title className="font-semibold text-foreground text-lg">Changelog</DialogPrimitive.Title>
          {running && <span className="font-mono text-muted-foreground text-xs">running v{running}</span>}
          <span className="flex-1" />
          {/* Around 768px the rail becomes a version dropdown in the header. */}
          <Select value={current.version} onValueChange={(v) => v && selectRelease(v)}>
            <SelectTrigger aria-label="Release" className="h-8 w-36 rounded-[9px] bg-hover font-mono text-xs md:hidden">
              <SelectValue>{(v: string) => `v${v}`}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {releases.map((r) => (
                <SelectItem key={r.version} value={r.version}>
                  v{r.version}
                  {r.version === running ? " · you're on this" : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DialogPrimitive.Close
            render={<Button variant="ghost" size="icon" className="size-8 rounded-[9px]" aria-label="Close" />}
          >
            <XIcon className="text-muted-foreground" />
          </DialogPrimitive.Close>
        </div>
        <div className="flex min-h-0 flex-1 px-2">
          <nav
            aria-label="Releases"
            className="flex w-[216px] shrink-0 flex-col gap-0.5 self-start rounded-[11px] bg-hover p-1.5 max-md:hidden"
          >
            <span className="px-2.5 pt-2 pb-1.5 font-medium text-muted-foreground text-xs">Releases</span>
            {releases.map((r) => (
              <RailItem
                key={r.version}
                r={r}
                selected={r.version === current.version}
                running={running}
                unseen={!seen.includes(r.version) && r.version !== current.version}
              />
            ))}
          </nav>
          <div className="min-w-0 flex-1 overflow-y-auto px-10 pt-2 pb-8 max-md:px-4">
            {current.version === RELEASE && <OldFormatNote />}
            <ReleaseBody key={current.version} r={current} running={running} />
          </div>
        </div>
        <Footer r={current} running={running} />
      </SheetContent>
    </Sheet>
  )
}
