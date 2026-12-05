import { useEffect, useSyncExternalStore } from 'react'

/*
 * The source of the flow on screen. A flow URL carries no `?source=`, so the flow
 * page reports it here and the sidebar marks Stream and that source as where you are.
 */
let current: string | null = null
const listeners = new Set<() => void>()

function set(next: string | null) {
  if (next === current) return
  current = next
  for (const l of listeners) l()
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** The flow page calls this with its opened line's source; it clears on leave. */
export function useReportFlowSource(source: string | null) {
  useEffect(() => {
    set(source)
    return () => set(null)
  }, [source])
}

export function useFlowSource(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  )
}
