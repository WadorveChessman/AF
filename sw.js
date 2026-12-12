/* AYIFIN 8.0 — Service Worker Offline First
   Met en cache l'App Shell modulaire pour démarrage hors ligne.
   Ne met JAMAIS en cache les appels API/Auth/Realtime/Storage Supabase. */
const CACHE = 'ayifin-v8.0.4';
const SHELL = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './js/finance.js',
  './js/reconciliation.js',
  './js/clients-validation.js',
  './js/utils.js',
  './js/supabase-client.js',
  './js/offline-db.js',
  './js/sync-engine.js',
  './js/charts.js',
  './js/documents.js',
  './js/reports.js',
  './js/sa-pro-logic.js',
  './js/sa-pro-client.js',
  './js/auth-security-logic.js',
  './js/auth-security-client.js',
  './js/views-dashboard.js',
  './js/views-clients.js',
  './js/views-accounts.js',
  './js/views-loans.js',
  './js/views-admin.js',
  './js/views-sa-pro.js',
  './js/views-auth-security.js',
  './js/main.js',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', e => {
  if (e.data && e.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('/server.js') || url.pathname.endsWith('/package.json')) return;

  e.respondWith(
    fetch(req)
      .then(res => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE).then(c => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then(m => m || caches.match('./index.html')))
  );
});
