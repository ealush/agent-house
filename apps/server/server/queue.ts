// Durable prompt queue (F22): follow-ups for a session that can't take input
// right now, persisted in the registry under the conversation identity so they
// follow adoption and resume. Core owns typing and turn state; this module owns
// queue state and the flush policy (deliver at the next idle — never into a
// waiting session, where typed text would answer the agent's prompt). It takes
// its runtime as narrow callbacks: the registry on one side, Core's input path
// on the other.
import { IMAGE_PATH } from './imagePaths.ts';
import { couldBe, linesFor, squash, type ConversationMark, type Landing, type Sought } from './feed/landed.ts';
import { devlog } from './devlog.ts';
import type { Registry } from './registry.ts';
import type { WindowView } from './sessions.ts';
import { unwrapMessage, type MessageFrom } from './envelope.ts';

export type LaunchChange = { model?: string; effort?: string };

export type QueueItem = {
  id: string;
  text: string;
  enter: boolean;
  at: number;
  launchChange?: LaunchChange;
  /** Its id is its sender's (an idempotency id), not one ah made up: remembered once delivered. */
  named?: boolean;
  /** Typed in, and its own turn isn't in the agent's conversation as ah reads it (QueueManager.unsent): not queued. It may have arrived all the same, so whoever shows it says that, never that the agent didn't take it. */
  unsent?: boolean;
  /** Times ah typed it again because its conversation never showed it: kept with it, across restarts. */
  retyped?: number;
  /** Where its conversation was when it was first typed, for one typed again: what's written late still counts (never sent out). */
  since?: { mark: ConversationMark; taken?: number[] };
  /** Lists only (Core.queue): who a message ah typed for someone else is from (server/envelope.ts). */
  from?: MessageFrom;
};

const now = () => Math.floor(Date.now() / 1000);

/**
 * Why a session's queue isn't going in now (WindowView.queueHeld): its turn runs (`working`), it
 * asks you something (`prompt`) or shows a sign-in or trust screen (`gate`), its agent is still
 * starting or has left its window (`agent-gone`), or the last one ah typed isn't in its
 * conversation yet (`confirming`).
 */
export type QueueHold = 'working' | 'prompt' | 'gate' | 'starting' | 'agent-gone' | 'confirming';

/** What a held queue waits for, in words (a stuck queue's alert). Pure. */
export function holdWords(reason: QueueHold): string {
  switch (reason) {
    case 'working': return 'Its turn is still going';
    case 'prompt': return 'It asks you something first';
    case 'gate': return 'A screen in front of its prompt needs you first';
    case 'starting': return 'Its agent is still starting';
    case 'agent-gone': return "Its agent isn't running in its window: resume it";
    case 'confirming': return "The last message ah typed in hasn't shown in its conversation yet";
  }
}

/** Who a queued message is from when it isn't you: a session, or the host about one. */
const theirs = (q: QueueItem): MessageFrom | null => q.from ?? unwrapMessage(q.text)?.from ?? null;
/** What ah says itself (an expired question, a wake-up) is about something of its own each time: never one in another's place. */
const sameEvent = (a: MessageFrom | null, b: MessageFrom) => !b.by && a?.kind === 'event' && a.session === b.session && (a.event ?? '') === (b.event ?? '');

/**
 * A freshly (re)started agent is still drawing its UI, and its terminal may not
 * be in raw mode yet: typed text lands in the input but Enter arrives as a bare
 * newline and never submits. Input waits until it has settled.
 */
export function starting(w: Pick<WindowView, 'createdAt'>, t = now()): boolean {
  return t - (w.createdAt || 0) < 5;
}

/** The Core input operations a queue delivery needs. */
export type QueueRuntime = {
  /** Serialize paste + Enter as one operation per session. */
  withInput<T>(uid: string, fn: () => Promise<T>): Promise<T>;
  /** True within the submit grace period after a delivery. */
  justSent(uid: string): boolean;
  /** Record a delivery (starts the grace period). */
  markSent(uid: string): void;
  /** Snapshot the turn start unless one is already open (F39). */
  captureTurnStart(uid: string, text: string): Promise<unknown>;
  /** Type text into the window, submitting with Enter when asked. */
  /** `w`, `id`: the session and the message, for what must hold before typing into it (Core.typeInto). */
  paste(windowId: string, text: string, enter: boolean, w?: WindowView, id?: string): Promise<void>;
  /** Its agent isn't in its window any more, its shell left behind (Core.agentGone): nothing is typed there. */
  agentGone?: (w: WindowView) => boolean;
  /** Its agent takes a message typed during a turn into that turn, at its next step (Preset.midTurnInput). */
  midTurn?: (w: WindowView) => boolean;
  /** Seconds the oldest queued message waits for the turn to end before it goes in mid-turn (`queue.maxWait`; 0: never). */
  maxWait?: () => number;
  /** Apply a validated model/effort switch alongside the delivery. */
  applyLaunchChange(uid: string, change: LaunchChange): void;
  /** Where the window's conversation ends now, or null when its agent has none ah reads. */
  transcriptMark(w: WindowView): Promise<ConversationMark | null>;
  /** For each message ah typed, whether the session's conversation has it after its mark: all that's owed there, asked together (feed/landed.ts). */
  landed(uid: string, sought: Sought[]): Promise<Landing[]>;
  /** The transcript was written a moment ago: the agent may be starting a turn of its own. */
  writing(w: WindowView): Promise<boolean>;
  /** What sits unsent in the window's input box ('' empty, null unreadable). */
  inputBox(windowId: string): Promise<string | null>;
  /** The window's screen holds still a moment (no spinner: the agent isn't working). */
  still(windowId: string): Promise<boolean>;
  /** Empty the window's input box; whether it's empty now. */
  clearInput(windowId: string): Promise<boolean>;
  /** Press Enter in the window (out of tmux's scrollback first). */
  press(windowId: string): Promise<void>;
  /** One of the session's messages moved (into the queue, on its way, into the conversation, not sent). */
  moved?: (uid: string) => void;
};


/** A delivery not yet seen in the transcript, and where to look for it. */
/**
 * `after`: other sessions' messages typed in straight after `item`, into the turn it started
 * (QueueManager.typeTheirs), looked for from the same mark. `seen`: the conversation has it, though
 * its turn still runs (it's settled once that ends). `taken`: turns that were other messages of ah's.
 */
type Unconfirmed = { item: QueueItem; mark: ConversationMark; at: number; taken?: number[]; nudged?: boolean; after?: QueueItem[]; seen?: boolean; lookedAt?: number };

/** An agent's stand-ins for what it was given: a long paste (Claude Code's, Codex's), an image's path. */
const PLACEHOLDER = /\[(?:Pasted text #\d+(?: \+\d+ lines?)?|Pasted Content \d+ chars|Image #\d+)\]/g;

/**
 * Whether the input box holds `text` as ah typed it and nothing else: its words, however
 * the box wrapped them, a long paste or an image as Claude Code shows it ("[Pasted text
 * #1 +12 lines]", "[Image #1]"). Something else in it (your own typing) isn't ah's.
 */
export function boxHolds(box: string, text: string): boolean {
  const shown = squash(box.replace(PLACEHOLDER, ''));
  const typed = squash(text.replace(IMAGE_PATH, ' '));
  const placeheld = box.match(PLACEHOLDER) !== null;
  if (!shown) return placeheld && typed.length > 0;
  return shown === typed || (placeheld && typed.includes(shown));
}

/** How often a follow-up left sitting in the input box is taken back and typed again. */
const STUCK_RETRIES = 3;

/**
 * A typed follow-up is only safe once the agent has taken it. One typed into an
 * agent that had just started a turn of its own sits in the agent's input queue,
 * and an interrupt (Send Now's Escape) throws that away; ah, which removes an item
 * before typing it, would never know. So a delivery is watched until its text shows
 * in the transcript, and put back first in line if the agent settles without it.
 */
const CONFIRM_GRACE_MS = 10_000;

/**
 * The deliveries being watched, one a session. Each is in its session's record too (`ah.delivering`):
 * one whose words never came is still owed, and said, after ah restarts.
 */
class Deliveries {
  private known = new Map<string, Unconfirmed | null>();
  private registry: Registry;
  private moved: (uid: string) => void;
  constructor(registry: Registry, moved: (uid: string) => void) {
    this.registry = registry;
    this.moved = moved;
  }
  get(uid: string): Unconfirmed | undefined {
    if (!this.known.has(uid)) {
      const saved = this.registry.get(uid)?.meta['ah.delivering'] as Unconfirmed | undefined;
      this.known.set(uid, typeof saved?.item?.id === 'string' && typeof saved.item.text === 'string' && saved.mark ? { item: saved.item, mark: saved.mark, at: saved.at, ...(saved.taken ? { taken: saved.taken } : {}) } : null);
    }
    return this.known.get(uid) ?? undefined;
  }
  has(uid: string): boolean {
    return !!this.get(uid);
  }
  set(uid: string, d: Unconfirmed): void {
    this.known.set(uid, d);
    if (this.registry.get(uid)) this.registry.setMeta(uid, 'ah.delivering', { item: d.item, mark: d.mark, at: d.at, ...(d.taken ? { taken: d.taken } : {}) });
    this.moved(uid);
  }
  forget(uid: string): void {
    this.known.delete(uid);
  }
  delete(uid: string): void {
    const had = this.has(uid);
    this.known.set(uid, null);
    if (!had) return;
    if (this.registry.get(uid)) this.registry.setMeta(uid, 'ah.delivering', undefined);
    this.moved(uid);
  }
}

/** While a turn runs, how often and for how long its conversation is looked in for what started it. */
const SEEN_EVERY_MS = 3000;
const SEEN_FOR_MS = 60_000;
/** While a turn runs, how often its conversation is looked in for what's shown as not confirmed. */
const LOOK_AGAIN_MS = 60_000;

/** A message shown as not sent: as it was typed, where its conversation was then, and the turns since that were others of ah's. */
type NotSent = { item: QueueItem; mark: ConversationMark; taken?: number[] };

const sought = ({ item, mark, taken }: { item: QueueItem; mark: ConversationMark; taken?: number[] }): Sought => ({ text: item.text, mark, times: 1 + (item.retyped ?? 0), taken });
const UNSURE: Landing = { landed: 'unsure' };
/** Times a delivery its conversation never showed is typed again before it's shown as not sent. */
const UNSEEN_RETRIES = 1;

/** A message its conversation has, and the turn it's in. */
type Found = { id: string; text: string; turn: number };

/** `u` with the turns that were other messages of ah's, where they'd be taken for one that holds it. */
function without<T extends { item: QueueItem; taken?: number[] }>(u: T, turns: Found[]): T {
  const more = turns.filter((t) => t.id !== u.item.id && !u.taken?.includes(t.turn) && couldBe(t.text, u.item.text)).map((t) => t.turn);
  return more.length ? { ...u, taken: [...(u.taken ?? []), ...more] } : u;
}

/** Slash commands answer on screen and may never reach the transcript as typed. */
export const confirmable = (item: QueueItem) => item.enter && !/^\/[\w-]+(\s|$)/.test(item.text.trimStart()) && linesFor(item.text) !== null;

/** How many delivered message ids a session remembers (QueueManager.noteDelivered). */
export const DELIVERED_KEEP = 64;

/** The ledger with `id` as its newest entry, oldest dropped past `keep`. Pure. */
export function withDelivered(ledger: readonly string[], id: string, keep = DELIVERED_KEEP): string[] {
  return [...ledger.filter((x) => x !== id), id].slice(-keep);
}

export class QueueManager {
  private registry: Registry;
  private rt: QueueRuntime;
  private unconfirmed: Deliveries;
  /** In hand: out of the queue and being typed in, or typed in and being settled (`recover`). */
  private typing = new Map<string, QueueItem>();
  /**
   * Per session: what the agent never took, and ah couldn't take back to type again. Kept in
   * the session's record too (`ah.unsent`), so ah restarting still shows it as not sent.
   */
  private notSent = new Map<string, NotSent[]>();
  /** Item id → times its Enter didn't take and it was taken back out of the box. */
  private stuck = new Map<string, number>();
  /** Items shown as not sent whose Send again is checking their conversation right now. */
  private resending = new Set<string>();
  /** When a session's conversation was last looked in for what's shown as not confirmed. */
  private lookedAgain = new Map<string, number>();
  private graceMs: number;

  constructor(registry: Registry, rt: QueueRuntime, opts: { confirmGraceMs?: number } = {}) {
    this.registry = registry;
    this.unconfirmed = new Deliveries(registry, (uid) => rt.moved?.(uid));
    this.rt = rt;
    this.graceMs = opts.confirmGraceMs ?? CONFIRM_GRACE_MS;
  }

  /** The session's messages shown as not sent: from memory, else from its record (after a restart). */
  private notSentOf(uid: string): NotSent[] {
    const known = this.notSent.get(uid);
    if (known) return known;
    const saved = this.registry.get(uid)?.meta['ah.unsent'];
    const list = Array.isArray(saved) ? (saved as NotSent[]).filter((u) => u && typeof u.item?.id === 'string' && typeof u.item.text === 'string' && u.mark) : [];
    if (list.length) this.notSent.set(uid, list);
    return list;
  }

  /** It's read from its record again: the session came from another machine, or went to one. */
  reread(uid: string): void {
    this.notSent.delete(uid);
    this.unconfirmed.forget(uid);
  }

  private setNotSent(uid: string, list: NotSent[]): void {
    if (list.length) this.notSent.set(uid, list);
    else this.notSent.delete(uid);
    if (this.registry.get(uid)) this.registry.setMeta(uid, 'ah.unsent', list.length ? list : undefined);
    this.rt.moved?.(uid);
  }

  /** A copy of the session's queued items, oldest first. */
  items(uid: string): QueueItem[] {
    return [...((this.registry.get(uid)?.meta['ah.queue'] as QueueItem[] | undefined) ?? [])];
  }

  private store(uid: string, items: QueueItem[]): void {
    this.registry.setMeta(uid, 'ah.queue', items.length ? items : undefined);
    this.rt.moved?.(uid);
  }

  /**
   * Queue an item; returns the new queue length. In the order they came, yours and what ah typed
   * for another session or the host (server/envelope.ts) alike: one of theirs waits behind what you
   * queued before it, and what you queue after it waits behind it, so nothing waits for ever. A
   * newer event about a session takes the place of one about it still waiting: by the time it goes
   * in, only the latest is news, and it keeps the turn the first one had.
   */
  enqueue(uid: string, item: QueueItem): number {
    const items = this.items(uid);
    const from = theirs(item);
    const stale = from?.kind === 'event' ? items.findIndex((q) => sameEvent(theirs(q), from)) : -1;
    if (stale >= 0) {
      devlog.event('queue', { action: 'superseded', uid, items: [items[stale].id], by: item.id });
      items[stale] = item;
      for (let i = items.length - 1; i > stale; i--) if (sameEvent(theirs(items[i]), from!)) items.splice(i, 1);
    } else items.push(item);
    this.store(uid, items);
    devlog.event('queue', { action: 'queued', uid, item: item.id, chars: item.text.length, position: items.indexOf(item) + 1, ...(from ? { from: from.kind } : {}) });
    return items.length;
  }

  /**
   * Remove one item by id for immediate delivery (send-now), or the oldest
   * item when no id is given (ticker flush). Returns the item and what stays
   * queued, or null when the id isn't there. Removal lands before any typing:
   * at-most-once, never a duplicate turn (F16).
   */
  take(uid: string, itemId?: string): { next: QueueItem; rest: QueueItem[] } | null {
    const items = this.items(uid);
    const at = itemId === undefined ? 0 : items.findIndex((q) => q.id === itemId);
    if (at < 0 || at >= items.length) return null;
    const [next] = items.splice(at, 1);
    this.typing.set(uid, next);
    this.store(uid, items);
    return { next, rest: items };
  }

  /**
   * Move one item to position `to` (clamped), the rest keeping their order.
   * Synchronous, like take(), so a delivery never sees a half-moved queue.
   * Returns the new order, or null when the id isn't there (already sent).
   */
  move(uid: string, itemId: string, to: number): QueueItem[] | null {
    const items = this.items(uid);
    const at = items.findIndex((q) => q.id === itemId);
    if (at < 0) return null;
    const [item] = items.splice(at, 1);
    items.splice(Math.max(0, Math.min(items.length, to)), 0, item);
    this.store(uid, items);
    devlog.event('queue', { action: 'moved', uid, item: itemId, to });
    return items;
  }

  /** Put an item back at the front: its delivery failed before anything was typed. */
  requeue(uid: string, item: QueueItem): void {
    this.store(uid, [item, ...this.items(uid).filter((q) => q.id !== item.id)]);
  }

  /** Drop one item or the whole queue; returns what was removed. */
  clear(uid: string, itemId?: string): QueueItem[] {
    const shown = this.notSentOf(uid);
    const kept = itemId ? shown.filter((u) => u.item.id !== itemId) : [];
    if (kept.length !== shown.length) this.setNotSent(uid, kept);
    const before = this.items(uid);
    const rest = itemId ? before.filter((q) => q.id !== itemId) : [];
    const removed = itemId ? before.filter((q) => q.id === itemId) : before;
    this.store(uid, rest);
    if (removed.length) devlog.event('queue', { action: 'removed', uid, items: removed.map((q) => q.id) });
    return removed;
  }

  /** Before typing `item`: where to look for it afterwards (only what can be confirmed). */
  async markFor(w: WindowView, item: QueueItem): Promise<ConversationMark | null> {
    return confirmable(item) ? this.rt.transcriptMark(w).catch(() => null) : null;
  }

  /** What take() handed out is typed in, or back in the queue: no longer in hand. */
  typed(uid: string): void {
    if (this.typing.delete(uid)) this.rt.moved?.(uid);
  }

  /** `item` was typed in: watch for it in the transcript from `mark`. */
  delivered(uid: string, item: QueueItem, mark: ConversationMark | null): void {
    // Typed again into the same conversation: the first one, written late, is this message too.
    const { since, ...typed } = item;
    const from = mark && since && since.mark.file === mark.file ? since : { mark };
    if (from.mark) this.unconfirmed.set(uid, { item: typed, at: Date.now(), ...from, mark: from.mark });
    else this.unconfirmed.delete(uid);
    if (item.named) this.noteDelivered(uid, item.id);
  }

  /**
   * A message the caller named (an idempotency id) was typed into the session. The last
   * DELIVERED_KEEP ids stay in the session's record, so asking again with the same id —
   * a retry after a lost answer, or after a restart — is "delivered", not a second turn.
   */
  noteDelivered(uid: string, id: string): void {
    const r = this.registry.get(uid);
    if (r) this.registry.setMeta(uid, 'ah.delivered', withDelivered((r.meta['ah.delivered'] as string[] | undefined) ?? [], id));
  }

  wasDelivered(uid: string, id: string): boolean {
    return ((this.registry.get(uid)?.meta['ah.delivered'] as string[] | undefined) ?? []).includes(id);
  }

  /**
   * Settle the session's watched delivery: seen in the transcript, it's done;
   * not seen, it goes back first in line (returned). Send Now calls this once its
   * interrupt has landed, which is when held input is gone for good.
   */
  async recover(uid: string): Promise<QueueItem | null> {
    const pending = this.unconfirmed.get(uid);
    if (!pending) return null;
    // In hand while its conversation is read (that takes a moment): still on its way, never in no place.
    this.typing.set(uid, pending.item);
    this.unconfirmed.delete(uid);
    try {
      const { item, after, turns } = await this.find(uid, pending);
      const lost = this.settleAfter(uid, pending, after, turns);
      if (item.landed === 'yes') {
        this.stuck.delete(pending.item.id);
        return lost;
      }
      if (item.landed === 'unsure') {
        this.doubt(uid, pending);
        return lost;
      }
      return this.owe(uid, pending) ?? lost;
    } finally {
      this.typed(uid);
    }
  }

  /**
   * Whether the session's conversation has the watched delivery and those typed in after it.
   * Asked with what's shown as not sent, which may be there by now: one found goes from there, and
   * a turn that was one message is no other's.
   */
  private async find(uid: string, pending?: Unconfirmed): Promise<{ item: Landing; after: Landing[]; turns: Found[] }> {
    const shown = this.notSentOf(uid);
    const typed = pending ? [pending, ...(pending.after ?? []).map((item) => ({ ...pending, item }))] : [];
    const all = [...typed, ...shown];
    if (!all.length) return { item: UNSURE, after: [], turns: [] };
    const found = await this.rt.landed(uid, all.map(sought)).catch(() => all.map(() => UNSURE));
    const there = new Set(shown.filter((_, i) => found[typed.length + i].landed === 'yes').map((u) => u.item.id));
    const turns = all.flatMap((u, i): Found[] => (found[i].landed === 'yes' && found[i].turn !== undefined ? [{ id: u.item.id, text: u.item.text, turn: found[i].turn! }] : []));
    // From what's there now: one added, sent again or let go while this read stays as it is.
    const now = this.notSentOf(uid);
    const left = now.filter((u) => !there.has(u.item.id)).map((u) => without(u, turns));
    if (left.length !== now.length || left.some((u, i) => u !== now[i])) this.setNotSent(uid, left);
    if (pending) pending.taken = without(pending, turns.filter((t) => there.has(t.id))).taken;
    return { item: found[0], after: found.slice(1, typed.length), turns };
  }

  /** It may be in the conversation, in a turn that says more, or one ah can't read: shown as not confirmed, to send again by hand. */
  private doubt(uid: string, { item, mark, taken }: NotSent): void {
    console.warn(`queue: can't tell whether ${uid}'s follow-up is in its conversation; shown as not confirmed`);
    devlog.event('queue', { action: 'not-sent', uid, item: item.id, why: 'a turn holds it with more around it, or the conversation could not be read' });
    this.showNotSent(uid, { item, mark, taken });
  }

  private showNotSent(uid: string, { item, mark, taken }: NotSent): void {
    this.setNotSent(uid, [...this.notSentOf(uid).filter((u) => u.item.id !== item.id), { item, mark, ...(taken?.length ? { taken } : {}) }]);
  }

  /**
   * A delivery its conversation never showed: back first in line (returned), or, typed again
   * once already, shown as not sent. Typed a third time it would tell no more: the
   * conversation ah reads may not be the one the agent writes (an agent that couldn't resume
   * its own started another). Counted on the item itself: it goes with the session's queue,
   * and survives ah restarting.
   */
  private owe(uid: string, { item: owed, mark, taken }: NotSent): QueueItem | null {
    const again = owed.retyped ?? 0;
    if (again >= UNSEEN_RETRIES) {
      console.warn(`queue: ${uid}'s follow-up still isn't in its conversation after it was typed again; shown as not sent`);
      devlog.event('queue', { action: 'not-sent', uid, item: owed.id, why: 'never reached the conversation, typed again' });
      this.showNotSent(uid, { item: owed, mark, taken });
      return null;
    }
    const item: QueueItem = { ...owed, retyped: again + 1, since: { mark, ...(taken?.length ? { taken } : {}) } };
    console.warn(`queue: ${uid}'s delivered follow-up never reached the conversation; it's queued again`);
    devlog.event('queue', { action: 'requeued', uid, item: item.id, why: 'never reached the conversation' });
    this.requeue(uid, item);
    return item;
  }

  /**
   * The messages typed in after a watched delivery (`after`), once the agent has had them:
   * each its conversation doesn't show goes back in line, in the order they went in, ahead of
   * what was queued since (an interrupt threw away what the agent held). The first of those.
   */
  private settleAfter(uid: string, pending: Unconfirmed, found: Landing[], turns: Found[]): QueueItem | null {
    const after = pending.after ?? [];
    pending.after = undefined;
    let first: QueueItem | null = null;
    for (const [i, item] of [...after.entries()].reverse()) {
      const typed = without({ item, mark: pending.mark, taken: pending.taken }, turns);
      if (found[i].landed === 'unsure') this.doubt(uid, typed);
      else if (found[i].landed === 'no') first = this.owe(uid, typed) ?? first;
    }
    pending.taken = without(pending, turns).taken;
    return first;
  }

  /**
   * Watched deliveries into sessions that have settled since: an agent idle a
   * while after the delivery has taken whatever it was going to. One still in
   * the input box as typed (its Enter didn't take: the agent drawing its turn's
   * end, a paste still being taken in) is taken back out and queued first again,
   * so the queue never shows it sent while it sits there unsent; after
   * STUCK_RETRIES it's left in the box. Anything else there isn't ah's to touch.
   */
  async confirmDeliveries(windows: WindowView[]): Promise<void> {
    const asked = new Set<string>();
    for (const w of windows) {
      const pending = this.unconfirmed.get(w.uid);
      if (!pending) continue;
      // Read while it works, the transcript grows by megabytes: settled once it stops. In its first
      // minute it's looked in for this one all the same, so it isn't shown as on its way once there.
      if (w.status === 'busy' || w.status === 'waiting') {
        await this.look(w.uid, pending);
        continue;
      }
      await this.rt.withInput(w.uid, async () => {
        if (this.unconfirmed.get(w.uid) !== pending) return;
        // What went in after it is settled first, once the agent has settled: by then it has
        // taken every message it held (at its next tool call, or as its next turn).
        const behind = !!pending.after?.length;
        if (behind && (Date.now() - pending.at < this.graceMs || (await this.rt.writing(w).catch(() => true)))) return;
        const { item, after, turns } = await this.find(w.uid, pending);
        asked.add(w.uid);
        if (behind) this.settleAfter(w.uid, pending, after, turns);
        Object.assign(w, { queued: this.items(w.uid).length, unsent: this.unsent(w.uid).length });
        if (item.landed === 'yes') {
          this.unconfirmed.delete(w.uid);
          this.stuck.delete(pending.item.id);
          devlog.event('queue', { action: 'confirmed', uid: w.uid, item: pending.item.id, afterMs: Date.now() - pending.at });
          return;
        }
        if (Date.now() - pending.at < this.graceMs || (await this.rt.writing(w).catch(() => true))) return;
        // A turn has it with more around it: whether that's this one, only you can tell. Not typed
        // again, no Enter pressed, once nothing it holds can still go in.
        if (item.landed === 'unsure') {
          if (!(await this.rt.still(w.id).catch(() => false))) return;
          this.doubt(w.uid, pending);
          this.unconfirmed.delete(w.uid);
          this.stuck.delete(pending.item.id);
          w.unsent = this.unsent(w.uid).length;
          return;
        }
        const box = await this.rt.inputBox(w.id).catch(() => null);
        // A first message (no conversation when it went in, none now): whether it was taken can't
        // be read from one. Only what shows counts: still in a box ah reads (typed again, below), or
        // one more Enter where it can't read the box (Grok's start screen took the first). Past
        // that it was delivered, never typed again or "not sent" on no evidence (an agent whose
        // conversation ah can't find).
        if (pending.mark.file === null && !(box !== null && box !== '' && boxHolds(box, pending.item.text)) && !(box === null && !pending.nudged)) {
          this.unconfirmed.delete(w.uid);
          this.stuck.delete(pending.item.id);
          devlog.event('queue', { action: 'confirmed', uid: w.uid, item: pending.item.id, afterMs: Date.now() - pending.at, unread: true });
          return;
        }
        if (box !== '') {
          const tries = this.stuck.get(pending.item.id) ?? 0;
          if (box !== null && boxHolds(box, pending.item.text) && tries < STUCK_RETRIES && (await this.rt.clearInput(w.id).catch(() => false))) {
            this.stuck.set(pending.item.id, tries + 1);
            devlog.event('queue', { action: 'requeued', uid: w.uid, item: pending.item.id, why: 'sat in the input box unsent', retry: tries + 1 });
            console.warn(`queue: ${w.uid}'s follow-up sat in the input box unsent (Enter didn't take); taken back out and queued first again (${tries + 1}/${STUCK_RETRIES})`);
            this.requeue(w.uid, pending.item);
            this.unconfirmed.delete(w.uid);
            w.queued += 1;
            return;
          }
          // A box ah can't read (most agents but Claude Code's): an Enter lost on the way
          // (a redraw, a paste still being taken in) left it there, or it's gone. One more
          // Enter sends what's there and does nothing to an empty box.
          if (box === null && !pending.nudged) {
            if (!(await this.rt.still(w.id).catch(() => false))) return;
            await this.rt.press(w.id);
            pending.nudged = true;
            pending.at = Date.now();
            devlog.event('queue', { action: 'enter-again', uid: w.uid, item: pending.item.id });
            console.warn(`queue: ${w.uid}'s message isn't in its conversation yet; pressed Enter again`);
            // A first message: nothing after this Enter could say more, so it's delivered now,
            // not held another grace with the next message waiting behind it.
            if (pending.mark.file === null) this.unconfirmed.delete(w.uid);
            return;
          }
          // Still not seen, and it can't be typed again safely (whatever's in the box would
          // go in twice): said, not dropped. It shows as not sent, to send again or let go.
          console.warn(`queue: ${w.uid}'s message never reached its conversation (${box === null ? 'its box unreadable' : boxHolds(box, pending.item.text) ? `still in the box after ${tries} retries` : 'other text in the box'}); shown as not sent`);
          // There first, then no longer on its way: never in neither.
          this.showNotSent(w.uid, pending);
          this.unconfirmed.delete(w.uid);
          this.stuck.delete(pending.item.id);
          devlog.event('queue', { action: 'not-sent', uid: w.uid, item: pending.item.id, why: box === null ? 'box unreadable' : boxHolds(box, pending.item.text) ? 'still in the box' : 'other text in the box' });
          w.unsent = this.unsent(w.uid).length;
          return;
        }
        // A turn whose status never said so (one the agent started itself) animates its
        // spinner: what it holds still goes in when that turn ends. Typed twice, it'd be
        // two turns.
        if (!(await this.rt.still(w.id).catch(() => false))) return;
        await this.recover(w.uid);
        w.queued = this.items(w.uid).length;
        // Or not sent, when it had been typed again already.
        w.unsent = this.unsent(w.uid).length;
      });
    }
    // One shown as not confirmed that the conversation has now (sent by hand from the
    // terminal, or with the next message), or had all along by a rule ah has learnt since, isn't
    // one any more. While it works its conversation grows by megabytes: looked in now and then.
    for (const w of windows) {
      if (asked.has(w.uid) || !this.notSentOf(w.uid).length) continue;
      const t = Date.now();
      if (w.status === 'busy' && t - (this.lookedAgain.get(w.uid) ?? 0) < LOOK_AGAIN_MS) continue;
      this.lookedAgain.set(w.uid, t);
      await this.find(w.uid, this.unconfirmed.get(w.uid));
      w.unsent = this.unsent(w.uid).length;
    }
  }

  /** Messages typed into the session that its conversation never showed, oldest first. */
  unsent(uid: string): QueueItem[] {
    return this.notSentOf(uid).map((u) => ({ ...u.item, unsent: true }));
  }

  /**
   * One shown as not sent goes back first in line, to be sent again: 'queued'. One its
   * conversation has by now went in after all, and typed again it'd be a second turn: it's
   * let go instead, 'landed'. Null when it isn't one.
   */
  async sendAgain(uid: string, itemId: string): Promise<'queued' | 'landed' | null> {
    const one = this.notSentOf(uid).find((u) => u.item.id === itemId);
    // A second Send again while its conversation is checked finds it on its way, never
    // queues it twice.
    if (!one || this.resending.has(itemId)) return null;
    this.resending.add(itemId);
    try {
      // Left where it is (on disk) while that's read: a restart meanwhile can't lose it.
      const [first, ...rest] = [one, ...this.notSentOf(uid).filter((u) => u !== one)].map(sought);
      const pending = this.unconfirmed.get(uid);
      const found = await this.rt.landed(uid, [first, ...(pending ? [sought(pending)] : []), ...rest]).catch(() => [UNSURE]);
      // Let go of meanwhile (from another device): gone, not brought back.
      const shown = this.notSentOf(uid);
      if (!shown.some((u) => u.item.id === itemId)) return null;
      const left = shown.filter((u) => u.item.id !== itemId);
      // Not sure is no reason to hold it back: sending it again is your word.
      if (found[0].landed === 'yes') {
        const turn = found[0].turn;
        this.setNotSent(uid, turn === undefined ? left : left.map((u) => without(u, [{ id: itemId, text: one.item.text, turn }])));
        devlog.event('queue', { action: 'landed-after-all', uid, item: itemId });
        return 'landed';
      }
      // Sent again at your word: counted afresh. Out of "not sent" and into the queue in one
      // write: a crash between two would lose it from both.
      const { retyped: _retyped, unsent: _unsent, since: _since, ...item } = one.item;
      if (left.length) this.notSent.set(uid, left);
      else this.notSent.delete(uid);
      this.registry.setMetas(uid, { 'ah.unsent': left.length ? left : undefined, 'ah.queue': [item, ...this.items(uid).filter((q) => q.id !== item.id)] });
      return 'queued';
    } finally {
      this.resending.delete(itemId);
    }
  }

  private async look(uid: string, pending: Unconfirmed): Promise<void> {
    const t = Date.now();
    if (pending.seen || t - pending.at > SEEN_FOR_MS || t - (pending.lookedAt ?? 0) < SEEN_EVERY_MS) return;
    pending.lookedAt = t;
    if ((await this.find(uid, pending)).item.landed === 'yes') {
      pending.seen = true;
      this.rt.moved?.(uid);
    }
  }

  /** What was typed in and isn't in the conversation yet: neither queued nor there, so said (`WindowView.delivering`). */
  delivering(uid: string): QueueItem | null {
    const p = this.unconfirmed.get(uid);
    return this.typing.get(uid) ?? (p && !p.seen ? p.item : null);
  }

  /** A delivery to the session is still waiting to be seen in its conversation. */
  watching(uid: string): boolean {
    return this.unconfirmed.has(uid);
  }

  /** The delivery to the session still waiting to be seen in its conversation, as it was sent. */
  watched(uid: string): QueueItem | null {
    return this.unconfirmed.get(uid)?.item ?? null;
  }

  /** The watched delivery, when it went in (`at`), and how to look for it (`sought`, first; then those typed in after it). */
  watchedDelivery(uid: string): { item: QueueItem; at: number; sought: Sought[] } | null {
    const u = this.unconfirmed.get(uid);
    return u ? { item: u.item, at: u.at, sought: [u, ...(u.after ?? []).map((item) => ({ ...u, item }))].map(sought) } : null;
  }

  /** Forget a session's watched delivery (it ended, or was replaced). */
  forget(uid: string): void {
    this.unconfirmed.delete(uid);
    this.setNotSent(uid, []);
  }

  /** When the oldest of the session's queue was queued (epoch seconds), or null when it's empty. */
  oldest(uid: string): number | null {
    const items = this.items(uid);
    return items.length ? Math.min(...items.map((q) => q.at || now())) : null;
  }

  /**
   * Type the oldest queued item into every session that went idle. Waiting
   * sessions are skipped on purpose: they are blocked on a prompt, and an
   * older follow-up must not answer it — an explicit send delivers there.
   * Every session with a queue it doesn't type into says why (`queueHeld`).
   */
  async deliverDue(windows: WindowView[]): Promise<void> {
    const t0 = now();
    for (const w of windows) {
      w.queueHeld = null;
      if (!w.queued) continue;
      const hold = (reason: QueueHold) => {
        const since = this.oldest(w.uid);
        w.queueHeld = since === null ? null : { reason, since };
      };
      if (w.status === 'busy') {
        hold('working');
        // Waited long enough for a turn that may run for hours: into the turn, for an agent that
        // takes it at its next step (Claude Code folds it in after its next tool call).
        if (this.dueMidTurn(w, t0)) await this.rt.withInput(w.uid, () => this.midTurn(w, hold));
        continue;
      }
      if (w.status === 'waiting') {
        hold(w.ask?.gate ? 'gate' : 'prompt');
        continue;
      }
      if (starting(w, t0)) {
        hold('starting');
        continue;
      }
      // An agent session whose agent is gone, its shell left behind: a follow-up typed now
      // would run as a command there. It waits for an agent in the window.
      if (this.rt.agentGone?.(w)) {
        hold('agent-gone');
        continue;
      }
      await this.rt.withInput(w.uid, async () => {
        if (this.rt.justSent(w.uid)) return hold('working');
        // Idle by its status, but its transcript is being written: a turn of its own
        // (a background task reporting back) is starting, and what's typed now would
        // wait in its input queue. Next tick.
        if (await this.rt.writing(w).catch(() => false)) return hold('working');
        // The one before it isn't confirmed yet: settle that first, in order.
        if (this.unconfirmed.has(w.uid)) return hold('confirming');
        if (await this.typeFirst(w, false)) w.status = 'busy';
        if (w.queued) hold('working');
      });
    }
  }

  /** The session's oldest message has waited past `maxWait` behind a turn its agent takes messages into. */
  private dueMidTurn(w: WindowView, t0: number): boolean {
    const wait = this.rt.maxWait?.() ?? 0;
    const oldest = this.oldest(w.uid);
    return wait > 0 && oldest !== null && t0 - oldest >= wait && !!this.rt.midTurn?.(w) && !starting(w, t0) && !this.rt.agentGone?.(w);
  }

  /**
   * Into a running turn: only where its prompt box shows and is empty. Text there is yours
   * (half typed in the terminal) and isn't ah's to send; no box is a dialog in front of it,
   * which typed text would answer. The one before it not in the conversation yet, it waits for that.
   */
  private async midTurn(w: WindowView, hold: (reason: QueueHold) => void): Promise<void> {
    if (this.rt.justSent(w.uid)) return;
    // The message that started this turn is still watched (deliveries are settled once a turn
    // ends): in its conversation by now, it's done, read once rather than at the turn's end.
    const pending = this.unconfirmed.get(w.uid);
    if (pending) {
      // Others typed in behind it are settled with it once the turn ends (confirmDeliveries).
      if (pending.after?.length || (await this.find(w.uid, pending)).item.landed !== 'yes') return;
      this.unconfirmed.delete(w.uid);
      this.stuck.delete(pending.item.id);
      devlog.event('queue', { action: 'confirmed', uid: w.uid, item: pending.item.id, afterMs: Date.now() - pending.at, midTurn: true });
    }
    // Only what can be watched for in its conversation, and nothing that switches its model:
    // a slash command or a switch is the next turn's.
    const first = this.items(w.uid)[0];
    if (!first || !confirmable(first) || first.launchChange) return;
    if ((await this.rt.inputBox(w.id).catch(() => null)) !== '') return;
    const waited = now() - (this.oldest(w.uid) ?? now());
    if (await this.typeFirst(w, true)) devlog.event('queue', { action: 'mid-turn', uid: w.uid, waited });
    if (w.queued) hold('working');
  }

  /**
   * One about to be typed again whose first copy the conversation has by now, written late: done,
   * and out of the queue. Not sure it has: shown as not confirmed. Typed again it could go in twice.
   */
  private async wroteLate(w: WindowView, item: QueueItem): Promise<boolean> {
    if (!item.since) return false;
    const was = { item, ...item.since };
    const [{ landed }] = await this.rt.landed(w.uid, [sought(was)]).catch(() => [UNSURE]);
    if (landed === 'no') return false;
    // Let go of meanwhile: gone, not brought back.
    if (!this.items(w.uid).some((q) => q.id === item.id)) return true;
    if (landed === 'unsure') this.doubt(w.uid, was);
    else devlog.event('queue', { action: 'landed-after-all', uid: w.uid, item: item.id });
    this.store(w.uid, this.items(w.uid).filter((q) => q.id !== item.id));
    Object.assign(w, { queued: this.items(w.uid).length, unsent: this.unsent(w.uid).length });
    return true;
  }

  /**
   * Types the session's first queued message, and watches for it in its conversation.
   * `midTurn`: into a running turn, which isn't a new one (no turn snapshot). Whether
   * anything reached the window.
   */
  private async typeFirst(w: WindowView, midTurn: boolean): Promise<boolean> {
    const first = this.items(w.uid)[0];
    if (!first || (await this.wroteLate(w, first))) return false;
    const mark = await this.markFor(w, first);
    // The turn's snapshot first (it can take seconds), with the follow-up still in
    // the queue on disk: a restart meanwhile delivers it after, rather than lose it.
    if (first.enter && !midTurn) await this.rt.captureTurnStart(w.uid, first.text);
    const taken = this.take(w.uid, first.id);
    if (!taken) return false;
    const { next, rest } = taken;
    this.rt.markSent(w.uid);
    try {
      await this.rt.paste(w.id, next.text, next.enter, w, next.id);
      this.delivered(w.uid, next, mark);
      devlog.event('queue', { action: 'delivered', uid: w.uid, ...(midTurn ? { midTurn } : {}), item: next.id, window: w.id, chars: next.text.length, left: rest.length, watched: !!mark });
      if (next.launchChange) this.rt.applyLaunchChange(w.uid, next.launchChange);
      if (theirs(next) && this.rt.midTurn?.(w)) await this.typeTheirs(w);
    } catch (err) {
      console.error(`queue delivery to ${w.id} failed:`, err);
      devlog.event('queue', { action: 'failed', uid: w.uid, item: next.id, window: w.id, typed: (err as { typed?: boolean }).typed !== false, error: (err as Error).message });
      // Nothing reached the window: the follow-up is still owed, so it goes
      // back first in line. Once any text landed it stays delivered (never twice).
      if ((err as { typed?: boolean }).typed === false) {
        this.requeue(w.uid, next);
        w.queued = rest.length + 1;
        return false;
      }
      if (next.named) this.noteDelivered(w.uid, next.id);
    } finally {
      this.typed(w.uid);
    }
    w.queued = this.items(w.uid).length;
    return true;
  }

  /**
   * Other sessions' messages queued straight after one of theirs that just went in: typed in
   * behind it, each as it was sent (its sender's card in the chat), for an agent that takes
   * them into the turn it started. Ten reports from a Chief go in together, not one a turn.
   * Each only into an empty box; one that doesn't empty in time leaves the rest queued.
   * Watched with the first (`after`): one the agent never takes goes back in line.
   */
  private async typeTheirs(w: WindowView): Promise<void> {
    const pending = this.unconfirmed.get(w.uid);
    if (!pending) return;
    for (;;) {
      const next = this.items(w.uid)[0];
      if (!next || !theirs(next) || !confirmable(next) || !(await this.boxEmpties(w.id))) return;
      if (!this.take(w.uid, next.id)) return;
      try {
        await this.rt.paste(w.id, next.text, next.enter, w, next.id);
      } catch (err) {
        console.error(`queue delivery to ${w.id} failed:`, err);
        devlog.event('queue', { action: 'failed', uid: w.uid, item: next.id, window: w.id, typed: (err as { typed?: boolean }).typed !== false, error: (err as Error).message });
        if ((err as { typed?: boolean }).typed === false) return this.requeue(w.uid, next);
        if (next.named) this.noteDelivered(w.uid, next.id);
        return;
      } finally {
        this.typed(w.uid);
      }
      this.rt.markSent(w.uid);
      (pending.after ??= []).push(next);
      if (next.named) this.noteDelivered(w.uid, next.id);
      devlog.event('queue', { action: 'delivered', uid: w.uid, item: next.id, window: w.id, chars: next.text.length, with: pending.item.id });
    }
  }

  /** Whether the window's prompt box is empty within a few seconds (the last message still going in). */
  private async boxEmpties(windowId: string): Promise<boolean> {
    for (let i = 0; i < 15; i++) {
      if ((await this.rt.inputBox(windowId).catch(() => null)) === '') return true;
      await new Promise((r) => setTimeout(r, 200));
    }
    return false;
  }
}