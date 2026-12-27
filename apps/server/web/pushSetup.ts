// Push on this device, turned on, off and looked after: loaded with its dialog and once the page is up (pushCare.ts), not with the page.
import { type PushEvents, type Preview, type PushChoice, registerWorker, chosen, CHOSEN } from './notify.ts';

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

/** The last alert didn't get here: when, and what the push service said (null: nothing in time, so it may have). */
export type PushFailed = { at: number; status: number | null };

/** This device's current opt-in as the host has it, or null when it isn't subscribed. */
export async function pushState(): Promise<{ events: PushEvents; preview: Preview; failed: PushFailed | null } | null> {
  const reg = await registerWorker();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return null;
  const { events, preview, failed } = await post<{ events: PushEvents | null; preview?: Preview; failed?: PushFailed }>('/api/push/status', { endpoint: sub.endpoint });
  return events ? { events, preview: preview ?? 'full', failed: failed ?? null } : null;
}

/** An alert to this browser alone: whether its push service took it. */
export async function testPush(): Promise<boolean> {
  const sub = await (await registerWorker())?.pushManager.getSubscription();
  if (!sub) throw new Error("Alerts are off here: this browser's subscription was lost.");
  return (await post<{ sent: boolean }>('/api/push/test', { endpoint: sub.endpoint })).sent;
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
  let sub: PushSubscription | null =
    (await worker.pushManager.getSubscription()) ??
    (await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) as BufferSource }));
  // Kept here first: a page that looks meanwhile (pushCare.ts renewPush) would put the last choice back.
  const was = chosen();
  choose({ ...events, preview });
  try {
    // Moved to another address meanwhile, it may have taken the last choice along: said there too.
    for (let said = ''; sub && sub.endpoint !== said; sub = await worker.pushManager.getSubscription()) {
      said = sub.endpoint;
      await post('/api/push/subscribe', { subscription: sub.toJSON(), events, preview, label: deviceLabel() });
    }
  } catch (e) {
    choose(was);
    throw e;
  }
}

export async function disablePush(): Promise<void> {
  choose(null);
  const reg = await registerWorker();
  let sub = await reg?.pushManager.getSubscription();
  // The one it moved to meanwhile, too.
  for (let ended = ''; sub && sub.endpoint !== ended; sub = await reg?.pushManager.getSubscription()) {
    ended = sub.endpoint;
    await post('/api/push/unsubscribe', { endpoint: ended }).catch(() => {});
    await sub.unsubscribe();
  }
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  // An iPad's Safari says Macintosh; a Mac has no touch points.
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /Mac/.test(ua) ? 'Mac' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : 'device';
  return `${os} · ${new Date().toLocaleDateString()}`;
}
