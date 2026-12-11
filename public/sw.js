/* Replaces the worker that reloaded the home-screen app while it was
   opening. This one steps aside: no claim, no navigation, no cache. */
self.addEventListener('install', function (event) {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', function (event) {
  event.waitUntil(
    self.registration.unregister().then(function () {
      return caches.keys()
    }).then(function (keys) {
      return Promise.all(keys.map(function (key) {
        return caches.delete(key)
      }))
    })
  )
})
