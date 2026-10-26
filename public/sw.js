const CACHE_NAME = 'personal-ledger-shell-v9'
const SHELL_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/ledger.svg',
  '/ledger-192.png',
  '/ledger-512.png',
  '/apple-touch-icon.png',
]
const STATIC_URLS = new Set(SHELL_URLS)

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await cache.addAll(SHELL_URLS)
      const response = await fetch('/')
      if (!response.ok) throw new Error('Could not cache the Personal Ledger app shell.')
      const html = await response.clone().text()
      await cache.put('/index.html', response)
      const assets = [...new Set(html.match(/\/assets\/[^"' ]+/g) ?? [])]
      await cache.addAll(assets)
    })
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith('personal-ledger-shell-') && key !== CACHE_NAME)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone()
            void caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy))
          }
          return response
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME)
          const page = await cache.match(request, { ignoreSearch: true, ignoreVary: true })
          return page ?? (await cache.match('/index.html')) ?? Response.error()
        }),
    )
    return
  }

  if (url.pathname.startsWith('/assets/') || STATIC_URLS.has(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request, { ignoreVary: true })
        if (cached) return cached
        const response = await fetch(request)
        if (response.ok) await cache.put(request, response.clone())
        return response
      }),
    )
  }
})
