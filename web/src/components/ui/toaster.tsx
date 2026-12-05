import {
  CheckIcon,
  CircleAlertIcon,
  ExternalLinkIcon,
  InfoIcon,
  Loader2Icon,
  TriangleAlertIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Kbd } from '@/components/ui/kbd'
import { type ToastItem, type ToastType, toast, toastStore } from '@/lib/toast'
import { cn } from '@/lib/utils'

const ICON: Record<ToastType, React.ReactNode> = {
  success: <CheckIcon className="text-ok-ink" />,
  error: <CircleAlertIcon className="text-err-ink" />,
  warning: <TriangleAlertIcon className="text-warn-ink" />,
  info: <InfoIcon className="text-brand" />,
  loading: <Loader2Icon className="animate-spin text-muted-foreground" />,
}

/** soft · toast: the icon sits in a 24px tinted circle. */
const TINT: Record<ToastType, string> = {
  success: 'bg-ok-bg',
  error: 'bg-err-bg',
  warning: 'bg-warn-bg',
  info: 'bg-brand-tint',
  loading: 'bg-canvas',
}

/** "Undo ⌘Z" → "Undo" + ⌘ Z keycaps. */
function ButtonLabel({ title }: { title: string }) {
  const m = /^(.*?)\s+((?:[⌘⇧⌥]\s?)+[A-Z])$/.exec(title)
  if (!m) return <>{title}</>
  return (
    <>
      {m[1]}
      <span className="flex gap-0.5">
        {[...m[2].replace(/\s/g, '')].map((k) => (
          <Kbd key={k} className="h-[18px] min-w-[18px] bg-track px-1 text-[11px] text-muted-foreground">
            {k}
          </Kbd>
        ))}
      </span>
    </>
  )
}

/** One toast. The countdown and progress bar pause while hovered (03.19). */
function Toast({ t }: { t: ToastItem }) {
  const total = t.duration ?? null
  const [left, setLeft] = useState(total ?? 0)
  const [hover, setHover] = useState(false)
  const last = useRef(Date.now())
  useEffect(() => {
    if (total == null) return
    last.current = Date.now()
    const iv = setInterval(() => {
      const now = Date.now()
      const dt = now - last.current
      last.current = now
      if (hover) return
      setLeft((l) => {
        const n = l - dt
        if (n <= 0) toast.dismiss(t.id)
        return Math.max(0, n)
      })
    }, 100)
    return () => clearInterval(iv)
  }, [total, hover, t.id])
  // The countdown shows only on toasts with an action (Undo has a deadline).
  const countdown = total != null && t.button
  const action = t.button || t.link
  return (
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      // soft · toast: white, radius 16, the float shadow; with an action it is the 440 "sileo" toast (03.17).
      className={cn(
        'pointer-events-auto relative overflow-hidden rounded-2xl bg-popover text-popover-foreground shadow-float',
        action ? 'w-[440px]' : 'w-[360px]',
      )}
    >
      <div className={cn('flex items-start', action ? 'gap-2.5 px-3 pt-3 pb-2.5' : 'gap-2.5 p-3')}>
        {t.icon ? (
          // A custom icon stands on its own, in the ok tone (03.17 eye-off).
          <span className="flex shrink-0 pt-0.5 text-status-ok [&_svg]:size-3.5">{t.icon}</span>
        ) : !action ? (
          // soft · 08.3: a plain toast shows its 14px icon bare.
          <span className="flex shrink-0 pt-0.5 [&_svg]:size-3.5">{ICON[t.type]}</span>
        ) : (
          <span
            className={cn('flex size-6 shrink-0 items-center justify-center rounded-full [&_svg]:size-3', TINT[t.type])}
          >
            {ICON[t.type]}
          </span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-[3px] pt-px">
          <p className="font-semibold text-foreground text-ui leading-[18px]">{t.title}</p>
          {t.description && (
            <div
              className={cn('text-muted-foreground', action ? 'font-mono text-[11px] leading-[14px]' : 'text-small')}
            >
              {t.description}
            </div>
          )}
        </div>
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => toast.dismiss(t.id)}
          className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
        >
          <XIcon />
        </button>
      </div>
      {action && (
        <div className="flex items-center gap-1.5 pr-3 pb-3 pl-9">
          {t.button && (
            <button
              type="button"
              onClick={() => {
                t.button?.onClick()
                toast.dismiss(t.id)
              }}
              className="inline-flex h-6 items-center gap-1.5 rounded-full bg-canvas px-2 font-medium text-foreground text-small hover:bg-track dark:bg-sunken dark:hover:bg-track"
            >
              {/^undo/i.test(t.button.title) && <Undo2Icon className="size-3.5" />}
              <ButtonLabel title={t.button.title} />
            </button>
          )}
          {t.link && (
            <button
              type="button"
              onClick={() => {
                t.link?.onClick()
                toast.dismiss(t.id)
              }}
              className="inline-flex h-6 items-center gap-1.5 rounded-full px-2 font-medium text-foreground text-small hover:bg-hover"
            >
              {t.link.title}
              <ExternalLinkIcon className="size-3.5" />
            </button>
          )}
          <span className="flex-1" />
          {countdown && (
            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">{Math.ceil(left / 1000)}s</span>
          )}
        </div>
      )}
      {countdown && (
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-muted">
          <span
            className="block h-full bg-brand transition-[width] duration-100 ease-linear"
            style={{ width: `${(left / (total ?? 1)) * 100}%` }}
          />
        </span>
      )}
    </div>
  )
}

/**
 * Toasts, bottom right, lifted clear of the stream's footer bar (08.3).
 */
export function Toaster({ position = 'bottom-right' }: { position?: 'bottom-right' | 'top-right' }) {
  const items = useSyncExternalStore(toastStore.subscribe, toastStore.get, toastStore.get)
  return (
    <section
      aria-label="Notifications"
      aria-live="polite"
      className={cn(
        'pointer-events-none fixed right-5 z-[100] flex flex-col gap-2',
        position === 'top-right' ? 'top-5' : 'bottom-16 max-md:bottom-20',
      )}
    >
      {items.map((t) => (
        <Toast key={t.id} t={t} />
      ))}
    </section>
  )
}
