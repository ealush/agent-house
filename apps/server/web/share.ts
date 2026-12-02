import { copyText } from './selection.ts';

const toast = (detail: string) => window.dispatchEvent(new CustomEvent('ah:toast', { detail }));

/** This browser hands a link to the device's share sheet (iPhone, iPad, Android, a Mac; not desktop Linux). */
export const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

/**
 * A link to the device's share sheet (Messages, Mail, AirDrop…), as the app's Share does. Put
 * away without sharing: nothing more. A sheet that can't open (no user gesture left, a browser
 * that refuses): the link is copied instead, and said.
 */
export function shareLink(url: string, title: string): void {
  if (!canShare) return void copyText(url).then((ok) => toast(ok ? 'Copied the link' : "Couldn't copy the link"));
  navigator.share({ title, url }).catch((e: unknown) => {
    if ((e as Error)?.name === 'AbortError') return;
    void copyText(url).then((ok) => toast(ok ? "Couldn't share, so the link is copied" : "Couldn't share the link"));
  });
}
