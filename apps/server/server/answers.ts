// One answer per prompt. Approving is typing keys into an agent, and the screen goes on
// showing the prompt for a moment after it's answered (the agent hasn't redrawn, its
// hook hasn't fired): a second tap, a second device, or a notification acted on late
// would type the keys again — into whatever comes next. The guard remembers which
// prompt (by its fingerprint, WindowView.askId) each session was just answered on, and
// refuses another answer to it until a pass sees the session leave that prompt, or a
// few seconds have passed (an agent can ask the very same thing again). A prompt ah
// couldn't read has no fingerprint, and isn't held: two of those can't be told apart.
//
// Two requests cut off by their window may show the same rows and still ask for different
// things. Nothing on the screen tells them apart, but that the first was answered: so a
// session's answers are counted, and the count is part of a request's id. It moves on only
// after an answer went in, once a pass sees the request gone or the hold is over; never for
// a redraw, however often. An id from before is no request's any more, and stays refused, also
// for a tap that was looked at while the hold stood and is checked once it's over. One the agent took
// no notice of gets a new id too: whoever sees it there still can answer it again.
//
// Pure state: the caller passes the time and the windows it read, and keeps the count.
import { createHash } from 'node:crypto';

/** How long an answer holds without a pass seeing the prompt go. */
export const ANSWER_HOLD_MS = 4_000;

/** `typing`: its keys are still going in, and the screen may be anything. `counts`: a request to approve, whose id is never good again. `after`: it took the place of one that was answered, whose id is spent. */
type Held = { askId: string | null; at: number; typing?: true; counts?: true; after?: true };

/** Where a session's count is kept over a restart. */
export type Count = { get(uid: string): number; set(uid: string, n: number): void };

const counted = (askId: string | null, n: number) => (askId === null || !n ? askId : createHash('sha256').update(`${askId}\0${n}`).digest('hex').slice(0, 16));

export class AnswerGuard {
  private held = new Map<string, Held>();
  private counts = new Map<string, number>();
  /** The ids of requests that were answered: spent, whatever a pass read before the count went on. */
  private spent = new Map<string, Set<string>>();
  private kept?: Count;
  constructor(kept?: Count) {
    this.kept = kept;
  }

  private count(uid: string): number {
    let n = this.counts.get(uid);
    if (n === undefined) this.counts.set(uid, (n = this.kept?.get(uid) ?? 0));
    return n;
  }

  /**
   * True, and the prompt counts as answered, if it hasn't been answered already. `typing`: until `typed` is told, or it's
   * released. `counts`: as for `id`. Of those an answered id stays refused after the hold too: whoever brings it looked
   * before the count went on, and what's there by now is another request.
   */
  claim(uid: string, askId: string | null, now: number, { typing = false, counts = true } = {}): boolean {
    if (askId === null) return true;
    const h = this.held.get(uid);
    if (h && h.askId === askId && (h.typing || h.counts || now - h.at < ANSWER_HOLD_MS)) return false;
    if (counts && this.spent.get(uid)?.has(askId)) return false;
    if (h) this.spend(uid, h);
    this.held.set(uid, { askId, at: now, ...(typing ? { typing: true as const } : {}), ...(counts ? { counts: true as const } : {}), ...(h?.counts || h?.after ? { after: true as const } : {}) });
    // A restart in between doesn't bring the answered one's id back.
    this.kept?.set(uid, this.count(uid) + 1);
    return true;
  }

  /** Its keys are in: from now on it may be seen to go. */
  typed(uid: string, askId: string | null, now: number): void {
    const h = this.held.get(uid);
    if (h?.askId !== askId) return;
    const { typing: _, ...held } = h;
    this.held.set(uid, { ...held, at: now });
  }

  /** The keys never went out: the prompt is still unanswered. */
  release(uid: string, askId: string | null): void {
    const h = this.held.get(uid);
    if (h?.askId !== askId) return;
    this.held.delete(uid);
    // The one before it was answered: were its words asked again under this count, they'd be refused for good.
    if (h.after) this.counts.set(uid, this.count(uid) + 1);
    this.kept?.set(uid, this.count(uid));
  }

  /** The id of what a session asks, by what is asked: a pass's, before anyone is told of it. `counts`: a request to approve; a question is the same one while its steps are answered. */
  id(uid: string, asks: string | null, now: number, counts = true): string | null {
    const h = this.held.get(uid);
    if (h && !h.typing && (this.idNow(uid, asks, counts) !== h.askId || now - h.at >= ANSWER_HOLD_MS)) {
      this.held.delete(uid);
      this.spend(uid, h);
      this.counts.set(uid, this.count(uid) + 1);
    }
    return this.idNow(uid, asks, counts);
  }

  private spend(uid: string, { askId, counts }: Held): void {
    if (counts && askId !== null) this.spent.set(uid, (this.spent.get(uid) ?? new Set()).add(askId));
  }

  /** The same for a look between two passes: it changes nothing. */
  idNow(uid: string, asks: string | null, counts = true): string | null {
    return counts ? counted(asks, this.count(uid)) : asks;
  }

  /** The sessions that have a window: what is known of any other goes. */
  forget(live: ReadonlySet<string>): void {
    for (const known of [this.held, this.counts, this.spent]) for (const uid of known.keys()) if (!live.has(uid)) known.delete(uid);
  }
}
