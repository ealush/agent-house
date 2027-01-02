import { chosen } from './notify.ts';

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
