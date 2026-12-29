import { ApiError } from './api.ts';
import { asked, changed, later, UNLISTED, type Listed, type Relaunch } from './relaunch.ts';

// The asking half of relaunch.ts: only what relaunches loads it, not the first page.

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
