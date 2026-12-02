// Service worker: Web Push and the tap that opens its session; and the page itself, kept so a
// launch with the host out of reach (Tailscale down, the machine asleep) opens ah's own
// "Can't reach" screen instead of the browser's error. It keeps only the page (index.html)
// and the build's files under /assets/ (named by their contents, never changed): nothing
// under /api, nothing the host says about your sessions, so nothing outlives a sign-out.

/** The last index.html the host served. */
const SHELL = 'ah-shell-1';
/** /assets/*: the page's scripts, styles and fonts. */
const ASSETS = 'ah-assets-1';
/** Files kept across deploys; the oldest go first (each deploy leaves its old build's behind). */
const KEEP_ASSETS = 300;
/** A launch waits this long for the host before opening the kept page (it keeps asking). */
const WAIT_MS = 4000;

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(keepShell().catch(() => {}));
});
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== SHELL && name !== ASSETS) await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);

/** The page and the files it loads first, from the host now. */
async function keepShell() {
  const res = await fetch('/', { cache: 'no-cache', credentials: 'same-origin' });
  if (!isPage(res)) return;
  const html = await res.clone().text();
  await (await caches.open(SHELL)).put('/', res);
  const assets = await caches.open(ASSETS);
  const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await Promise.all(urls.map(async (u) => (await assets.match(u)) || assets.add(u).catch(() => {})));
  await trim(assets);
}

const isPage = (res) => res.ok && res.status === 200 && (res.headers.get('content-type') || '').startsWith('text/html');

async function trim(cache) {
  const keys = await cache.keys();
  for (const old of keys.slice(0, Math.max(0, keys.length - KEEP_ASSETS))) await cache.delete(old);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // The API, streams, terminals and other hosts' pages are always the network's, never kept.
  if (/^\/(api|ws|h)\//.test(url.pathname)) return;
  if (req.mode === 'navigate') return event.respondWith(page(req, event));
  if (url.pathname.startsWith('/assets/')) return event.respondWith(asset(req));
});

/** The host's page when it answers; the kept one when it can't be reached, or is slow to. */
async function page(req, event) {
  const network = fetch(req).then(async (res) => {
    // Kept whole only when it's the page itself (the host can answer a navigation with a file).
    if (isPage(res) && !new URL(req.url).pathname.includes('.')) {
      const copy = res.clone();
      event.waitUntil(caches.open(SHELL).then((c) => c.put('/', copy)).catch(() => {}));
    }
    return res;
  });
  const kept = () => caches.open(SHELL).then((c) => c.match('/'));
  const slow = new Promise((resolve) => setTimeout(resolve, WAIT_MS)).then(kept);
  try {
    // The first of: the host's answer, or the kept page once the host is slow (if there is one).
    const res = await Promise.race([network, slow.then((k) => k || network)]);
    // A host that answers, but not with ah (Tailscale Serve's 502 while ah restarts): the kept page.
    if (!res.ok && res.status >= 500) return (await kept()) || res;
    return res;
  } catch {
    const k = await kept();
    if (k) return k;
    throw new Error('offline, and no page kept');
  }
}

/** A build's file never changes: the kept copy when there is one, else the host's, then kept. */
async function asset(req) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  // A missing file is a 404 (a deploy took it): never kept, so the page reloads for the new build.
  if (res.ok && res.status === 200) {
    await cache.put(req, res.clone()).catch(() => {});
    void trim(cache);
  }
  return res;
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {}
  // The home-screen icon carries the needs-you count, even with ah closed.
  const badge = Number(data.badge);
  const badged = !Number.isFinite(badge) || !('setAppBadge' in self.navigator) ? Promise.resolve() : (badge > 0 ? self.navigator.setAppBadge(badge) : self.navigator.clearAppBadge()).catch(() => {});
  event.waitUntil(
    badged.then(() => self.registration.showNotification(data.title || 'ah', {
      body: data.body || '',
      tag: data.tag,
      renotify: true,
      icon: '/icon-512.png',
      badge: '/icon-512.png',
      data: { url: data.url || '/' },
    })),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of open) {
        if (new URL(client.url).origin === self.location.origin) {
          await client.focus();
          return client.navigate(url);
        }
      }
      return self.clients.openWindow(url);
    })(),
  );
});
