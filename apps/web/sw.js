/**
 * Offline shell. Screens, scripts, styles and translations are fetched from the network
 * first, so a deploy shows up on the next load; the last copy is kept and served when the
 * network is down. API calls are never cached or answered from here: patient data stays on
 * the server, and the offline queue in offline.js decides what may be sent later.
 */
const CACHE = 'hospital-shell-v3';
const CORE = [
  '/screens/login/',
  '/screens/home/',
  '/screens/reception/',
  '/assets/css/tokens.css',
  '/assets/css/dashboard.css',
  '/assets/css/forms.css',
  '/assets/css/kit.css',
  '/assets/css/theme.css',
  '/assets/css/shell.css',
  '/assets/css/components.css',
  '/assets/js/i18n.js',
  '/assets/js/api.js',
  '/assets/js/offline.js',
  '/assets/js/nav.js',
  '/assets/js/theme.js',
  '/assets/js/ui.js',
  '/assets/js/sound.js',
  '/assets/js/toast.js',
  '/assets/js/live.js',
  '/assets/js/format.js',
  '/i18n/ar.json',
  '/i18n/en.json'
];

self.addEventListener('install', (event) => {
  // One missing file must not block the rest, so each is added on its own.
  event.waitUntil(caches.open(CACHE).then((cache) => Promise.all(CORE.map((url) => cache.add(url).catch(() => {}))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  // cache: 'no-cache' makes the browser revalidate with the server instead of reusing an old HTTP-cached copy,
  // so a deploy reaches every desk on its next load. A navigation request can't be re-initialised, so it is fetched
  // by URL with redirect: 'manual' (a navigation may only be answered with an unfollowed redirect, e.g. / → login).
  const fresh = req.mode === 'navigate'
    ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin', redirect: 'manual' })
    : fetch(req, { cache: 'no-cache' });
  event.respondWith(fresh.then((res) => {
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(CACHE).then((cache) => cache.put(req, copy)).catch(() => {});
    }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then((hit) => hit || new Response(
    '<!doctype html><meta charset="utf-8"><title>Offline</title><p style="font:16px system-ui;padding:24px">'
    + 'لا يوجد اتصال، وهذه الشاشة لم تُفتح من قبل على هذا الجهاز. / No connection, and this screen has not been opened on this device before.</p>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }))));
});
