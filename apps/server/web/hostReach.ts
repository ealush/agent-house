import { createElement, lazy, Suspense, useState, type ComponentProps, type ComponentType } from 'react';
import { isMissingChunk } from './errors.ts';
import { loadNewBuild, otherBuild } from './newBuild.ts';
import { whenIdle } from './idle.ts';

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
 * is. Null when none is coming. `waits` once it has said that something of yours holds it (reloadWhenKept.ts).
 */
export const reloadComing: { now: Promise<boolean> | null; waits?: boolean } = { now: null };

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

/** Resolves once the host answers again: asked every `each` ms. */
export async function hostBack(each = AGAIN_MS): Promise<void> {
  for (;;) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        removeEventListener('online', done);
        removeEventListener('ah:host-back', done);
        resolve();
      };
      const timer = setTimeout(done, each);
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

/** `untilHere` once the page is up and idle; `use` has the part when it's here. */
export const later = <M,>(load: () => Promise<M>, use: (m: M) => void) => {
  if (typeof window !== 'undefined') whenIdle(() => untilHere(() => load().then(use)));
};

/**
 * A part the page goes on without until it's here, asked for once however many want it. Missing, the new build is loaded
 * for it as for any part, but where that was just now (newBuild.ts) or brings nothing new, it's asked for again every
 * 30 seconds, and whenever the host has another build by then, that one is loaded. So a tab doesn't stay on an
 * old build unsaid. An error of its own code isn't a missing part: thrown, as before.
 *
 * Chromium 153 keeps a failed import for as long as the page is open and never asks the host again (159, Firefox and
 * WebKit do): a file that was gone and answers a plain fetch again is loaded with the page, as a new build is. One that
 * was there all along and still fails is broken, and loading the page again wouldn't mend it. (WebKit's error doesn't name a file that's gone.)
 */
export function onceHere<M>(load: () => Promise<M>): () => Promise<M> {
  let coming: Promise<M> | undefined;
  const get = async () => {
    let gone = false;
    for (let first = true; ; first = false) {
      ahead++;
      try {
        return await load();
      } catch (e) {
        if (!isMissingChunk(e)) throw e;
        const file = /http\S+js/.exec((e as Error).message)?.[0];
        const there = file && (await fetch(file).catch(() => null))?.ok;
        if (first || (gone && there) || (await otherBuild())) loadNewBuild(e);
        gone ||= !there;
      } finally {
        ahead--;
      }
      if (await reloadComing.now) await new Promise(() => {});
      await hostBack(30_000);
    }
  };
  return () => (coming ??= get());
}

/** What stands beside the page and takes nothing from it: missing, its own place stays empty, never the page. `at` is its place, `here` its code. */
export function beside<M>(load: () => Promise<M>, part: (m: M) => ComponentType) {
  const here = onceHere(load);
  return { here, at: createElement(Suspense, { fallback: null }, createElement(lazy(() => here().then((m) => ({ default: part(m) }))))) };
}

/** The same wait for a part a component holds itself (Inbox.tsx's Space page). `whole`: it really arrived. */
export async function loadRetry<M>(load: () => Promise<M>, whole: (m: M) => boolean): Promise<M> {
  for (let again = false; ; ) {
    try {
      const m = await load();
      // A failure main.tsx took over (`vite:preloadError`) arrives as nothing at all.
      if (!whole(m)) throw new Error("this part of the page didn't load");
      return m;
    } catch (e) {
      // Missed while pages were fetched ahead: this one is wanted, so the new build is loaded for it.
      loadNewBuild(e);
      if (!(await hostAnswers())) await hostBack();
      // Cut off on its way: there when it's asked for once more.
      else if (again) throw e;
      else again = true;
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
