// Looking after Web Push once the page is up (off its critical path: App imports this when it
// needs it): a subscription the browser or the host lost made again, alerts that are done with closed.
import { chosen, registerWorker, type PushEvents } from './notify.ts';
import { enablePush, pushStatus } from './pushSetup.ts';

/**
 * Alerts that stop without a word: the push service replaced this browser's subscription (Safari
 * says nothing; sw.js hears it elsewhere), or the host dropped it (gone, a reinstall). Push on here,
 * the host doesn't know this browser: subscribed again with what was chosen. Returns the events now on.
 */
export async function renewPush(): Promise<PushEvents | null> {
  const want = chosen();
  if (!registerWorker() || !want || Notification.permission !== 'granted') return pushStatus();
  // The host's settings for this browser's subscription; none when it has none, or the host forgot it.
  const events = await pushStatus();
  if (events) return events;
  await enablePush(want);
  return want;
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

