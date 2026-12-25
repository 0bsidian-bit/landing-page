// The service worker's own global scope (the WebWorker lib types `self` as a plain worker)
declare const self: ServiceWorkerGlobalScope;

// Filled in by scripts/build.mjs from the files' contents, so no number is bumped by hand
declare const VERSIONS: { cache: string; styles: string; about: string; app: string; boot: string };

const CACHE = `0bsidian-${VERSIONS.cache}`;
// Exact URLs, query strings included, so a new ?v= in index.html fetches fresh copies
const SHELL: readonly string[] = [
  '/',
  '/about',
  `/about.css?v=${VERSIONS.about}`,
  `/styles.css?v=${VERSIONS.styles}`,
  `/app.js?v=${VERSIONS.app}`,
  `/boot.js?v=${VERSIONS.boot}`,
  '/favicon.svg?v=2',
  '/favicon.ico?v=2',
  '/icons/favicon-32.png?v=2',
  '/manifest.webmanifest?v=2',
  '/fonts/bodoni-moda.woff2',
  '/fonts/bodoni-moda-italic.woff2',
  '/fonts/schibsted-grotesk.woff2',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // Pictures and their list come from the worker, which sets its own caching
  if (url.pathname.startsWith('/api/')) return;

  // Network-first for pages; offline, the saved copy of that page, or else the homepage
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request).catch(async () => (await caches.match(url.pathname)) || (await caches.match('/')) || Response.error())
    );
    return;
  }

  const fromNetwork = () => fetch(e.request).then(res => {
    if (res && res.status === 200 && res.type === 'basic') {
      const clone = res.clone();
      e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, clone)));
    }
    return res;
  });

  // Cache-first for files that never change under the same address (?v= assets, fonts, icons)
  if (url.searchParams.has('v') || /^\/(fonts|icons)\//.test(url.pathname)) {
    e.respondWith(caches.match(e.request).then(cached => cached || fromNetwork()));
    return;
  }

  // Everything else: fresh from the network, the saved copy when offline
  e.respondWith(fromNetwork().catch(() => caches.match(e.request).then(cached => cached || Response.error())));
});
