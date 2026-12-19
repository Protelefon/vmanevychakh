// Service worker: сайт відкривається як додаток і швидко стартує навіть на слабкому інтернеті.
// • бібліотеки, стилі, іконки — з кешу одразу (cache-first), оновлюються у фоні
// • сторінки й наш код — спершу мережа, але чекаємо не довше 2,5 с, далі беремо з кешу
// • дані Supabase (інший домен) не кешуються
const CACHE = 'vm-v4';
const SHELL = ['/', '/index.html', '/listing.html', '/new.html', '/my.html', '/chats.html', '/business.html',
  '/css/style.css', '/css/tw.css', '/js/app.js', '/js/config.js', '/js/cities.js', '/js/vendor/supabase.js',
  '/icons/icon.svg', '/icons/placeholder.svg', '/manifest.webmanifest'];
const STATIC = /^\/(js\/vendor\/|icons\/)/;
const NET_TIMEOUT_MS = 2500;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

function save(req, res) {
  if (res && res.ok && res.type === 'basic') {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(req, copy));
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;

  // Рідко змінні файли: одразу з кешу, у фоні оновлюємо
  if (STATIC.test(url.pathname)) {
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => {
      const net = fetch(req).then((res) => save(req, res)).catch(() => hit);
      return hit || net;
    }));
    return;
  }

  // Сторінки й наш код: мережа з обмеженням часу, інакше кеш
  e.respondWith(new Promise((resolve) => {
    let done = false;
    const fromCache = () => caches.match(req, { ignoreSearch: true })
      .then((hit) => hit || (req.mode === 'navigate' ? caches.match('/index.html') : undefined));
    const timer = setTimeout(() => {
      fromCache().then((hit) => { if (hit && !done) { done = true; resolve(hit); } });
    }, NET_TIMEOUT_MS);
    fetch(req).then((res) => {
      clearTimeout(timer);
      save(req, res);
      if (!done) { done = true; resolve(res); }
    }).catch(() => {
      clearTimeout(timer);
      fromCache().then((hit) => { if (!done) { done = true; resolve(hit || Response.error()); } });
    });
  }));
});
