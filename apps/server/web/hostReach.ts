import { createElement, lazy, useState, type ComponentProps, type ComponentType } from 'react';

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
  return lazy(async () => {
    for (;;) {
      try {
        const m = await load();
        // A failure main.tsx took over (`vite:preloadError`) arrives as nothing at all.
        if (!m?.default) throw new Error("this part of the page didn't load");
        return m;
      } catch (e) {
        if (await hostAnswers()) throw e;
        await hostBack();
      }
    }
  });
}

/**
 * lazyRetry for a page, which `fetch` can bring ahead of its first visit. Once it's here it's drawn
 * at once: React.lazy would still show its placeholder first, and React holds one for 300 ms.
 */
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  let here: T | null = null;
  const get = async () => {
    const m = await load();
    here = m?.default ?? null;
    return m;
  };
  const Lazy = lazyRetry(get);
  // One or the other for as long as it's up: changing which would start the page over.
  const Page = (props: ComponentProps<T>) => createElement(useState(() => here ?? Lazy)[0] as ComponentType<any>, props);
  return Object.assign(Page, { fetch: () => void get().catch(() => {}) });
}
