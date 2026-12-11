import { registerSW } from 'virtual:pwa-register'

function isCustomerPage() {
  const path = window.location.pathname
  return path.startsWith('/quote')
    || path.startsWith('/invoice')
    || path.startsWith('/commercial/quote')
}

export function registerAppUpdates() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return
  // Customer links must not wait on the admin app's service worker.
  if (isCustomerPage()) return

  // Never reload when a new worker takes control. On a phone that reload
  // hits while the home-screen icon is opening: black screen, then white.
  // The next open picks up the deploy on its own.
  registerSW({
    onNeedReload() {},
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return
      const check = () => {
        if (document.visibilityState === 'hidden') return
        registration.update().catch(() => {})
      }
      window.setTimeout(check, 15000)
      document.addEventListener('visibilitychange', check)
      window.setInterval(check, 60 * 60 * 1000)
    },
  })
}
