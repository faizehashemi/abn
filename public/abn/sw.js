// Service worker: shows notifications pushed by the portal and opens the right page on tap.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let d = {}
  try { d = e.data ? e.data.json() : {} } catch { d = { title: 'ABN Teacher Portal', body: e.data ? e.data.text() : '' } }
  const base = self.registration.scope // e.g. https://raajsoftware.com/abn/
  e.waitUntil(self.registration.showNotification(d.title || 'ABN Teacher Portal', {
    body: d.body || '',
    icon: base + 'icon-192.png',
    badge: base + 'badge-96.png',
    tag: d.tag || undefined,
    renotify: !!d.tag,
    requireInteraction: false,
    data: { url: d.id ? `${base}notifications/${d.id}/open` : (d.url || base + 'notifications') },
  }))
})

self.addEventListener('notificationclick', (e) => {
  e.notification.close()
  const url = (e.notification.data && e.notification.data.url) || self.registration.scope
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const c of all) {
      if (c.url.startsWith(self.registration.scope) && 'focus' in c) { await c.focus(); return c.navigate(url) }
    }
    return self.clients.openWindow(url)
  })())
})
