// How a session's run ended: one place says it, for Interruptions and Recovery alike. A session
// lives more than once (resumed, moved back), so a mark on it names the life it was made in, and
// says nothing about a later one.
import { randomUUID } from 'node:crypto';
import type { SessionRecord } from './registry.ts';

export const INTERRUPTED = 'ah.interrupted';
type Marked = Pick<SessionRecord, 'meta'>;

/** The life a session is in, or was in last. None on one that hasn't been started since ah kept it. */
export const lifeOf = (r: Marked | undefined): string | undefined => r?.meta['ah.life'] as string | undefined;
export const newLife = () => randomUUID().slice(0, 8);

/** The mark that this life is ended on purpose, and by whom: `you`, a caller's tag, or `move`. */
export const endMark = (r: Marked | undefined, by: string) => ({ by, life: lifeOf(r) });

export function endedBy(r: Marked): string | null {
  const m = r.meta['ah.endedBy'];
  // (A plain word: an older ah's.)
  const { by, life } = typeof m === 'string' ? { by: m, life: undefined } : ((m ?? {}) as { by?: unknown; life?: unknown });
  return typeof by === 'string' && life === lifeOf(r) ? by : null;
}

/** The other host it was moved to when this life was over (server/migrate); null once it has run here again. */
export function movedOf(r: Marked & Pick<SessionRecord, 'endedAt'>): { host: string; uid: string; at: number } | null {
  const m = r.meta['ah.movedTo'] as { host?: unknown; uid?: unknown; at?: unknown; life?: unknown } | undefined;
  if (!m || typeof m.host !== 'string' || typeof m.uid !== 'string' || m.life !== lifeOf(r)) return null;
  const at = typeof m.at === 'number' ? m.at : 0;
  // Of a time when no life had a name: it ran here since, if it ended after that.
  return !m.life && at && (r.endedAt ?? 0) > at ? null : { host: m.host, uid: m.uid, at };
}

/** Somebody meant this life to end here: its end is no crash, whatever it was doing. */
export const meant = (r: Marked & Pick<SessionRecord, 'endedAt'>): boolean => endedBy(r) !== null || movedOf(r) !== null;

/**
 * `cut`: it was cut off (server/interruptions says by what), and may be brought back. `left`: ended, by a
 * person, a session, its window closed at rest, or its interruption dismissed. `closing`: that, its window
 * still there. `moving`: stopped for a move that can still come to nothing. `away`: it goes on elsewhere.
 * `gone`: ah doesn't know it any more. Null while it runs.
 */
export type Ending = 'cut' | 'left' | 'closing' | 'moving' | 'away' | 'gone' | null;

/** `here`: it's a session of this machine. */
export function endingOf(r: SessionRecord | undefined, here: boolean): Ending {
  if (!r) return 'gone';
  if (!here) return 'away';
  if (r.lifecycle !== 'ended') return endedBy(r) ? 'closing' : null;
  if (movedOf(r)) return 'away';
  if (r.meta[INTERRUPTED]) return 'cut';
  return endedBy(r) === 'move' ? 'moving' : 'left';
}
