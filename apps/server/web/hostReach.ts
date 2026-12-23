import { lazy, type ComponentType } from 'react';

/** Whether the host answers at all (any build). A chunk that failed with it out of reach isn't gone. */
export async function hostAnswers(): Promise<boolean> {
  try {
    return (await fetch('/', { cache: 'no-cache', signal: AbortSignal.timeout(5000) })).ok;
  } catch {
    return false;
  }
}

/** Asked again this often while the host is away; at once when the device or the stream is back. */
const AGAIN_MS = 5000;

/** Resolves once the host answers again. */
async function hostBack(): Promise<void> {
  for (;;) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        removeEventListener('online', done);
        removeEventListener('ah:host-back', done);
        resolve();
      };
      const timer = setTimeout(done, AGAIN_MS);
      addEventListener('online', done);
      addEventListener('ah:host-back', done);
    });
    if (await hostAnswers()) return;
  }
}

/**
 * React.lazy for a part of the page that loads when it's first shown. Asked for with the host
 * out of reach (Tailscale down, the device offline), it waits for the host and loads then,
 * its placeholder showing meanwhile, where React.lazy would keep the failure and throw it to
 * the page's one error boundary. A failure with the host answering is a real one (or a deploy
 * took the chunk: main.tsx reloads for the new build), and throws as before.
 */
export function lazyRetry<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() => loadRetry(load, (m) => !!m?.default));
}

/** The same wait for a part a component holds itself (Inbox.tsx's Space page). `whole`: it really arrived. */
export async function loadRetry<M>(load: () => Promise<M>, whole: (m: M) => boolean): Promise<M> {
  for (;;) {
    try {
      const m = await load();
      // A failure main.tsx took over (`vite:preloadError`) arrives as nothing at all.
      if (!whole(m)) throw new Error("this part of the page didn't load");
      return m;
    } catch (e) {
      if (await hostAnswers()) throw e;
      await hostBack();
    }
  }
}
