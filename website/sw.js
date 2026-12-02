// dontwasteit.net used to serve the app, so people who opened it there still have the app's
// service worker, which would keep showing them a cached copy of the app. Their browser checks
// /sw.js for updates and gets this file instead: it removes the old caches, unregisters itself
// and reloads any open tabs so they see this page (with its link to app.dontwasteit.net).
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key)
    await self.registration.unregister()
    for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url)
  })())
})
