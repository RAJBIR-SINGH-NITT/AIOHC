// Keeps the app's own files on the device, so it opens fast and without internet. It never stores health data.
const VERSION = '25ece7dfe3ac', FILES = ["./","app-icon-192.png","app-icon-512.png","app-icon-maskable-192.png","app-icon-maskable-512.png","app-icon-square-180.png","app.js","backend.js","db/initdb.wasm","db/pglite.data","db/pglite.wasm","fonts/OFL.txt","fonts/jakarta.woff2","i18n.js","icons.js","logo-on-dark.svg","logo.svg","manifest.webmanifest","style.css","symbol-32.png","symbol.svg","vendor/jsqr.js","vendor/qrcode.js"];
const CACHE = 'staneal-' + VERSION;

self.addEventListener('install', (e) => {
  if (FILES.length) e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((all) => Promise.all(all.filter((k) => k.startsWith('staneal-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (!FILES.length || e.request.method !== 'GET' || url.origin !== location.origin || !url.href.startsWith(self.registration.scope) || url.pathname.includes('/api/')) return;
  e.respondWith(caches.open(CACHE).then((c) => c.match(e.request, { ignoreSearch: true })).then((hit) => hit || fetch(e.request)));
});
