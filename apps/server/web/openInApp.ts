// "Open in Agent House": the same place in the app (AppLink.swift), offered quietly, only where
// it can open. The app is for iPhone, iPad and the Mac, and is offered only once one has signed
// in to this host (Settings → Security lists it, signed in with its device key: "native"). This
// device may still lack it (the app on the iPhone, this on an iPad): then Safari says the link
// can't be opened, and nothing else happens.
import { authApi } from './auth.ts';
import { platformName } from './api.ts';
import { appLink } from './appLink.ts';

let asked: Promise<boolean> | null = null;

/** Whether to offer the app here; asked of the host once per page. */
export function appOffered(): Promise<boolean> {
  if (!['iPhone', 'iPad', 'Mac'].includes(platformName())) return Promise.resolve(false);
  asked ??= authApi
    .overview()
    .then((o) => o.sessions.some((s) => s.via === 'native'))
    .catch(() => {
      asked = null;
      return false;
    });
  return asked;
}

/** The place (a hash: "a1b2c3?view=gui") in the app on this host, handed over as a tapped link is. */
export function openInApp(hash: string) {
  const a = document.createElement('a');
  a.href = appLink(location.hostname, hash);
  a.rel = 'noopener';
  a.click();
}
