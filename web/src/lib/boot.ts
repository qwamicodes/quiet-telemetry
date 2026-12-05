/** The splash holds at least this long after load, so the app is ready under it. */
const HOLD_MS = 3000

/**
 * Ends the boot splash from `index.html` once the app has painted and the
 * hold has passed: the ring opens past the edges of the screen, showing the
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
    Math.max(0, HOLD_MS - performance.now()),
  )
}
