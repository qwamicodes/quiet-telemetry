/** On the first load of a browser session the splash holds at least this long, so the app is ready under it. */
const HOLD_MS = 3000
const SEEN_KEY = 'quiet.boot-seen'

/** The full hold once per browser session; reloads open as soon as the app has painted. */
export function bootHold(): number {
  try {
    if (sessionStorage.getItem(SEEN_KEY)) return 0
    sessionStorage.setItem(SEEN_KEY, '1')
  } catch {
    // Storage blocked: keep the hold short rather than make every load wait.
    return 0
  }
  return HOLD_MS
}

/**
 * Ends the boot splash from `index.html` once the app has painted and the
 * hold (first load of a session only) has passed: the ring opens past the edges of the screen, showing the
 * app through it, then the splash removes itself.
 */
export function finishBoot() {
  const boot = document.getElementById('boot')
  // StrictMode runs effects twice in dev: only the first call ends it.
  if (!boot || boot.dataset.ending) return
  boot.dataset.ending = 'true'
  setTimeout(
    () => {
      boot.removeAttribute('role')
      boot.classList.add('done')
      boot.addEventListener('animationend', (e) => e.target === boot && boot.remove())
      // Safety net if animations never run (hidden tab).
      setTimeout(() => boot.remove(), 1400)
    },
    Math.max(0, bootHold() - performance.now()),
  )
}
