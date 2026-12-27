// Looking after Web Push once the page is up (off its critical path: App imports this when it
// needs it): a subscription the browser or the host lost made again, alerts that are done with closed.
import { chosen, registerWorker, type PushEvents } from './notify.ts';
import { enablePush, pushState } from './pushSetup.ts';

/**
 * Alerts that stop without a word: the push service replaced this browser's subscription (Safari
 * says nothing; sw.js hears it elsewhere), or the host dropped it (gone, a reinstall). Push on here,
 * the host doesn't know this browser: subscribed again with what was chosen. So is one it has otherwise
 * than chosen here: a new subscription it couldn't tell whose it was. Returns the events now on.
 */
export async function renewPush(): Promise<PushEvents | null> {
  // The host's settings for this browser's subscription; none when it has none, or the host forgot it.
  const has = await pushState();
  const want = chosen();
  const same = has && want && has.events.waiting === want.waiting && has.events.done === want.done && has.preview === want.preview;
  if (same || !want || !registerWorker() || Notification.permission !== 'granted') return has?.events ?? null;
  await enablePush(want);
  return want;
}

let tell: (on: boolean) => void = () => {};
let keeping = false;

/**
 * Asked now, and again whenever this page comes back: the host answers after having been away (it may
 * have forgotten whose alerts these are), the page is shown, an alert is tapped. `on`: whether they're on.
 */
export function keepPush(on: (on: boolean) => void) {
  tell = on;
  const ask = () => void renewPush().then((e) => tell(!!e), () => {});
  ask();
  // Where an alert took a page there anew (server/push.ts STOPPED): ah's own address again.
  if (location.pathname === '/index.html') history.replaceState(history.state, '', `/${location.search}${location.hash}`);
  if (keeping) return;
  keeping = true;
  addEventListener('ah:host-back', ask);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && ask());
  navigator.serviceWorker.addEventListener('message', (e) => e.data?.type === 'ah:open' && ask());
}

/**
 * Alerts that are done with: needing you once the session moved on, one saying it no longer needs
 * you (sw.js resolved) once you're back, any about a session once it's on screen.
 */
export async function tidyNotifications(waiting: ReadonlySet<string>, seen: ReadonlySet<string>) {
  // Never throws: a browser that lists no notifications has none to tidy.
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    for (const n of (await reg?.getNotifications?.()) ?? []) {
      const uid = n.data?.uid ?? n.tag;
      if ((n.data?.event === 'waiting' && !waiting.has(uid)) || n.data?.event === 'resolved' || (n.data?.event && seen.has(uid))) n.close();
    }
  } catch {}
}

