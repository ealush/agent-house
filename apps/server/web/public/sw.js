// Service worker: Web Push and the tap that opens its session; and the page itself, kept so a
// launch with the host out of reach (Tailscale down, the machine asleep) opens ah's own
// "Can't reach" screen instead of the browser's error. It keeps only the page (index.html)
// and the build's files under /assets/ (named by their contents, never changed): nothing
// under /api, nothing the host says about your sessions, so nothing outlives a sign-out.

/** The last index.html the host served. */
const SHELL = 'ah-shell-1';
/** /assets/*: the page's scripts, styles and fonts. A new name lets go of what browsers kept: 1 could hold the conversation's styles with nothing in them (`checked`, below). */
const ASSETS = 'ah-assets-2';
/** Files kept across deploys; the oldest go first (each deploy leaves its old build's behind). */
const KEEP_ASSETS = 300;
/** A launch waits this long for the host before opening the kept page (it keeps asking). */
const WAIT_MS = 4000;

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(Promise.all([keepShell().catch(() => {}), pastWorker(event).catch(() => {})]));
});
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== SHELL && name !== ASSETS) await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);

/**
 * Rules the browser follows by itself, so nothing waits on this worker alone. It lives in a tab's
 * process: when that tab crashes, the browser goes on waiting for it until the process is gone (minutes,
 * while its core dump is written), and ah opened in a new tab stayed blank without the host being asked.
 * A page and its files take the first good answer, the host's or the one below; the API is the host's
 * alone. A browser with no such rules asks here for everything, as before.
 */
async function pastWorker(event) {
  if (!event.addRoutes) return;
  const either = 'race-network-and-fetch-handler';
  await event.addRoutes([
    { condition: { urlPattern: { pathname: '/api/*' } }, source: 'network' },
    { condition: { requestMode: 'navigate' }, source: either },
    { condition: { urlPattern: { pathname: '/assets/*' } }, source: either },
  ]);
}

/** The page and the files it loads first, from the host now. */
async function keepShell() {
  const res = await fetch('/', { cache: 'no-cache', credentials: 'same-origin' });
  if (!isPage(res)) return;
  const html = await res.clone().text();
  if (!whole(html)) return;
  await (await caches.open(SHELL)).put('/', res);
  const assets = await caches.open(ASSETS);
  const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await Promise.all(urls.map(async (u) => (await assets.match(u)) || assets.add(checked(u)).catch(() => {})));
  await trim(assets);
}

/**
 * A file asked for by its address, as a request of this worker's own, and past the browser's copy, which
 * it checks with the host. Never the page's request passed on: Chromium races that with the network
 * (pastWorker), and of a file the page only fetches ahead (<link rel="prefetch">) it hands this side
 * the right headers and an empty body, which was then kept as the conversation's styles.
 */
const checked = (url) => new Request(url, { cache: 'no-cache' });

const isPage = (res) => res.ok && res.status === 200 && (res.headers.get('content-type') || '').startsWith('text/html');

/** The page to its end: a body can come short of what its headers say (`checked`). */
const whole = (html) => html.trimEnd().endsWith('</html>');

async function keepPage(res) {
  if (whole(await res.clone().text())) await (await caches.open(SHELL)).put('/', res);
}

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
      event.waitUntil(keepPage(copy).catch(() => {}));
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
  const res = await fetch(checked(req.url));
  // A missing file is a 404 (a deploy took it): never kept, so the page reloads for the new build.
  // Nor one with nothing in it, whatever its headers say.
  if (res.ok && res.status === 200 && (await res.clone().blob()).size) {
    await cache.put(req, res.clone()).catch(() => {});
    void trim(cache);
  }
  return res;
}

/** waitUntil, where the event takes one (a test dispatches its own, which doesn't). */
function keep(event, promise) {
  try {
    event.waitUntil(promise);
  } catch {}
  return promise;
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {}
  keep(event, data.event === 'resolved' ? resolved(data) : show(data));
});

/** The home-screen icon's needs-you count, beside an alert, never ahead of it (a browser that keeps no badge may never settle the call). */
function setBadge(value) {
  const badge = Number(value);
  if (Number.isFinite(badge) && 'setAppBadge' in self.navigator) void (badge > 0 ? self.navigator.setAppBadge(badge) : self.navigator.clearAppBadge()).catch(() => {});
}

/**
 * A session that needed you no longer does (answered elsewhere, or ended; server/push.ts). Every
 * push has to show a notification, so: one still in the tray is replaced in place, quietly, by
 * what became of it; one already gone (swiped away) is shown and taken down at once, so nothing
 * comes back; with a page of ah in front, the alert just goes (WebKit: shown and taken down).
 */
async function resolved(data) {
  setBadge(data.badge);
  const where = await whereShown(data.tag);
  const standing = await self.registration.getNotifications({ tag: data.tag });
  if (where && !WEBKIT) {
    for (const n of standing) n.close();
    return;
  }
  await self.registration.showNotification(data.title || 'ah', {
    body: data.body || '',
    tag: data.tag,
    renotify: false,
    silent: true,
    icon: '/icon-512.png',
    badge: '/icon-badge-96.png',
    timestamp: Number(data.at) || Date.now(),
    data: { url: data.url || '/', event: 'resolved', uid: data.tag || null, ask: null },
  });
  if (where || !standing.length) for (const n of await self.registration.getNotifications({ tag: data.tag })) n.close();
}

/**
 * One alert. A prompt Deny can answer (`ask`: its ask id) gets Deny, which answers here, and
 * Approve…, which opens ah on the session: approving needs the device unlocked, as the app's
 * Approve does (iOS asks for Face ID first), and a browser's notification can't ask for that.
 */
async function show(data) {
  // The home-screen icon carries the needs-you count, even with ah closed.
  setBadge(data.badge);
  const answerable = !!(data.uid && data.ask);
  // A page in front says it already: no banner for the session it shows, a quiet one (kept in the
  // list) for another, which it nudges for (the app's AlertRules).
  // A test is loud: it's asked for from the page in front.
  const where = data.tag && data.event !== 'test' ? await whereShown(data.tag) : null;
  // Chrome and Firefox need no notification while a page of ah is in front; WebKit takes the
  // subscription away from pushes that show none, so it gets one and it goes at once.
  if (where === 'here' && !WEBKIT) return;
  // One it has already, sent again: the push service was late to say it had it. It rang the first time.
  const again = !!data.at && (await self.registration.getNotifications({ tag: data.tag })).some((n) => n.data?.at === data.at);
  await self.registration.showNotification(data.title || 'ah', {
    body: data.body || '',
    tag: data.tag,
    renotify: !where && !again,
    silent: !!where || again,
    // Needing you stays until it's seen (a desktop's alert otherwise slides away); finished goes as
    // alerts do. Its time is when it happened, not when a phone that was offline got it.
    requireInteraction: data.event === 'waiting' && !where,
    timestamp: Number(data.at) || Date.now(),
    icon: '/icon-512.png',
    // Android's status bar: one colour on nothing.
    badge: '/icon-badge-96.png',
    data: { url: data.url || '/', event: data.event || null, uid: data.uid || null, ask: data.ask || null, at: data.at || null },
    actions: answerable ? [{ action: 'deny', title: 'Deny' }, { action: 'approve', title: 'Approve…' }] : [],
  });
  if (where === 'here') for (const n of await self.registration.getNotifications({ tag: data.tag })) n.close();
}

/** Safari (an iPhone's home-screen app included), whose push needs a notification every time. */
const WEBKIT = /AppleWebKit/.test(self.navigator.userAgent) && !/Chrome\/|Chromium\//.test(self.navigator.userAgent);
/** How long a page has to say what it shows before the alert goes ahead regardless. */
const ASK_MS = 400;

/**
 * Whether a page in front shows this session ('here'), a page is in front at all ('front'), or
 * none is (null). Each page in front is asked (attention.ts answers); one that doesn't answer
 * in time shows nothing in particular.
 */
async function whereShown(tag) {
  const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => c.visibilityState === 'visible' && new URL(c.url).origin === self.location.origin);
  if (!open.length) return null;
  const answers = await Promise.all(open.map((client) => ask(client, { type: 'ah:shows', tag }, 'shows')));
  return answers.some(Boolean) ? 'here' : 'front';
}

self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  n.close();
  const data = n.data || {};
  if (event.action === 'deny' && data.uid && data.ask) return void keep(event, deny(data, n));
  // A tap, or Approve…: ah on the session (which never puts Approve under your finger).
  // The Inbox itself: all of it, though the page was left on one Space (App.tsx).
  keep(event, openAt(new URL(!data.url || data.url === '/' ? '/#all' : data.url, self.location.origin).href));
});

/** Deny, answered on the host for the prompt this alert was about; it says so if that didn't take. */
async function deny(data, n) {
  let why = null;
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(data.uid)}/answer`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-ah': '1' },
      body: JSON.stringify({ answer: 'deny', prompt: data.ask }),
    });
    if (res.ok) return;
    why = (await res.json().catch(() => ({}))).error || `the host said ${res.status}`;
  } catch {
    why = "the host can't be reached";
  }
  await self.registration.showNotification(`Couldn't deny: ${why}`, {
    body: n.title,
    tag: n.tag,
    icon: '/icon-512.png',
    badge: '/icon-badge-96.png',
    data: { url: data.url, event: null, uid: null, ask: null },
  });
}

/**
 * The page at `url`. An open page goes there itself (attention.ts), as a tap in it would: nothing
 * reloads, so its terminals and splits stay as they were; then it's brought forward. A page that
 * doesn't answer in time is moved there (a reload), then brought forward; with none open, a new one.
 */
async function openAt(url) {
  const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => new URL(c.url).origin === self.location.origin);
  // The one in front first: a tap means the window you were last in.
  const rank = (c) => (c.focused ? 2 : c.visibilityState === 'visible' ? 1 : 0);
  const client = open.sort((a, b) => rank(b) - rank(a))[0];
  if (!client) return self.clients.openWindow(url);
  if (await ask(client, { type: 'ah:open', url }, 'ok')) return void (await client.focus().catch(() => {}));
  const moved = await client.navigate(url).catch(() => client);
  await (moved || client).focus().catch(() => {});
}

/** A question for a page, answered on its own channel within ASK_MS, or false. */
function ask(client, message, answer) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), ASK_MS);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(!!e.data?.[answer]);
    };
    client.postMessage(message, [channel.port2]);
  });
}

/**
 * The push service replaced this browser's subscription (Firefox, Chrome on some platforms): the
 * host is told the new one, which keeps the old one's settings; without it alerts stop for good.
 */
self.addEventListener('pushsubscriptionchange', (event) => {
  keep(
    event,
    (async () => {
      const old = event.oldSubscription || null;
      let sub = event.newSubscription || null;
      if (!sub) {
        const key = old?.options?.applicationServerKey || (await (await fetch('/api/push/key')).json()).key;
        sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      await fetch('/api/push/subscribe', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-ah': '1' },
        body: JSON.stringify({ subscription: sub.toJSON(), ...(old ? { replaces: old.endpoint } : {}) }),
      });
    })().catch(() => {}),
  );
});
