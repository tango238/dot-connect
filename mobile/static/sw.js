// 画面一式を控えておき、圏外でも開けるようにする。つながるときは必ず新しい方を
// 使う。データは Firestore SDK が別に控えるので、ここでは扱わない。
const CACHE = 'dot-connect-shell'
const SHELL = ['/', '/app.js', '/style.css', '/icon.svg', '/manifest.webmanifest', '/__/firebase/init.json']

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !SHELL.includes(url.pathname)) return
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone()
          event.waitUntil(caches.open(CACHE).then((cache) => cache.put(url.pathname, copy)))
        }
        return res
      })
      .catch(async () => (await caches.match(url.pathname)) ?? Response.error())
  )
})
