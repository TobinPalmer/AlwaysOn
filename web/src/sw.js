/* AlwaysOn service worker (generated from web/src/sw.js by vite.config.ts at build time). */
const VERSION = '__VERSION__';
const PRECACHE = __PRECACHE__;
const SHELL = `ao-shell-${VERSION}`;
const RUNTIME = 'ao-runtime';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.addAll(PRECACHE.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('ao-shell-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Live API traffic is never cached here; the app keeps its own last-known snapshot.
  if (url.pathname.startsWith('/api/') || ['/api-docs.html', '/openapi.json', '/redoc.standalone.js'].includes(url.pathname)) return;

  // App navigations: network-first (fresh deploys), fall back to the cached shell when offline.
  if (req.mode === 'navigate') {
    event.respondWith(
      Promise.race([fetch(req), timeout(3500)])
        .then((res) => {
          const copy = res.clone();
          caches.open(SHELL).then((c) => c.put('/', copy));
          return res;
        })
        .catch(() => caches.match('/', { ignoreSearch: true }).then((r) => r || offline())),
    );
    return;
  }

  // Content-hashed assets: cache-first, forever.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(SHELL).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  // Everything else (icons, manifest): stale-while-revalidate.
  event.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(RUNTIME).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => hit);
      return hit || net;
    }),
  );
});

function offline() {
  return new Response(
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#0c0d0f"><title>AlwaysOn</title><style>html{background:#0c0d0f;color:#e8e9ec;font:17px/1.4 system-ui,-apple-system,sans-serif;height:100dvh;display:grid;place-items:center;text-align:center}p{color:#8e9099;margin:.5em 2em}button{margin-top:1.5em;font:inherit;font-weight:600;color:#0c0d0f;background:#e8e9ec;border:0;border-radius:999px;padding:.7em 1.6em}</style><div><h1 style="font-size:22px;margin:0">You're offline</h1><p>AlwaysOn will reconnect to your PC as soon as you're back online.</p><button onclick="location.reload()">Try again</button></div>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

// Display the agent's Web Push even while the PWA is suspended.
self.addEventListener('push', event => {
  let message;
  try { message = event.data?.json(); } catch { message = null; }
  event.waitUntil(self.registration.showNotification(message?.title || 'AlwaysOn', {
    body: message?.body || 'Open AlwaysOn to review this update.',
    icon: '/icons/icon-192.png',
    tag: message?.tag,
    data: { url: message?.url || '/' }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const path = event.notification.data?.url;
    const url = new URL(typeof path === 'string' && path.startsWith('/#/') ? path : '/', self.location.origin);
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find(client => new URL(client.url).origin === url.origin);
    if (!existing) return self.clients.openWindow(url.href);
    await existing.focus();
    if (existing.url !== url.href && url.hash) await existing.navigate(url.href);
  })());
});
