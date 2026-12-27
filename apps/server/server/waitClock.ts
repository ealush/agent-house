// How long a session has been waiting for you (`WindowView.waitingSince`): from when what it asks
// came. The same request drawn again (a narrower terminal, a page opened, ah restarted) goes on
// from there; another one starts anew. Kept in the session's record and nowhere else, so every
// list, alert and restart reads the one time.

/** What a waiting session asks, as far as telling one request from the next goes. */
export type Request = {
  /** The hook's report of it, or its words without the spaces and line ends a terminal's width gives them. */
  key: string;
  /** Read off the screen: a redraw can hide it for a moment. */
  drawn?: boolean;
  /** Its beginning isn't on the screen, so `key` may be its end only. */
  cut?: boolean;
  /** When the hook reported it. Epoch seconds. */
  at?: number;
  /** Reported by a hook: how its screen alone reads. It may have been seen before its hook told. */
  asDrawn?: () => Request | null;
};

/** `goneAt`: when it was last found off the screen, while that may still be a redraw. */
export type WaitClock = { since: number; key: string; drawn?: boolean; cut?: boolean; goneAt?: number };

/** How long a request read off the screen may be off it and still be the same one, in seconds. */
const REDRAW = 3;
/** Of a long request, its end: what a short window shows of it too. */
const KEY_MAX = 2000;

const same = (a: WaitClock, b: Request) =>
  a.key === b.key || (!!a.drawn && !!b.drawn && (!!a.cut || !!b.cut) && (a.key.endsWith(b.key) || b.key.endsWith(a.key)));

/** Whether what it asks now is what it asked: also where that was read off the screen, and its hook tells of it since. */
function goesOn(prev: WaitClock, asks: Request): boolean {
  const next = { ...asks, key: asks.key.slice(-KEY_MAX) };
  if (same(prev, next)) return true;
  const drawn = prev.drawn && !asks.drawn ? asks.asDrawn?.() : null;
  return !!drawn && same(prev, { ...drawn, key: drawn.key.slice(-KEY_MAX) });
}

/** The clock after a pass that found the session asking `asks`, or nothing (null). Pure. */
export function tickWait(prev: WaitClock | null, asks: Request | null, now: number): WaitClock | null {
  if (!asks) {
    if (!prev?.drawn) return null;
    const goneAt = prev.goneAt ?? now;
    return now - goneAt < REDRAW ? { ...prev, goneAt } : null;
  }
  const next = { ...asks, key: asks.key.slice(-KEY_MAX) };
  const goes = prev && (prev.goneAt === undefined || now - prev.goneAt < REDRAW) && goesOn(prev, asks) ? prev : null;
  // Known whole once, it stays known whole.
  const known = goes && next.cut ? goes : next;
  return { since: goes?.since ?? Math.min(asks.at || now, now), key: known.key, ...(known.drawn ? { drawn: true } : {}), ...(known.cut ? { cut: true } : {}) };
}

/** When it last asked, or what it asked was answered or went: after any time before, so it differs each time. */
function lastAsk(was: unknown, saved: unknown, prev: WaitClock | null, next: WaitClock | null, asks: Request | null, now: number): number | undefined {
  const still = prev && next ? prev.since === next.since && (!asks || goesOn(prev, asks)) : !saved && !next;
  const last = typeof was === 'number' ? was : undefined;
  return still ? last : Math.max(now, (last ?? 0) + 1);
}

type Meta = { get(id: string): { meta: Record<string, unknown> } | null | undefined; setMeta(id: string, key: string, value: unknown): void };

/** Since when it has waited, in epoch seconds, or null when it asks nothing. `born`: when its window was made; a time from before it is an earlier run's. */
export function waitedSince(registry: Meta, uid: string, asks: Request | null, born = 0, now = Math.floor(Date.now() / 1000)): number | null {
  const meta = registry.get(uid)?.meta;
  const saved = meta?.['ah.waiting'] as WaitClock | undefined;
  const prev = typeof saved?.since === 'number' && typeof saved.key === 'string' && saved.since >= Math.floor(born) ? saved : null;
  const next = tickWait(prev, asks, now);
  const last = lastAsk(meta?.['ah.lastAsk'], saved, prev, next, asks, now);
  if (last !== meta?.['ah.lastAsk']) registry.setMeta(uid, 'ah.lastAsk', last);
  if (JSON.stringify(saved) !== JSON.stringify(next ?? undefined)) registry.setMeta(uid, 'ah.waiting', next ?? undefined);
  return asks ? next!.since : null;
}
