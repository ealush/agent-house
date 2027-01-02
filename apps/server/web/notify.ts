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

/** This device's choice, kept so a subscription the browser or the host lost is made again with it. */
export const CHOSEN = 'ah.pushEvents';
export function chosen(): PushChoice | null {
  try {
    const v = JSON.parse(localStorage.getItem(CHOSEN) ?? 'null');
    return v && (v.waiting || v.done) ? { waiting: !!v.waiting, done: !!v.done, preview: v.preview === 'private' ? 'private' : 'full' } : null;
  } catch {
    return null;
  }
}
