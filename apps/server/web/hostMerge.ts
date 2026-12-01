import type { HistoryItem, State, Win } from './api.ts';

/**
 * Merges this host's state with its peers', each window and history item tagged with its host,
 * keeping what didn't change. A patch keeps every session it didn't touch as the same object
 * (shareState, api.ts); its tagged copy is kept by that object, so an unchanged session stays the
 * same tagged object, and a list with nothing changed the same list. Tagging afresh on every patch
 * made every session new, and every row, pane and open conversation drew again.
 */
export function hostMerger() {
  const tagged = new WeakMap<object, Win | HistoryItem>();
  let last: State | null = null;
  // Kept only while it still names the same host: a host renamed across a restart sends the
  // same unchanged sessions, which must not keep pointing at the old name.
  const tag = <T extends Win | HistoryItem>(x: T, host: string, make: () => T): T => {
    let t = tagged.get(x) as T | undefined;
    if (!t || t.host !== host) tagged.set(x, (t = make()));
    return t;
  };
  /** The same list as before when every item is the same object, in the same order. */
  const keep = <T>(was: T[] | undefined, now: T[]): T[] => (was && was.length === now.length && now.every((x, i) => x === was[i]) ? was : now);

  return (local: State, peers: [name: string, state: State][]): State => {
    const parts: [State, string, boolean][] = [[local, local.hostname, true], ...peers.map(([n, s]): [State, string, boolean] => [s, n, false])];
    const windows = parts.flatMap(([s, host, self]) => s.windows.map((w) => tag(w, host, () => ({ ...w, host, key: self ? w.uid : `${host}/${w.uid}` }))));
    const history = parts
      .flatMap(([s, host]) => s.history.map((h) => tag(h, host, () => ({ ...h, host }))))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at - a.at);
    last = { ...local, windows: keep(last?.windows, windows), history: keep(last?.history, history) };
    return last;
  };
}
