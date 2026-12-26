import { useEffect, useRef, useState, type RefObject } from 'react';
import { bring } from './askGuard.ts';
import { ApiError, CLIENT_ID, deviceName, type Draft, type HostApi } from './api.ts';
import { SENDER_UNKNOWN } from './senderUnknown.ts';
import type { DraftPart } from './snippets.ts';

/**
 * Whose words the box was given, when they aren't this device's own: said by the host, never by who
 * wrote them. A host from before that says only a device's name.
 */
export function draftLine(d: Draft): string | null {
  if (!d.by) return d.device !== deviceName() ? `Continued from ${d.device}` : null;
  if (d.by.kind === 'you') return d.by.here ? null : `Continued from ${d.device}`;
  // One press sends them as yours.
  return `${SENDER_UNKNOWN} · read it before you send`;
}

/** Per session: the text the host has, as far as we know (saved there, or loaded from it). */
const synced = new Map<string, string>();

const SAVE_AFTER_MS = 700;

type Save = { client: HostApi; target: string; text: string; parts?: DraftPart[] };

/**
 * Per session: the newest text to save that the host hasn't confirmed yet. Until it has, the
 * box counts as typed in (`synced` is still the old text), so the host's copy never replaces
 * it; a failed save stays here and is tried again.
 */
const unsaved = new Map<string, Save>();
const saving = new Set<string>();
const retries = new Map<string, { timer: ReturnType<typeof setTimeout>; delay: number }>();

/** Saves one at a time per session, in order, the newest text last; a failed one waits for a retry. */
function save(next: Save) {
  unsaved.set(next.target, next);
  if (saving.has(next.target)) return; // the save under way sends the newest after it
  const retry = retries.get(next.target);
  if (retry) clearTimeout(retry.timer);
  saving.add(next.target);
  void (async () => {
    try {
      for (let s = unsaved.get(next.target); s; s = unsaved.get(next.target)) {
        try {
          await s.client.saveDraft(s.target, s.text, s.parts);
        } catch (e) {
          // The host refused it (gone, too long): trying again won't change that. The box keeps it.
          if (e instanceof ApiError && e.status < 500 && e.status !== 408 && e.status !== 429) {
            if (unsaved.get(s.target) === s) unsaved.delete(s.target);
            continue;
          }
          // Unreachable: again in a while (sooner when the device is back online or in front).
          const delay = Math.min(30_000, (retries.get(s.target)?.delay ?? 1000) * 2);
          retries.set(s.target, { delay, timer: setTimeout(() => retrySaves(s!.target), delay) });
          return;
        }
        retries.delete(s.target);
        synced.set(s.target, s.text);
        if (unsaved.get(s.target) === s) unsaved.delete(s.target);
      }
    } finally {
      saving.delete(next.target);
    }
  })();
}

/** Tries the failed saves again: one session's, or every one. */
function retrySaves(target?: string) {
  for (const s of [...unsaved.values()]) if (!target || s.target === target) save(s);
}

if (typeof window !== 'undefined') window.addEventListener('online', () => retrySaves());

/**
 * Boxes the page put in focus itself (a session opening on a desktop), not the person: a draft
 * from the host may still fill one. Its first key, tap or word, or focus leaving it, makes it theirs.
 */
const offered = new WeakSet<HTMLElement>();

/** Focuses a box for the person, who hasn't touched it yet (see `offered`). */
export function offerFocus(el: HTMLElement | null | undefined, options?: FocusOptions) {
  if (!el) return;
  const theirs = document.activeElement === el && !offered.has(el);
  if (document.activeElement !== el) bring(el);
  el.focus(options);
  if (!theirs && document.activeElement === el) offered.add(el);
}

/** Every open box's save that's still waiting for typing to stop. */
const flushes = new Set<() => void>();

/**
 * Before the page goes away (a reload for a new build): every box's text sent to the host now,
 * and each save under way waited for. True once the host has all of it; false if a save failed
 * or `ms` passed, and the page should stay.
 */
export async function settleDrafts(ms = 5000): Promise<boolean> {
  for (const flush of flushes) flush();
  const until = Date.now() + ms;
  while (saving.size && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  return !saving.size && !unsaved.size;
}

/**
 * Keeps a composer's unsent text on the host (server/drafts.ts), so a message
 * started on one device is there on the next, and survives a reload. The
 * host's copy only fills a box nobody has typed in since the last sync: what
 * you are typing here always wins. Returns the device a draft came from (for
 * a quiet "from iPhone" note) and `saveNow` for moments that can't wait.
 *
 * `field`, the box: the host's copy never lands while you're in it (focused by you, a selection
 * in it) or once you've typed, tapped or pressed a key in it since it was asked for. Landing
 * between a selection and the typing that replaces it, it took the selection away, and the words
 * went on after it ("Held:Cancelled:").
 */
export function useDraftSync(client: HostApi, target: string, text: string, setText: (t: string, parts?: DraftPart[]) => void, parts?: DraftPart[], field?: RefObject<HTMLTextAreaElement | null>) {
  const [from, setFrom] = useState<string | null>(null);
  // Each key, tap, word or selection in the box: a pull asked for before one of them doesn't land.
  const acts = useRef(0);
  useEffect(() => {
    const el = field?.current;
    if (!el) return;
    const act = () => {
      acts.current++;
      offered.delete(el);
    };
    // Focus moved to something else (not the window put away): it comes back as the person's.
    const left = () => setTimeout(() => document.activeElement !== el && offered.delete(el));
    const kinds = ['pointerdown', 'keydown', 'input', 'select', 'compositionstart'] as const;
    for (const k of kinds) el.addEventListener(k, act);
    el.addEventListener('blur', left);
    return () => {
      for (const k of kinds) el.removeEventListener(k, act);
      el.removeEventListener('blur', left);
    };
  }, [field]);
  /** You're in the box: focused there yourself, or with words selected. */
  const inBox = () => {
    const el = field?.current;
    return !!el && document.activeElement === el && (!offered.has(el) || el.selectionStart !== el.selectionEnd);
  };
  const pending = useRef<Save | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  // A box's chips go with its text (they're in it too, first), for a host that keeps them.
  const partsRef = useRef(parts);
  partsRef.current = parts;

  const flush = () => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    save(p);
  };
  useEffect(() => {
    flushes.add(flush);
    return () => void flushes.delete(flush);
  }, []);

  // Pull: on open, and whenever this device comes back to the foreground.
  useEffect(() => {
    let live = true;
    setFrom(null);
    const pull = () => {
      const since = acts.current;
      return client
        .draft(target)
        .then((d) => {
          if (!live || pending.current || unsaved.has(target)) return;
          if (acts.current !== since || inBox()) return;
          const here = textRef.current;
          if (here !== (synced.get(target) ?? '')) return;
          // No draft there means it was sent or cleared elsewhere: an untouched box follows.
          const there = !d ? '' : d.client === CLIENT_ID ? null : d.text;
          if (there === null || there === here) return;
          synced.set(target, there);
          setText(there, d?.parts);
          setFrom(d ? draftLine(d) : null);
        })
        .catch(() => {});
    };
    void pull();
    const onShow = () => {
      if (document.visibilityState !== 'visible') return flush(); // Put down here, picked up elsewhere: save what was typed.
      // Back in front: what the host couldn't take yet goes first, and wins over its copy.
      retrySaves(target);
      void pull();
    };
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('focus', onShow);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('focus', onShow);
      flush();
    };
  }, [client, target]);

  // Push: shortly after typing stops.
  useEffect(() => {
    // Typed back to what the host has, over a save it never took: that one must not land later.
    if (text === (synced.get(target) ?? '') && !pending.current && !unsaved.has(target)) return;
    if (text !== (synced.get(target) ?? '')) setFrom(null);
    pending.current = { client, target, text, parts: partsRef.current };
    const t = setTimeout(flush, SAVE_AFTER_MS);
    return () => clearTimeout(t);
  }, [client, target, text]);

  /** Sent or cleared: tell the host now, not after the debounce (after any save still under way). */
  const saveNow = (next: string) => {
    pending.current = { client, target, text: next };
    flush();
  };

  return { from, saveNow };
}
