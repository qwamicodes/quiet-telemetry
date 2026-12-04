import { CheckIcon, CircleAlertIcon, InfoIcon, Loader2Icon, TriangleAlertIcon, XIcon } from 'lucide-react'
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
          <Kbd key={k} className="h-4 min-w-4 bg-background/15 px-1 text-[10px] text-background/80">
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
  return (
    <div
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      // soft · toast: white, radius 16, padding 14 / 16, the float shadow.
      className="pointer-events-auto relative w-[360px] overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-float"
    >
      <div className="flex items-start gap-3 px-4 py-3.5">
        <span
          className={cn(
            'flex size-6 shrink-0 items-center justify-center rounded-full [&_svg]:size-3',
            t.icon ? 'bg-canvas' : TINT[t.type],
          )}
        >
          {t.icon ?? ICON[t.type]}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
          <p className="font-medium text-foreground text-ui">{t.title}</p>
          {t.description && <div className="text-muted-foreground text-small">{t.description}</div>}
          {t.button && (
            <div className="mt-1 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  t.button?.onClick()
                  toast.dismiss(t.id)
                }}
                className="inline-flex h-control-xs items-center gap-1.5 rounded-full bg-primary px-2.5 font-medium text-primary-foreground text-small hover:bg-primary/85"
              >
                <ButtonLabel title={t.button.title} />
              </button>
            </div>
          )}
        </div>
        {countdown && (
          <span className="mt-1 font-mono text-[11px] text-muted-foreground tabular-nums">
            {Math.ceil(left / 1000)}s
          </span>
        )}
        <button
          type="button"
          aria-label="Dismiss"
          onClick={() => toast.dismiss(t.id)}
          className="flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground [&_svg]:size-3.5"
        >
          <XIcon />
        </button>
      </div>
      {countdown && (
        <span
          aria-hidden
          className="absolute bottom-0 left-0 h-0.5 bg-brand transition-[width] duration-100 ease-linear"
          style={{ width: `${(left / (total ?? 1)) * 100}%` }}
        />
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
