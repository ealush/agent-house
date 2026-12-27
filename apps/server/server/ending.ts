// How a session's run ended: one place says it, for Interruptions and Recovery alike. A session
// lives more than once (resumed, moved back), so a mark on it names the life it was made in, and
// says nothing about a later one.
import { randomUUID } from 'node:crypto';
import type { SessionRecord } from './registry.ts';

export const INTERRUPTED = 'ah.interrupted';
/** The life that was cut off, once its interruption was forgotten for its age: that's nobody's end. */
export const CUT = 'ah.cut';
type Marked = Pick<SessionRecord, 'meta'>;
type Ran = Marked & Pick<SessionRecord, 'lifecycle' | 'endedAt'>;
type SetMeta = (uid: string, key: string, value: unknown) => void;

/** The life a session is in, or was in last. None on one that hasn't been started since ah kept it. */
export const lifeOf = (r: Marked | undefined): string | undefined => r?.meta['ah.life'] as string | undefined;
export const newLife = () => randomUUID().slice(0, 8);

/** The mark that this life is ended on purpose, and by whom: `you`, a caller's tag, or `move`. */
export const endMark = (r: Marked | undefined, by: string) => ({ by, life: lifeOf(r) });

/**
 * Ends it on purpose. Marked first, so its end finds the mark. A window that's gone when `close` fails is
 * ended all the same: somebody else's End was first, or it went by itself. One still there runs on without
 * the mark, unless another End put it on: that one's to take back.
 */
export async function endOnPurpose(registry: { get(uid: string): Marked | undefined; setMeta: SetMeta }, uid: string, by: string, close: () => Promise<unknown>, gone: () => Promise<boolean>): Promise<void> {
  const r = registry.get(uid);
  const mine = !r || endedBy(r) === null;
  if (mine) registry.setMeta(uid, 'ah.endedBy', endMark(r, by));
  try {
    await close();
  } catch (err) {
    if (await gone().catch(() => false)) return;
    if (mine) registry.setMeta(uid, 'ah.endedBy', undefined);
    throw err;
  }
}

/** Its interruption is too old to offer. It was cut off all the same. */
export const stillCut = (r: Marked | undefined) => ({ life: lifeOf(r) });
const wasCut = (r: Marked): boolean => {
  const m = r.meta[CUT] as { life?: unknown } | undefined;
  return !!m && m.life === lifeOf(r);
};

export function endedBy(r: Marked): string | null {
  const m = r.meta['ah.endedBy'];
  // (A plain word: an older ah's.)
  const { by, life } = typeof m === 'string' ? { by: m, life: undefined } : ((m ?? {}) as { by?: unknown; life?: unknown });
  return typeof by === 'string' && life === lifeOf(r) ? by : null;
}

/** The other host it was moved to when this life was over (server/migrate); null while it runs here, and once it has again. */
export function movedOf(r: Ran): { host: string; uid: string; at: number } | null {
  if (r.lifecycle !== 'ended') return null;
  const m = r.meta['ah.movedTo'] as { host?: unknown; uid?: unknown; at?: unknown; life?: unknown } | undefined;
  if (!m || typeof m.host !== 'string' || typeof m.uid !== 'string' || m.life !== lifeOf(r)) return null;
  const at = typeof m.at === 'number' ? m.at : 0;
  // Of a time when no life had a name: it ran here since, if it ended after that.
  return !m.life && at && (r.endedAt ?? 0) > at ? null : { host: m.host, uid: m.uid, at };
}

/** Somebody meant this life to end here: its end is no crash, whatever it was doing. */
export const meant = (r: Ran): boolean => endedBy(r) !== null || movedOf(r) !== null;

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
  const by = endedBy(r);
  if (by === null && wasCut(r)) return 'cut';
  return by === 'move' ? 'moving' : 'left';
}
