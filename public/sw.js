// Duas funções: aguentar internet ruim e receber os avisos da equipe com o celular bloqueado.
// Guarda só o cardápio da mesa, no aparelho do próprio cliente. Telas da equipe nunca ficam guardadas.
const PAGES = 'praia-telas-v1'
const FILES = 'praia-arquivos-v1'
const OFFLINE = '/offline.html'
const MAX_FILES = 120

self.addEventListener('install', (event) => event.waitUntil(
  caches.open(PAGES).then((cache) => cache.addAll([OFFLINE, '/offline.js'])).then(() => self.skipWaiting())))
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

async function keep(name, request, response) {
  const cache = await caches.open(name)
  await cache.put(request, response)
  if (name !== FILES) return
  const keys = await cache.keys()
  await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_FILES)).map((key) => cache.delete(key)))
}

// Arquivos do app têm o nome da versão: o que está guardado nunca fica velho.
async function file(request) {
  const saved = await caches.match(request)
  if (saved) return saved
  const response = await fetch(request)
  if (response.ok) await keep(FILES, request, response.clone())
  return response
}

// Sempre a internet primeiro; o guardado só entra quando ela falha.
async function page(request) {
  const url = new URL(request.url)
  const table = url.pathname === '/mesa' && !url.search
  try {
    const response = await fetch(request)
    if (table && response.ok && !response.redirected) await keep(PAGES, '/mesa', response.clone())
    return response
  } catch {
    return (table && await caches.match('/mesa')) || caches.match(OFFLINE)
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  // A ida ao Mercado Pago sai do site: o navegador faz esse caminho sozinho.
  if (url.pathname.startsWith('/mercado-pago/')) return
  if (request.mode === 'navigate') event.respondWith(page(request))
  else if (url.pathname === '/offline.js') event.respondWith(fetch(request).catch(() => caches.match('/offline.js')))
  else if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/imagem/')) event.respondWith(file(request))
})

// Na primeira visita a página carregou antes de o guardião existir: ela manda a lista do que usou.
self.addEventListener('message', (event) => {
  const urls = Array.isArray(event.data?.keep) ? event.data.keep : []
  event.waitUntil(Promise.all(urls.map((value) => {
    const url = new URL(value, self.location.origin)
    if (url.origin !== self.location.origin) return null
    const request = new Request(url.href)
    return (url.pathname === '/mesa' ? page(request) : file(request)).catch(() => null)
  })))
})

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
