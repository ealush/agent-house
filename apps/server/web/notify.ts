// Web Push plumbing. Push needs a secure context (https via `pnpm serve`) and, on iOS,
// the app installed to the home screen; elsewhere we fall back to in-page notifications.

export type PushEvents = { waiting: boolean; done: boolean };
/** What alerts say on this device: everything, or only that a session needs you or finished (server/push.ts). */
export type Preview = 'full' | 'private';
/** A device's choice: which alerts, and what they say. */
export type PushChoice = PushEvents & { preview?: Preview };

export function pushSupport(): 'ok' | 'insecure' | 'unsupported' {
  if (!window.isSecureContext) return 'insecure';
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  return 'ok';
}

let registration: Promise<ServiceWorkerRegistration> | null = null;

/**
 * The service worker (public/sw.js), on every device that has them: it keeps the page so a
 * launch without the host opens ah's own screen, and receives Web Push where that's on.
 */
export function installWorker() {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return null;
  registration ??= navigator.serviceWorker.register('/sw.js');
  registration.catch(() => (registration = null));
  return registration;
}

export function registerWorker() {
  if (pushSupport() !== 'ok') return null;
  return installWorker();
}

/**
 * A notification from the page itself (the fallback while Web Push is off). Where a page may not
 * make one (Android Chrome, iOS Safari: `new Notification` throws, only a service worker may),
 * the service worker shows it, and its tap opens `url` (sw.js). Never throws: a notification
 * that can't be shown is no reason for the page to break. Returns the page's own, to close.
 */
export function notifyFromPage(title: string, o: { body: string; tag: string; url: string; event: 'waiting' | 'done' }, onClick: () => void): Notification | undefined {
  // What it says stays off a lock screen when this device asked for that (Settings → Notifications).
  if (chosen()?.preview === 'private') {
    title = o.event === 'waiting' ? 'A session needs you' : 'A session finished';
    o = { ...o, body: '' };
  }
  try {
    const n = new Notification(title, { body: o.body, tag: o.tag, icon: '/icon-512.png' });
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
    return n;
  } catch {}
  try {
    void navigator.serviceWorker
      ?.getRegistration()
      .then((r) => r?.showNotification(title, { body: o.body, tag: o.tag, icon: '/icon-512.png', badge: '/icon-badge-96.png', data: { url: o.url, event: o.event, uid: o.tag } }))
      .catch(() => {});
  } catch {}
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ah': '1' }, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? res.statusText);
  return json;
}

function keyBytes(base64url: string): Uint8Array {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** This device's current opt-in as the host has it, or null when it isn't subscribed. */
export async function pushState(): Promise<{ events: PushEvents; preview: Preview } | null> {
  const reg = await registerWorker();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return null;
  const { events, preview } = await post<{ events: PushEvents | null; preview?: Preview }>('/api/push/status', { endpoint: sub.endpoint });
  return events ? { events, preview: preview ?? 'full' } : null;
}

export async function pushStatus(): Promise<PushEvents | null> {
  return (await pushState())?.events ?? null;
}

/** This device's choice, kept so a subscription the browser or the host lost is made again with it. */
const CHOSEN = 'ah.pushEvents';
export function chosen(): PushChoice | null {
  try {
    const v = JSON.parse(localStorage.getItem(CHOSEN) ?? 'null');
    return v && (v.waiting || v.done) ? { waiting: !!v.waiting, done: !!v.done, preview: v.preview === 'private' ? 'private' : 'full' } : null;
  } catch {
    return null;
  }
}
function choose(events: PushChoice | null) {
  try {
    if (events) localStorage.setItem(CHOSEN, JSON.stringify(events));
    else localStorage.removeItem(CHOSEN);
  } catch {}
}

export async function enablePush(choice: PushChoice): Promise<void> {
  const events = { waiting: choice.waiting, done: choice.done };
  const preview = choice.preview ?? 'full';
  const reg = registerWorker();
  if (!reg) throw new Error('Push needs HTTPS (ah’s https://….ts.net address) and, on iPhone/iPad, the home-screen app.');
  // Asked first, while the tap that asked is still the browser's to honour (WebKit drops it across an await).
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for this site.');
  const { key } = await (await fetch('/api/push/key')).json();
  const worker = await reg;
  const sub =
    (await worker.pushManager.getSubscription()) ??
    (await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) as BufferSource }));
  await post('/api/push/subscribe', { subscription: sub.toJSON(), events, preview, label: deviceLabel() });
  choose({ ...events, preview });
}

export async function disablePush(): Promise<void> {
  choose(null);
  const reg = await registerWorker();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  // An iPad's Safari says Macintosh; a Mac has no touch points.
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /Mac/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : 'device';
  return `${os} · ${new Date().toLocaleDateString()}`;
}
