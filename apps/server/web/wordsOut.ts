// Signing out, or removing a machine, takes the words kept here (words.ts) with it.
import { type Words, PRE, mine, tell, erase, pressed, cleared } from './words.ts';

/** How many boxes and messages have words here, any window's: what signing out would delete. */
export function keptCount(): number {
  const kept = new Map<string, Words>();
  try {
    for (const key of Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)) if (key?.startsWith(PRE)) kept.set(key, JSON.parse(localStorage.getItem(key) ?? 'null') as Words);
  } catch {}
  for (const [key, w] of mine) kept.set(key, w);
  return [...kept.values()].filter((w) => w?.text?.trim()).length;
}

/** Which words go with machine `id`: those of the sessions that are on it now, not of one that has moved since they were kept (`on`). */
export function onMachine(id: string, sessions: Array<{ uid: string; on?: string }>): (w: Words) => boolean {
  const at = new Map(sessions.map((s) => [s.uid, s.on]));
  return (w) => (w.base === '' && at.has(w.uid) ? at.get(w.uid) : w.on) === id;
}

/** Signing out (all), or a machine removed (its own): every window's. */
export function clearWords(which?: (w: Words) => boolean) {
  for (const [key, w] of [...mine]) if (!which || which(w)) erase(key);
  for (const w of [...pressed]) if (!which || which(w)) pressed.delete(w);
  try {
    for (const key of Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)) {
      if (!key?.startsWith(PRE)) continue;
      if (!which || which(JSON.parse(localStorage.getItem(key) ?? '{}') as Words)) localStorage.removeItem(key);
    }
  } catch {}
  if (!which) for (const fn of cleared) fn();
  tell();
}
