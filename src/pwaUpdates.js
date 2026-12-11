export function registerAppUpdates() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return
  const path = window.location.pathname
  if (
    path.startsWith('/quote')
    || path.startsWith('/invoice')
    || path.startsWith('/commercial/quote')
  ) return

  // Drop any worker already on the phone. The last one reloaded the
  // home-screen app while it was opening, so the icon showed black, then white.
  navigator.serviceWorker.getRegistrations().then((regs) => {
    return Promise.all(regs.map((reg) => reg.unregister()))
  }).catch(() => {})
}
