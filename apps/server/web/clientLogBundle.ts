// What Settings → System makes of this device's log (clientLog.ts) to send it: apart, so the first load is without it.
import type { ClientEntry, Window } from './clientLog.ts';

/** The window "the last `minutes` minutes" names at `now` (null minutes: everything kept). Pure. */
export const lastMinutes = (minutes: number | null, now = Date.now()): Window => (minutes === null ? {} : { from: now - minutes * 60_000, to: now });

/** One JSON line per entry, as the host keeps a bundle, after a header saying what's in it. Pure. */
export function asJsonl(list: readonly ClientEntry[], header: Record<string, unknown>): string {
  return [{ kind: 'bundle', ...header, entries: list.length }, ...list].map((e) => JSON.stringify(e)).join('\n') + '\n';
}
