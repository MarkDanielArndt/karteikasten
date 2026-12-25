// Hält die App selbst offline bereit. Bei jeder Änderung an der App VERSION erhöhen.
const VERSION = 'kk-4';
const DATEIEN = ['./', 'index.html', 'style.css', 'app.js', 'core.js', 'store.js', 'sync.js', 'manifest.webmanifest',
  'fonts/latin.woff2', 'fonts/latin-ext.woff2', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION)
    .then((c) => c.addAll(DATEIEN.map((d) => new Request(d, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((n) => Promise.all(n.filter((k) => k.startsWith('kk-') && k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(VERSION);
    const treffer = await c.match(e.request, { ignoreSearch: true });
    if (treffer) return treffer;
    try { return await fetch(e.request); }
    catch (f) { if (e.request.mode === 'navigate') return c.match('index.html'); throw f; }
  })());
});
