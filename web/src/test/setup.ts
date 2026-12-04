import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(() => cleanup())

// CI runners render the virtualized stream slower than a laptop; give every
// findBy / waitFor 5s instead of 1s so slow renders don't fail the run.
configure({ asyncUtilTimeout: 5000 })

// jsdom gaps that Base UI, cmdk and the virtualizer touch.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver
Element.prototype.scrollIntoView ??= () => {}
Element.prototype.hasPointerCapture ??= () => false
Element.prototype.releasePointerCapture ??= () => {}
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia

// Session bits (CSRF token, "session expired") are module state: reset per test.
import { resetSession } from '@/lib/session'

afterEach(() => resetSession())
