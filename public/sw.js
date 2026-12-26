// Recebe os avisos da equipe com o celular bloqueado.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  let data = {}
  try { data = event.data.json() } catch { /* aviso sem texto */ }
  event.waitUntil(self.registration.showNotification('Praia Order', {
    body: data.body || 'Há uma novidade', icon: '/icons/192.png', badge: '/icons/192.png',
    tag: data.url || '/', renotify: true, vibrate: [200, 100, 200], data: { url: data.url || '/' },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL(event.notification.data.url, self.location.origin)
  if (url.origin !== self.location.origin) return
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
    const same = open.find((client) => new URL(client.url).pathname.startsWith(url.pathname))
    return same ? same.focus() : self.clients.openWindow(url.href)
  }))
})
