// Film Lab opens with no signal: every file is fetched fresh when there is a connection (so an update shows at once)
// and kept, and the kept copy is used when there is none. Photos never pass through here: they are read on the phone.
const KEEP = 'film-lab';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(fetch(r).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(KEEP).then((c) => c.put(r, copy)); }
    return res;
  }).catch(() => caches.match(r, { ignoreSearch: r.mode === 'navigate' }).then((hit) => hit || Response.error())));
});
