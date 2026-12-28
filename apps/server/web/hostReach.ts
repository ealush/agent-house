import { createElement, lazy, useState, type ComponentProps, type ComponentType } from 'react';
import { loadNewBuild } from './newBuild.ts';

/** Whether the host answers at all (any build). */
export async function hostUp(): Promise<boolean> {
  try {
    return (await fetch('/', { cache: 'no-cache', signal: AbortSignal.timeout(5000) })).ok;
  } catch {
    return false;
  }
}

/**
 * The page is about to load again for a part that's gone (main.tsx): resolves to whether it really
 * is. Null when none is coming.
 */
export const reloadComing: { now: Promise<boolean> | null } = { now: null };

/**
 * The same, asked for a part that failed: with the host out of reach it isn't gone. Never says when
 * the page is about to load again, once that loses nothing of yours: the placeholder shows till then.
 */
async function hostAnswers(): Promise<boolean> {
  if (await reloadComing.now) return new Promise(() => {});
  return hostUp();
}

/** Asked again this often while the host is away; at once when the device or the stream is back. */
export const AGAIN_MS = 5000;

/** Resolves once the host answers again. */
export async function hostBack(): Promise<void> {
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
    if (await hostUp()) return;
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

let ahead = 0;
/** Pages nobody has opened yet are loading: one that's missing is no reason to reload (main.tsx). */
export const fetchingAhead = () => ahead > 0;

/** `load`, for what the page does without: missing, it's never a reason to load the page again. */
export const quietly = <M,>(load: () => Promise<M>): Promise<M> => {
  ahead++;
  return load().finally(() => ahead--);
};

/**
 * A part nobody asks for by name (tooltips): `load` runs now and, while it fails, again as you go on, five seconds
 * apart at least. It's never a reason to load the page again.
 */
export function untilHere(load: () => Promise<unknown>) {
  let next = 0;
  const attempt = () => {
    if (performance.now() < next) return;
    next = Infinity;
    void quietly(load).then(() => STEPS.forEach((step) => removeEventListener(step, attempt, true)), () => void (next = performance.now() + AGAIN_MS));
  };
  STEPS.forEach((step) => addEventListener(step, attempt, true));
  attempt();
}
const STEPS = ['focusin', 'pointerover', 'online', 'ah:host-back'];

/** The same wait for a part a component holds itself (Inbox.tsx's Space page). `whole`: it really arrived. */
export async function loadRetry<M>(load: () => Promise<M>, whole: (m: M) => boolean): Promise<M> {
  for (;;) {
    try {
      const m = await load();
      // A failure main.tsx took over (`vite:preloadError`) arrives as nothing at all.
      if (!whole(m)) throw new Error("this part of the page didn't load");
      return m;
    } catch (e) {
      // Missed while pages were fetched ahead: this one is wanted, so the new build is loaded for it.
      loadNewBuild(e);
      if (await hostAnswers()) throw e;
      await hostBack();
    }
  }
}

/**
 * lazyRetry for a page, which `fetch` can bring ahead of its first visit. Once it's here it's drawn
 * at once: React.lazy would still show its placeholder first, and React holds one for 300 ms.
 * `wait` is for who'd rather leave what's on screen till it's `here` than show a placeholder.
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
  const fetch = () => void quietly(get).catch(() => {});
  const wait = () => loadRetry(get, (m) => !!m?.default).then(() => {});
  return Object.assign(Page, { fetch, wait, here: () => !!here });
}
