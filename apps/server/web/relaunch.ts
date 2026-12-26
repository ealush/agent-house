import { useSyncExternalStore } from 'react';
import { ApiError, type Win } from './api.ts';

// A relaunched session goes on under a new id, and the page that asked follows it there. The host's answer
// and the lists that lose the old session and gain the new one come in any order, so none of them is waited
// for alone: until it's settled the old session isn't "gone", and the new one is gone to only once listed.

type Listed = Pick<Win, 'key' | 'uid' | 'host' | 'agent' | 'harnessId'>;
type Relaunch = { was: Listed; /** The new session's key, from the answer. */ to?: string; /** The answer, or the new session on the lists, is still on its way. */ open: boolean; /** No answer will come. */ lost?: boolean; goneAt?: number };

/** How long after the old session is gone its conversation's running one is followed without the answer. */
export const LATE = 2000;
/** How long after the answer, or its loss, the new session may stay unlisted before it counts as gone too. */
export const UNLISTED = 10_000;

const asked = new Map<string, Relaunch>();
const seen = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  for (const f of seen) f();
};
const later = (ms: number, then: () => void) => void (setTimeout(then, ms) as { unref?: () => void }).unref?.();

/** This page asks for `w` to be relaunched: say how it ended. */
export function relaunching(w: Listed) {
  const r: Relaunch = { was: w, open: true };
  asked.set(w.key, r);
  changed();
  const settled = () => {
    changed();
    later(UNLISTED, () => {
      r.open = false;
      changed();
    });
  };
  return {
    done(uid: string) {
      r.to = w.key.slice(0, w.key.length - w.uid.length) + uid;
      settled();
    },
    /** The host refused, and the session runs on; or no answer came, and it may have been relaunched all the same. */
    failed(e: unknown) {
      if (e instanceof ApiError && ![502, 503, 504].includes(e.status)) {
        if (asked.get(w.key) === r) asked.delete(w.key);
        return changed();
      }
      r.lost = true;
      settled();
    },
  };
}

/** Whether `key` is being relaunched: missing from the lists, it isn't gone. */
export const isRelaunching = (key: string) => !!asked.get(key)?.open;

/** The key `key` goes on under, once that session is listed: the answer's, or without one its conversation's running session. */
export function goesOnUnder(key: string, windows: Listed[], now = Date.now()): string | null {
  const r = asked.get(key);
  if (!r) return null;
  if (r.to) return windows.some((w) => w.key === r.to) ? r.to : null;
  if (windows.some((w) => w.key === key)) return null;
  if (r.open && !r.lost) {
    if (r.goneAt === undefined) {
      r.goneAt = now;
      later(LATE, changed);
    }
    if (now - r.goneAt < LATE) return null;
  }
  const { host, agent, harnessId } = r.was;
  return (harnessId && windows.find((w) => w.host === host && w.agent === agent && w.harnessId === harnessId)?.key) || null;
}

/** Draws again when a relaunch is asked, answered, or late. */
export const useRelaunches = () => useSyncExternalStore((f) => (seen.add(f), () => void seen.delete(f)), () => version);
