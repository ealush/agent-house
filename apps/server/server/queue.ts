// Durable prompt queue (F22): follow-ups for a session that can't take input
// right now, persisted in the registry under the conversation identity so they
// follow adoption and resume. Core owns typing and turn state; this module owns
// queue state and the flush policy (deliver at the next idle — never into a
// waiting session, where typed text would answer the agent's prompt). It takes
// its runtime as narrow callbacks: the registry on one side, Core's input path
// on the other.
import { BoxHeld, PromptUp } from './tmux.ts';
import { IMAGE_PATH } from './imagePaths.ts';
import { copiesBefore, couldBe, lengthAt, linesFor, squash, type ConversationMark, type Landing, type Sought } from './feed/landed.ts';
import { devlog } from './devlog.ts';
import type { Registry } from './registry.ts';
import type { WindowView } from './sessions.ts';
import { settingUp } from './checkouts/setupModel.ts';
import { unwrapMessage, type MessageFrom } from './envelope.ts';
import { Removed } from './removed.ts';

export type LaunchChange = { model?: string; effort?: string };

/** Where in its conversation to look for a message: Sought's own `mark`, `taken` and `beside`. */
type Place = Pick<Sought, 'mark' | 'taken' | 'beside'>;
const placed = ({ mark, taken, beside }: Place): Place => ({ mark, ...(taken?.length ? { taken } : {}), ...(beside ? { beside } : {}) });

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
  since?: Place;
  /** Yours, said while its agent was at a usage limit: it goes in ahead of those that wait for the reset (never sent out). */
  past?: true;
  /** Lists only (Core.queue): who a message ah typed for someone else is from (server/envelope.ts). */
  from?: MessageFrom;
};

const now = () => Math.floor(Date.now() / 1000);

/** After tmux itself failed to type a message, on a screen that doesn't change: this long till the next try. */
const AGAIN_MS = 30_000;

/**
 * Why a session's queue isn't going in now (WindowView.queueHeld): its turn runs (`working`), it
 * asks you something (`prompt`) or shows a sign-in or trust screen (`gate`), its agent is at a usage
 * limit whose reset the provider named (`limit`), its agent is still
 * starting or has left its window (`agent-gone`), or the last one ah typed isn't in its
 * conversation yet (`confirming`). Past `queue.maxWait` its turn alone holds nothing any more, for
 * an agent that takes messages during it: only text somebody left in its box (`box`) or a screen
 * over that box (`covered`) does. `terminal`: its screen shows a list ah knows for no request, or
 * something it can't tell from one. `unsaved`: its record can't be written, so what's typed now would be typed again after a restart.
 */
export type QueueHold = 'working' | 'prompt' | 'gate' | 'limit' | 'starting' | 'agent-gone' | 'confirming' | 'box' | 'covered' | 'unread' | 'terminal' | 'unsaved';

/** How long a screen ah can't read holds a message, in all, before it goes in all the same. */
const UNREAD_SECONDS = 60;

/** What a held queue waits for, in words (a stuck queue's alert). Pure. */
export function holdWords(reason: QueueHold, by?: string): string {
  switch (reason) {
    case 'working': return 'Its turn is still going';
    case 'prompt': return 'It asks you something first';
    case 'gate': return 'A screen in front of its prompt needs you first';
    case 'limit': return 'Its agent is at its usage limit';
    case 'starting': return 'Its agent is still starting';
    case 'agent-gone': return "Its agent isn't running in its window: resume it";
    case 'confirming': return "The last message ah typed in hasn't shown in its conversation yet";
    case 'box': return "There's unsent text in its terminal's box: send it or clear it";
    case 'covered': return by ? `Close ${by} in its terminal, then it goes` : "Close what's open in its terminal (Esc), then it goes";
    case 'unread': return "ah can't read its terminal yet: it goes in within a minute";
    case 'terminal': return 'Its terminal may be asking something: look there';
    case 'unsaved': return "ah can't save right now (its disk is full, or another program has its database): it goes in once it can";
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
  /** Nothing was typed after all: it isn't working on anything. */
  notSent?(uid: string): void;
  /** Its screen's words (sessions.ts), to tell whether it has changed. */
  words?(windowId: string): Promise<string>;
  /** Its screen might take the message as an answer, or has no box to write in. `unread`: none ah knows, nor a reason why. `by`: a program lies over its agent. */
  asksFirst?(w: WindowView): Promise<'terminal' | 'starting' | 'covered' | 'unread' | { by: string } | null>;
  /** Makes sure a message can go in, as `paste` does right before it types: throws what's in its way. */
  clearWay?(w: WindowView): Promise<void>;
  /** Snapshot the turn start unless one is already open (F39). */
  captureTurnStart(uid: string, text: string): Promise<unknown>;
  /** Type text into the window, submitting with Enter when asked. */
  /** `w`, `id`: the session and the message, for what must hold before typing into it (Core.typeInto). */
  paste(windowId: string, text: string, enter: boolean, w?: WindowView, id?: string): Promise<void>;
  /** Its agent isn't in its window any more, its shell left behind (Core.agentGone): nothing is typed there. */
  agentGone?: (w: WindowView) => boolean;
  /** Its agent is at a usage limit, until a time that's known (RecoveryEngine.limitedUntil): it would refuse what's typed. */
  limited?: (w: WindowView) => boolean;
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
  /** The agent holds messages it was given and hasn't taken yet (tmux.ts holdsMessages): none of them is lost, or to be typed again. */
  holding?: (windowId: string) => Promise<boolean>;
  /** The window's screen holds still a moment (no spinner: the agent isn't working). */
  still(windowId: string): Promise<boolean>;
  /** Empty the window's input box; whether it's empty now. */
  clearInput(windowId: string): Promise<boolean>;
  /** Press Enter in the window for `text` standing in its box (out of tmux's scrollback first). False: it asks something by now, and nothing was pressed. */
  press(w: WindowView, text: string): Promise<boolean>;
  /** A request is up in the window, its agent's hook having said so or not. */
  asks?: (windowId: string) => Promise<boolean>;
  /** Its agent is coming up, and nothing has been asked of it since it was started: what moves on its screen is that, not a turn. */
  comingUp?: (w: WindowView) => Promise<boolean>;
  /** ah is stopping: nothing more is taken out of a queue to be typed. */
  stopping?: () => boolean;
  /** One of the session's messages moved (into the queue, on its way, into the conversation, not sent). */
  moved?: (uid: string) => void;
};

/**
 * A message typed in and not yet seen in the conversation: where to look for it, and since when.
 * `taken`: turns that were other messages of ah's. `half`: typing it failed after some of it was in,
 * so nobody knows whether it was sent: never typed again unasked (QueueManager.owe).
 */
type Watched = Place & { item: QueueItem; at: number; half?: boolean };
/**
 * A session's deliveries being watched. `after`: those typed in behind the first, into the turn it
 * started or one that ran already (QueueManager.typeBehind), oldest first. `seen`: the
 * conversation has the first, though its turn still runs (it's settled once that ends).
 * `inherited`: read from the record of an ah that stopped, which may not have got to its last Enter.
 */
type Unconfirmed = Watched & { nudged?: boolean; after?: Watched[]; seen?: boolean; lookedAt?: number; inherited?: boolean };

const asWatched = (d: Watched): Watched => ({ item: d.item, at: d.at, ...placed(d), ...(d.half ? { half: true } : {}) });
const isWatched = (d: Watched | undefined): d is Watched => typeof d?.item?.id === 'string' && typeof d.item.text === 'string' && !!d.mark;
/** Those of a session's deliveries its conversation hasn't shown yet, oldest first. */
const unseen = (d: Unconfirmed | undefined): Watched[] => (d ? [...(d.seen ? [] : [d]), ...(d.after ?? [])] : []);
/** When the last of them was typed. */
const lastTyped = (d: Unconfirmed): number => Math.max(d.at, ...(d.after ?? []).map((a) => a.at));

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

/**
 * Whether the input box holds messages of `texts` and nothing else: what an agent stopped with
 * several of ah's still held puts back in its box, one after the other. Anything more in it is
 * somebody's own.
 */
export function boxHoldsOnly(box: string, texts: string[]): boolean {
  let shown = squash(box.replace(PLACEHOLDER, ''));
  let found = 0;
  for (const typed of texts.map((x) => squash(x.replace(IMAGE_PATH, ' '))).sort((a, b) => b.length - a.length)) {
    if (!typed || !shown.includes(typed)) continue;
    shown = shown.replace(typed, () => '');
    found++;
  }
  return !shown && found + (box.match(PLACEHOLDER)?.length ?? 0) > 0 && (box.match(PLACEHOLDER)?.length ?? 0) <= texts.length - found;
}

/**
 * Whether `text`, left in a box by ah, stands among your own words there (`rows`: the box's). A short one ("ok")
 * only as whole words at its start or end, or alone on a row: in another word ("look", "book") it's nobody's
 * leftover. Pure.
 */
export function leftStands(rows: string[], text: string): boolean {
  const [box, left] = [squash(rows.join('')), squash(text)];
  if (!left) return false;
  if (left.length >= 12) return box.includes(left);
  const words = (t: string) => t.trim().replace(/\s+/g, ' ');
  const [all, short] = [words(rows.join(' ')), words(text)];
  const apart = (c: string | undefined) => !c || !/[\p{L}\p{N}]/u.test(c);
  return (all.startsWith(short) && apart(all[short.length])) || (all.endsWith(short) && apart(all.at(-short.length - 1))) || rows.some((r) => squash(r) === left);
}

/** Frames and bars an agent draws around its box. */
const FRAME = /[\u2500-\u259F]/g;
/** Whether a screen shows the end of `text` (its last forty characters, or all of a shorter one), however it's wrapped and framed. Pure. */
export function showsEnd(screen: string, text: string): boolean {
  const end = [...squash(text.replace(FRAME, ''))].slice(-40).join('');
  return !!end && squash(screen.replace(FRAME, '')).includes(end);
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
  private found: (uid: string, items: QueueItem[]) => void;
  /** `found`: those of a session an ah before this one was typing, or watched, as it stopped. */
  constructor(registry: Registry, moved: (uid: string) => void, found: (uid: string, items: QueueItem[]) => void) {
    this.registry = registry;
    this.moved = moved;
    this.found = found;
  }
  get(uid: string): Unconfirmed | undefined {
    if (!this.known.has(uid)) {
      const saved = this.registry.get(uid)?.meta['ah.delivering'] as Unconfirmed | undefined;
      const after = Array.isArray(saved?.after) ? saved.after.filter(isWatched).map(asWatched) : [];
      const was = isWatched(saved) ? { ...asWatched(saved), ...(after.length ? { after } : {}), inherited: true } : null;
      this.known.set(uid, was);
      if (was) this.found(uid, unseen(was).map((u) => u.item));
    }
    return this.known.get(uid) ?? undefined;
  }
  has(uid: string): boolean {
    return !!this.get(uid);
  }
  /** `along`: what else changes in the session's record, in the same write. */
  set(uid: string, d: Unconfirmed, along: Record<string, unknown> = {}): void {
    this.known.set(uid, d);
    if (this.registry.get(uid)) this.registry.setMetas(uid, { ...along, 'ah.delivering': { ...asWatched(d), ...(d.after?.length ? { after: d.after.map(asWatched) } : {}) } });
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

/** While a turn runs, how often its conversation is looked in for what was typed in, for its first minute; then as below. */
const SEEN_EVERY_MS = 3000;
const SEEN_FOR_MS = 60_000;
/** While a turn runs, how often its conversation is looked in for what's shown as not confirmed. */
const LOOK_AGAIN_MS = 60_000;
/**
 * How long one pass goes on typing messages in behind the first, in all sessions together: every
 * session waits for that pass. What's left goes in with the next, seconds later (QueueManager.more).
 */
const TYPING_MS = 5000;
/**
 * Tool calls an agent that takes messages at each (Preset.midTurnInput) went past without one it
 * was given: it was lost on the way (ah stopped while typing it, its Enter didn't take). More than
 * one, as the first may have ended while it was being typed. Never one it says it has (Landing.held).
 */
const STEPS_WITHOUT = 3;

/** A message shown as not sent: as it was typed, where its conversation was then, and the turns since that were others of ah's. */
type NotSent = Place & { item: QueueItem };

const sought = ({ item, ...place }: NotSent): Sought => ({ text: item.text, ...placed(place), times: 1 + (item.retyped ?? 0) });
const UNSURE: Landing = { landed: 'unsure' };
/** Times a delivery its conversation never showed is typed again before it's shown as not sent. */
const UNSEEN_RETRIES = 1;

/** A message its conversation has, and the turn it's in. */
type Found = { id: string; text: string; turn: number };
/** Where messages their senders named stand in a conversation (`ah.landed` in the session's record), oldest first. */
type Landings = { file: string; at: Array<[id: string, turn: number]> };
/**
 * Messages their senders named that were typed in, or were about to be as ah stopped (`ah.into` in the session's
 * record), oldest first: into which conversation (its agent's id for it, null until ah knows one), when, and how
 * long that was. One that's known not to have gone in after all isn't among them.
 */
type Into = Array<[id: string, conversation: string | null, at: number, size: number]>;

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
  /** Taken out by you, each with the ids it stood behind, for an Undo (`uid/id`). */
  private removed = new Removed<{ item: QueueItem; before: string[]; by: string }>();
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
  /** Sessions whose messages were going in together when a pass ended (its time was up, or the box wasn't empty): the rest go in with the next. */
  private more = new Set<string>();
  /** When this pass stops typing messages in behind others (TYPING_MS). */
  private typeUntil = 0;
  private graceMs: number;

  constructor(registry: Registry, rt: QueueRuntime, opts: { confirmGraceMs?: number } = {}) {
    this.registry = registry;
    this.unconfirmed = new Deliveries(
      registry,
      (uid) => rt.moved?.(uid),
      // Asked for again by its sender, whose answer was lost with that ah: this one sees to it.
      (uid, items) => items.filter((q) => q.named).forEach((q) => this.noteDelivered(uid, q.id)),
    );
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
   * in, only the latest is news, and it keeps the turn the first one had, and the time it has
   * waited: a worker that finishes every nine minutes is told of all the same. One of yours said at
   * a usage limit (`past`) goes before all that waits for the reset, behind others like it.
   */
  enqueue(uid: string, item: QueueItem, /** Before all that waits. */ first = false): number {
    const items = this.items(uid);
    const from = theirs(item);
    const stale = from?.kind === 'event' ? items.findIndex((q) => sameEvent(theirs(q), from)) : -1;
    if (stale >= 0) {
      devlog.event('queue', { action: 'superseded', uid, items: [items[stale].id], by: item.id });
      item = { ...item, at: Math.min(item.at, ...items.filter((q) => sameEvent(theirs(q), from!)).map((q) => q.at)) };
      items[stale] = item;
      for (let i = items.length - 1; i > stale; i--) if (sameEvent(theirs(items[i]), from!)) items.splice(i, 1);
    } else {
      const before = first ? 0 : item.past ? items.findIndex((q) => !q.past) : -1;
      items.splice(before < 0 ? items.length : before, 0, item);
    }
    this.store(uid, items);
    devlog.event('queue', { action: 'queued', uid, item: item.id, chars: item.text.length, position: items.indexOf(item) + 1, ...(from ? { from: from.kind } : {}) });
    return items.length;
  }

  /**
   * Remove one item by id for immediate delivery (send-now), or the oldest
   * item when no id is given (ticker flush). Returns the item and what stays
   * queued, or null when the id isn't there. Removal lands before any typing:
   * at-most-once, never a duplicate turn (F16). With `watch`, it's watched for from here on (as
   * what's typed, and where its conversation ends), in the same write: ah stopping at any
   * moment after finds it in the one place or the other.
   */
  take(uid: string, itemId?: string, watch?: { item?: QueueItem; mark: ConversationMark } | null): { next: QueueItem; rest: QueueItem[] } | null {
    const items = this.items(uid);
    const at = itemId === undefined ? 0 : items.findIndex((q) => q.id === itemId);
    if (at < 0 || at >= items.length) return null;
    const [next] = items.splice(at, 1);
    this.typing.set(uid, next);
    if (watch) this.join(uid, watch.item ?? next, watch.mark, { 'ah.queue': items.length ? items : undefined });
    else this.store(uid, items);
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

  /** Put an item back at the front (or behind `behind` others): its delivery failed before anything was typed. Not one let go of meanwhile. */
  requeue(uid: string, item: QueueItem, behind = 0): void {
    if (this.letGo.has(`${uid}/${item.id}`)) return;
    const items = this.items(uid).filter((q) => q.id !== item.id);
    items.splice(behind, 0, item);
    this.store(uid, items);
  }

  /** Drop one item or the whole queue; returns what was removed. `by`: who asked (`callerTag`), for an Undo. */
  clear(uid: string, itemId?: string, by = ''): QueueItem[] {
    const shown = this.notSentOf(uid);
    const kept = itemId ? shown.filter((u) => u.item.id !== itemId) : [];
    if (kept.length !== shown.length) this.setNotSent(uid, kept);
    const before = this.items(uid);
    const rest = itemId ? before.filter((q) => q.id !== itemId) : [];
    const removed = itemId ? before.filter((q) => q.id === itemId) : [...before];
    // In hand: never back in line. That it left is still being saved: nor typed, it's out as any other.
    const inHand = this.typing.get(uid);
    if (inHand && (!itemId || inHand.id === itemId) && !this.letGo.has(`${uid}/${inHand.id}`)) {
      this.letGo.add(`${uid}/${inHand.id}`);
      if (this.leaving.has(uid)) removed.unshift(inHand);
    }
    this.store(uid, rest);
    if (removed.length) devlog.event('queue', { action: 'removed', uid, items: removed.map((q) => q.id) });
    if (itemId && removed.length) {
      const at = Math.max(0, before.findIndex((q) => q.id === itemId));
      this.removed.keep(`${uid}/${itemId}`, { item: removed[0], before: before.slice(0, at).map((q) => q.id), by });
    }
    return removed;
  }

  /** Who took this one out, while it can still be put back. */
  removedBy(uid: string, itemId: string): string | null {
    return this.removed.peek(`${uid}/${itemId}`)?.by ?? null;
  }

  /**
   * Undo for one clear() took out: back behind those it stood behind, as many as still wait, so
   * what was queued since stays after it. Null when it's no longer kept, and when it's in the queue,
   * on its way or delivered by now (its sender asked again): never the same message twice.
   */
  restore(uid: string, itemId: string): QueueItem | null {
    const key = `${uid}/${itemId}`;
    const kept = this.removed.peek(key);
    if (!kept) return null;
    this.removed.drop(key);
    if (this.leaving.has(uid) && this.letGo.delete(key)) return kept.item;
    const items = this.items(uid);
    if (items.some((q) => q.id === itemId) || this.inHand(uid, itemId) || this.wasDelivered(uid, itemId)) return null;
    items.splice(items.findLastIndex((q) => kept.before.includes(q.id)) + 1, 0, kept.item);
    this.store(uid, items);
    devlog.event('queue', { action: 'restored', uid, item: itemId, position: items.indexOf(kept.item) + 1 });
    return kept.item;
  }

  /** Before typing `item`: where to look for it afterwards (only what can be confirmed). */
  async markFor(w: WindowView, item: QueueItem): Promise<ConversationMark | null> {
    const mark = confirmable(item) ? await this.rt.transcriptMark(w).catch(() => null) : null;
    if (!mark?.file) return mark;
    // How many turns were already these words. After a rewrite, one more of them is this send.
    const prior = await copiesBefore(mark.file, item.text, mark.adapter).catch(() => 0);
    return prior > 0 ? { ...mark, prior } : mark;
  }

  /** What take() handed out is typed in, or back in the queue: no longer in hand. */
  typed(uid: string): void {
    this.letGo.delete(`${uid}/${this.typing.get(uid)?.id}`);
    if (this.typing.delete(uid)) this.rt.moved?.(uid);
  }

  /** `item` was typed in: watch for it in the transcript from `mark`. */
  delivered(uid: string, item: QueueItem, mark: ConversationMark | null): void {
    // Typed again into the same conversation: the first one, written late, is this message too.
    const { since, ...typed } = item;
    const from = mark && since && since.mark.file === mark.file ? since : { mark };
    if (mark) this.noteInto(uid, item, mark);
    if (from.mark) this.unconfirmed.set(uid, { item: typed, at: Date.now(), ...from, mark: from.mark });
    else this.unconfirmed.delete(uid);
    if (item.named) this.noteDelivered(uid, item.id);
  }

  /**
   * `item` is typed in from `mark`, behind what's watched already: watched with them, until its
   * conversation has it. Said before it's typed (`kept`): one left in the box without its Enter,
   * by an ah that stopped there, is still owed. `along`: see Deliveries.set.
   */
  join(uid: string, item: QueueItem, mark: ConversationMark, along: Record<string, unknown> = {}): void {
    const { since, ...typed } = item;
    const from = since && since.mark.file === mark.file ? since : { mark };
    this.noteInto(uid, item, mark);
    const one: Watched = { item: typed, at: Date.now(), ...from };
    const [first, ...after] = [...unseen(this.unconfirmed.get(uid)).filter((u) => u.item.id !== item.id), one];
    this.unconfirmed.set(uid, { ...first, ...(after.length ? { after } : {}) }, along);
  }

  /** Sessions whose record couldn't be written the last time one of their messages was to go in. */
  private cantSave = new Set<string>();

  /**
   * Whether the session's record as it is now is on disk. One of its queue is typed only then: on disk it would still
   * wait in line, and go in a second time after a restart. `anew`: asked before anything is changed, or stopped for it.
   */
  async kept(uid: string, anew = false): Promise<boolean> {
    const saved = await this.registry.written(uid, anew).then(() => true, () => false);
    if (saved) this.cantSave.delete(uid);
    else this.cantSave.add(uid);
    return saved;
  }

  /** Let go of while in hand (`clear`), by session and message: not put back in line. */
  private letGo = new Set<string>();
  /** Sessions with a message taken out whose leaving is being saved: nothing of it is typed yet. */
  private leaving = new Set<string>();

  /**
   * `item` was taken out to be typed: `out` once that's on disk. `unsaved`: it couldn't be, and it's first in line again, as
   * it still is on disk. `gone`: let go of meanwhile (it can take 25 s). Only `out` is typed.
   */
  async outForGood(uid: string, item: QueueItem): Promise<'out' | 'unsaved' | 'gone'> {
    this.leaving.add(uid);
    const saved = await this.kept(uid).finally(() => this.leaving.delete(uid));
    const gone = this.letGo.has(`${uid}/${item.id}`);
    if (saved && !gone) return 'out';
    this.requeue(uid, item);
    this.leave(uid, item);
    this.typed(uid);
    devlog.event('queue', { action: gone ? 'let-go' : 'unsaved', uid, item: item.id });
    return gone ? 'gone' : 'unsaved';
  }

  /** Typing `item` failed after some of it was in: still watched, and shown as not confirmed if its conversation never has it. */
  private half(uid: string, item: QueueItem): void {
    const pending = this.unconfirmed.get(uid);
    const one = pending && [pending, ...(pending.after ?? [])].find((u) => u.item.id === item.id);
    if (!one) return;
    one.half = true;
    this.unconfirmed.set(uid, pending!);
  }

  /** `item` never reached the window: not watched. */
  leave(uid: string, item: QueueItem): void {
    this.neverIn(uid, item.id);
    const pending = this.unconfirmed.get(uid);
    if (!pending) return;
    if (pending.item.id !== item.id) return this.unconfirmed.set(uid, { ...pending, after: pending.after?.filter((a) => a.item.id !== item.id) });
    const [first, ...after] = pending.after ?? [];
    if (first) this.unconfirmed.set(uid, { ...first, after });
    else this.unconfirmed.delete(uid);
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

  /** Out of the list, and not yet seen in the conversation: being typed in, or watched for. */
  inHand(uid: string, id: string): boolean {
    const watched = this.unconfirmed.get(uid);
    return this.typing.get(uid)?.id === id || [watched, ...(watched?.after ?? [])].some((u) => u?.item.id === id);
  }

  wasDelivered(uid: string, id: string): boolean {
    this.unconfirmed.get(uid);
    return ((this.registry.get(uid)?.meta['ah.delivered'] as string[] | undefined) ?? []).includes(id);
  }

  /** The conversation has a message its sender named, in the turn it was found in. Kept for the conversation it's in now, as many as `noteDelivered` keeps. */
  private noteLanded(uid: string, { id, named }: QueueItem, { file, turn }: Landing): void {
    const r = this.registry.get(uid);
    if (!r || !named || !file || turn === undefined) return;
    const was = r.meta['ah.landed'] as Landings | undefined;
    const at: Landings['at'] = was?.file === file ? was.at : [];
    if (at.some(([i, t]) => i === id && t === turn)) return;
    this.registry.setMeta(uid, 'ah.landed', { file, at: [...at.filter(([i]) => i !== id), [id, turn] as Landings['at'][number]].slice(-DELIVERED_KEEP) } satisfies Landings);
  }

  /** A message its sender named goes into the conversation there is now: that may go on in another before ah has found this one's file. Typed in again, the first time stays: it may be there still. */
  private noteInto(uid: string, { id, named }: QueueItem, mark: ConversationMark): void {
    const was = this.intoAll(uid);
    if (named && !was.some(([i]) => i === id)) this.registry.setMeta(uid, 'ah.into', [...was, [id, mark.conversation ?? null, mark.at, lengthAt(mark)] satisfies Into[number]].slice(-DELIVERED_KEEP));
  }

  private intoAll(uid: string): Into {
    return (this.registry.get(uid)?.meta['ah.into'] as Into | undefined) ?? [];
  }

  /** It never reached the agent after all: nothing of it was typed, or its words were taken back out of the box. */
  private neverIn(uid: string, id: string): void {
    const was = this.intoAll(uid);
    const left = was.filter(([i]) => i !== id);
    if (left.length !== was.length) this.registry.setMeta(uid, 'ah.into', left.length ? left : undefined);
  }

  /** Which conversation message `id` was typed into, when, and how long that was then; null: none, as far as ah knows. */
  intoOf(uid: string, id: string): { conversation: string | null; at: number; size: number } | null {
    const known = this.intoAll(uid).find(([i]) => i === id);
    if (!known) return null;
    let [, conversation, at, size] = known;
    const now = this.registry.get(uid)?.harnessId;
    // Begun by it, very likely: an agent says which conversation it's in once it has a message.
    if (!conversation && now) {
      conversation = now;
      this.registry.setMeta(uid, 'ah.into', this.intoAll(uid).map((x): Into[number] => (x === known ? [id, now, at, size] : x)));
    }
    return { conversation, at, size };
  }

  /**
   * Whether message `id` may have reached the agent: typed in, or about to be as ah stopped. Not one that waits
   * in the queue and was never typed, or whose words were taken back out of the box. One typed in and not found
   * in its conversation, back in line for that, may have.
   */
  wentIn(uid: string, id: string): boolean {
    const queued = this.items(uid).find((q) => q.id === id);
    if (this.intoAll(uid).some(([i]) => i === id) || this.inHand(uid, id) || queued?.retyped) return true;
    return !queued && this.wasDelivered(uid, id);
  }

  /** Where message `id` stands in the session's conversation; null when it wasn't seen there. */
  placeOf(uid: string, id: string): { file: string; turn: number } | null {
    const known = this.registry.get(uid)?.meta['ah.landed'] as Landings | undefined;
    const at = known?.at.find(([i]) => i === id);
    return at ? { file: known!.file, turn: at[1] } : null;
  }

  /** Where a message its sender named is: not typed in yet, typed in, or neither (taken out of the queue). */
  whereIs(uid: string, id: string): 'queued' | 'delivered' | null {
    if (this.items(uid).some((q) => q.id === id) || this.notSentOf(uid).some((u) => u.item.id === id)) return 'queued';
    if (this.wasDelivered(uid, id)) return 'delivered';
    return this.typing.get(uid)?.id === id ? 'queued' : null;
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
    const typed: Watched[] = pending ? [pending, ...(pending.after ?? [])] : [];
    const all = [...typed, ...shown];
    if (!all.length) return { item: UNSURE, after: [], turns: [] };
    const found = await this.rt.landed(uid, all.map(sought)).catch(() => all.map(() => UNSURE));
    // Seen there once, it is there, however much its turn has written since.
    if (pending?.seen && found[0].landed !== 'yes') found[0] = { landed: 'yes' };
    all.forEach((u, i) => this.noteLanded(uid, u.item, found[i]));
    const there = new Set(shown.filter((_, i) => found[typed.length + i].landed === 'yes').map((u) => u.item.id));
    this.outOfBox(uid, all.flatMap((u, i) => (found[i].landed === 'yes' ? [u.item.text] : [])));
    const turns = all.flatMap((u, i): Found[] => (found[i].landed === 'yes' && found[i].turn !== undefined ? [{ id: u.item.id, text: u.item.text, turn: found[i].turn! }] : []));
    // From what's there now: one added, sent again or let go while this read stays as it is.
    const now = this.notSentOf(uid);
    const left = now.filter((u) => !there.has(u.item.id)).map((u) => without(u, turns));
    if (left.length !== now.length || left.some((u, i) => u !== now[i])) this.setNotSent(uid, left);
    const theirTurns = turns.filter((t) => there.has(t.id));
    for (const u of typed) u.taken = without(u, theirTurns).taken;
    return { item: found[0], after: found.slice(1, typed.length), turns };
  }

  /** It may be in the conversation, in a turn that says more, or one ah can't read: shown as not confirmed, to send again by hand. */
  private doubt(uid: string, { item, ...place }: NotSent, why = 'a turn holds it with more around it, or the conversation could not be read'): void {
    console.warn(`queue: can't tell whether ${uid}'s follow-up is in its conversation; shown as not confirmed`);
    devlog.event('queue', { action: 'not-sent', uid, item: item.id, why });
    this.mayBeLeft(uid, item.text);
    this.showNotSent(uid, { item, ...place });
  }

  /**
   * Messages not known to have left the agent's box: shown as not confirmed or not sent, with words there or a
   * box ah can't read. What's typed next would go in as one with them (Core.clearLeft). In the session's record:
   * ah restarting empties no box.
   */
  leftIn(uid: string): string[] {
    return (this.registry.get(uid)?.meta['ah.left'] as string[] | undefined) ?? [];
  }

  /** `texts` are out of the box: taken out, or in the conversation. All of them, unsaid. */
  outOfBox(uid: string, texts?: string[]): void {
    const was = this.leftIn(uid);
    const left = texts ? was.filter((t) => !texts.includes(t)) : [];
    if (left.length !== was.length) this.registry.setMeta(uid, 'ah.left', left.length ? left : undefined);
  }

  /** `text` was typed in, and its Enter isn't known to have taken. */
  mayBeLeft(uid: string, text: string): void {
    if (this.registry.get(uid)) this.registry.setMeta(uid, 'ah.left', [...this.leftIn(uid).filter((t) => t !== text), text].slice(-8));
  }

  private showNotSent(uid: string, { item, ...place }: NotSent): void {
    this.setNotSent(uid, [...this.notSentOf(uid).filter((u) => u.item.id !== item.id), { item, ...placed(place) }]);
  }

  /**
   * A delivery its conversation never showed: back first in line (returned), or, typed again
   * once already, shown as not sent. Typed a third time it would tell no more: the
   * conversation ah reads may not be the one the agent writes (an agent that couldn't resume
   * its own started another). Counted on the item itself: it goes with the session's queue,
   * and survives ah restarting.
   */
  private owe(uid: string, { item: owed, half, ...place }: NotSent & { half?: boolean }): QueueItem | null {
    if (half) {
      this.doubt(uid, { item: owed, ...place }, 'typing it failed halfway, and its conversation never showed it');
      return null;
    }
    const again = owed.retyped ?? 0;
    if (again >= UNSEEN_RETRIES) {
      console.warn(`queue: ${uid}'s follow-up still isn't in its conversation after it was typed again; shown as not sent`);
      devlog.event('queue', { action: 'not-sent', uid, item: owed.id, why: 'never reached the conversation, typed again' });
      this.showNotSent(uid, { item: owed, ...place });
      return null;
    }
    const item: QueueItem = { ...owed, retyped: again + 1, since: placed(place) };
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
    for (const [i, one] of [...after.entries()].reverse()) {
      const typed = without(one, turns);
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
      // Read while it works, the transcript grows by megabytes: settled once it stops. It's looked in
      // now and then all the same for what isn't there yet: an agent can work for hours.
      if (w.status === 'busy' || w.status === 'waiting') {
        await this.look(w, pending);
        continue;
      }
      await this.rt.withInput(w.uid, async () => {
        if (this.unconfirmed.get(w.uid) !== pending) return;
        // What went in after it is settled first, once the agent has settled: by then it has
        // taken every message it held (at its next tool call, or as its next turn).
        const behind = !!pending.after?.length;
        if (behind && (Date.now() - lastTyped(pending) < this.graceMs || (await this.rt.writing(w).catch(() => true)) || (await this.holds(w)))) return;
        const { item, after, turns } = await this.find(w.uid, pending);
        asked.add(w.uid);
        if (behind) {
          this.settleAfter(w.uid, pending, after, turns);
          this.unconfirmed.set(w.uid, pending);
        }
        Object.assign(w, { queued: this.items(w.uid).length, unsent: this.unsent(w.uid).length });
        if (item.landed === 'yes') {
          this.unconfirmed.delete(w.uid);
          this.stuck.delete(pending.item.id);
          devlog.event('queue', { action: 'confirmed', uid: w.uid, item: pending.item.id, afterMs: Date.now() - pending.at });
          return;
        }
        if (Date.now() - pending.at < this.graceMs || (await this.rt.writing(w).catch(() => true))) return;
        // The agent has it, and says so: it goes in when the agent takes it.
        if (await this.holds(w)) return;
        // A turn has it with more around it: whether that's this one, only you can tell. Not typed
        // again, no Enter pressed, once nothing it holds can still go in.
        // One its conversation went on without, in another file, isn't in either while its words stand in the box.
        const box = await this.rt.inputBox(w.id).catch(() => null);
        const inBox = !!box && boxHolds(box, pending.item.text);
        if (item.landed === 'unsure' && !(item.elsewhere && inBox)) {
          if (!(await this.rt.still(w.id).catch(() => false))) return;
          this.doubt(w.uid, pending);
          this.unconfirmed.delete(w.uid);
          this.stuck.delete(pending.item.id);
          w.unsent = this.unsent(w.uid).length;
          return;
        }
        // A first message (no conversation when it went in, none now): whether it was taken can't
        // be read from one. Only what shows counts: still in a box ah reads (typed again, below), or
        // one more Enter where it can't read the box (Grok's start screen took the first). Past
        // that it was delivered, never typed again or "not sent" on no evidence (an agent whose
        // conversation ah can't find).
        if (pending.mark.file === null && !inBox && !(box === null && !pending.nudged)) {
          this.unconfirmed.delete(w.uid);
          this.stuck.delete(pending.item.id);
          devlog.event('queue', { action: 'confirmed', uid: w.uid, item: pending.item.id, afterMs: Date.now() - pending.at, unread: true });
          return;
        }
        if (box !== '') {
          const tries = this.stuck.get(pending.item.id) ?? 0;
          if (inBox && tries < STUCK_RETRIES && (await this.rt.clearInput(w.id).catch(() => false))) {
            this.stuck.set(pending.item.id, tries + 1);
            devlog.event('queue', { action: 'requeued', uid: w.uid, item: pending.item.id, why: 'sat in the input box unsent', retry: tries + 1 });
            console.warn(`queue: ${w.uid}'s follow-up sat in the input box unsent (Enter didn't take); taken back out and queued first again (${tries + 1}/${STUCK_RETRIES})`);
            this.requeue(w.uid, pending.item);
            this.unconfirmed.delete(w.uid);
            this.neverIn(w.uid, pending.item.id);
            w.queued += 1;
            return;
          }
          // A box ah can't read (most agents but Claude Code's): an Enter lost on the way
          // (a redraw, a paste still being taken in) left it there, or it's gone. One more
          // Enter sends what's there and does nothing to an empty box.
          // A box that disappeared since the paste is different: no blind Enter into what replaced it.
          const retryEnter = box === null && !pending.nudged;
          const block = retryEnter ? await this.rt.asksFirst?.(w) : null;
          if (block === 'terminal' || block === 'starting') return;
          if (retryEnter && (!block || block === 'unread')) {
            if (!(await this.rt.still(w.id).catch(() => false))) return;
            // A request drawn since would take it for its yes: the next look, once it's answered.
            if (!(await this.rt.press(w, pending.item.text))) return;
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
          this.mayBeLeft(w.uid, pending.item.text);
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
      const found = await this.rt.landed(uid, [first, ...(pending ? [pending, ...(pending.after ?? [])] : []).map(sought), ...rest]).catch(() => [UNSURE]);
      // Let go of meanwhile (from another device): gone, not brought back.
      const shown = this.notSentOf(uid);
      if (!shown.some((u) => u.item.id === itemId)) return null;
      const left = shown.filter((u) => u.item.id !== itemId);
      // Not sure is no reason to hold it back: sending it again is your word.
      if (found[0].landed === 'yes') {
        const turn = found[0].turn;
        this.noteLanded(uid, one.item, found[0]);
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

  /**
   * While its turn runs: those its conversation has by now are done, one the agent went on without
   * goes back in line (`lost`), the rest stay watched. Not read again while nothing is owed.
   */
  private async look(w: WindowView, pending: Unconfirmed): Promise<void> {
    const { uid } = w;
    const t = Date.now();
    if (!unseen(pending).length || t - (pending.lookedAt ?? 0) < (t - lastTyped(pending) > SEEN_FOR_MS ? LOOK_AGAIN_MS : SEEN_EVERY_MS)) return;
    pending.lookedAt = t;
    if (pending.inherited && w.status === 'busy' && this.rt.midTurn?.(w)) await this.finish(w, pending);
    if (this.unconfirmed.get(uid) !== pending) return;
    const watched = pending.after ?? [];
    const { item, after, turns } = await this.find(uid, pending);
    // Settled meanwhile (Send Now's interrupt).
    if (this.unconfirmed.get(uid) !== pending) return;
    const all = [pending, ...watched].map((u, i) => ({ u, found: [item, ...after][i] }));
    const there = all.filter(({ found }) => found.landed === 'yes').map(({ u }) => u);
    const gone = w.status === 'busy' && this.rt.midTurn?.(w) ? all.filter(({ u, found }) => found.landed === 'no' && !found.held && (found.steps ?? 0) >= STEPS_WITHOUT && t - u.at >= this.graceMs).map(({ u }) => u) : [];
    const done = [...there, ...(gone.length && (await this.lost(w, pending, gone.map((u) => without(u, turns)))) ? gone : [])];
    if (!done.length) return;
    for (const u of there) {
      this.stuck.delete(u.item.id);
      devlog.event('queue', { action: 'confirmed', uid, item: u.item.id, afterMs: Date.now() - u.at, midTurn: true });
    }
    // The next look starts where the oldest still owed was typed, not where the turn began. With
    // none owed the first stays, as seen: a stop can still hand it back (Core.sendNow).
    const [first, ...rest] = [pending, ...watched].filter((u) => !done.includes(u)).map((u) => without(u, turns));
    if (first) this.unconfirmed.set(uid, { ...first, lookedAt: t, after: rest });
    else if (there.includes(pending)) this.unconfirmed.set(uid, { ...pending, seen: true, after: undefined });
    else this.unconfirmed.delete(uid);
  }

  /**
   * The ah before this one stopped between a message and its Enter: it stands in the box, whole and
   * nothing else with it, and would hold up all behind it while the turn runs on. Pressed once; one
   * that doesn't take is seen to like any other (`lost`, confirmDeliveries).
   */
  private finish(w: WindowView, pending: Unconfirmed): Promise<void> {
    return this.rt.withInput(w.uid, async () => {
      if (this.unconfirmed.get(w.uid) !== pending) return;
      const box = await this.rt.inputBox(w.id).catch(() => null);
      // Not to be read just now (a screen over it), or a request is up, which an Enter would answer: the next look.
      if (box === null || (await this.rt.asks?.(w.id).catch(() => true))) return;
      pending.inherited = false;
      // Word for word: "[Pasted text #1]" could be a paste of yours.
      const left = box ? unseen(pending).find((u) => squash(box) === squash(u.item.text)) : undefined;
      if (!left) return;
      // Asks since: the next look.
      if (!(await this.rt.press(w, left.item.text))) return void (pending.inherited = true);
      // Whole after all, and sent now.
      left.half = undefined;
      left.at = Date.now();
      devlog.event('queue', { action: 'enter-again', uid: w.uid, item: left.item.id, why: 'ah stopped before its Enter' });
      console.warn(`queue: ${w.uid}'s message stood in its box as ah stopped; pressed its Enter`);
    });
  }

  /**
   * Those of its watched deliveries (`gone`) the agent went on without, back in line in their order,
   * whether they are. Still in its box as typed: taken out first. Anything else in it, or a screen
   * over it: left for a later look.
   */
  private lost(w: WindowView, pending: Unconfirmed, gone: Watched[]): Promise<boolean> {
    return this.rt.withInput(w.uid, async () => {
      if (this.unconfirmed.get(w.uid) !== pending) return false;
      const box = await this.rt.inputBox(w.id).catch(() => null);
      const inBox = box ? gone.find((u) => boxHolds(box, u.item.text)) : undefined;
      if (box === null || (box && !(inBox && (await this.rt.clearInput(w.id).catch(() => false))))) return false;
      // Taken out of the box, it was never sent: typed again even when typing it had failed halfway.
      for (const u of [...gone].reverse()) this.owe(w.uid, u === inBox ? { ...u, half: false } : u);
      if (inBox) this.neverIn(w.uid, inBox.item.id);
      Object.assign(w, { queued: this.items(w.uid).length, unsent: this.unsent(w.uid).length });
      return true;
    });
  }

  private holds(w: WindowView): Promise<boolean> {
    return this.rt.holding?.(w.id).catch(() => false) ?? Promise.resolve(false);
  }

  /** What was typed in and isn't in the conversation yet: neither queued nor there, so said (`WindowView.delivering`). */
  delivering(uid: string): QueueItem | null {
    const owed = unseen(this.unconfirmed.get(uid)).map((u) => u.item);
    // Yours first: another session's shows as its card once it's there, and not before.
    return this.typing.get(uid) ?? owed.find((q) => !theirs(q)) ?? owed[0] ?? null;
  }

  removedUploadContent(): unknown[] { return this.removed.values(); }

  /** A delivery to the session is still waiting to be seen in its conversation. */
  watching(uid: string): boolean {
    return this.unconfirmed.has(uid);
  }

  /** Files in these messages may still be read: even a delivery seen in the transcript can be in a running turn. */
  uploadContent(uid: string): unknown[] {
    return [this.items(uid), this.unsent(uid), this.typing.get(uid), this.unconfirmed.get(uid), this.leftIn(uid)];
  }

  /**
   * A message was typed into the session and its conversation, which ah can read, doesn't show it: the
   * agent hasn't begun on it. For as long as ah takes to see to it (confirmDeliveries: `graceMs`, and the
   * pass after), not for one that stays unsure or that the agent holds. One that's queued isn't, nor one
   * whose typing failed halfway.
   */
  onItsWay(uid: string): boolean {
    const u = this.unconfirmed.get(uid);
    return !!u && u.mark.file !== null && unseen(u).some((x) => !x.half) && Date.now() - lastTyped(u) < this.graceMs + SEEN_EVERY_MS;
  }

  /** Whether message `id` is no turn yet: queued, being typed in, or typed in and not in the conversation so far. */
  waits(uid: string, id: string): boolean {
    return this.items(uid).some((q) => q.id === id) || this.typing.get(uid)?.id === id || unseen(this.unconfirmed.get(uid)).some((u) => u.item.id === id);
  }

  /** The delivery to the session still waiting to be seen in its conversation, as it was sent. */
  watched(uid: string): QueueItem | null {
    return this.unconfirmed.get(uid)?.item ?? null;
  }

  /** The watched delivery, when it went in (`at`), and how to look for it (`sought`, first; then those typed in after it). */
  watchedDelivery(uid: string): { item: QueueItem; at: number; sought: Sought[] } | null {
    const u = this.unconfirmed.get(uid);
    return u ? { item: u.item, at: u.at, sought: [u, ...(u.after ?? [])].map(sought) } : null;
  }

  /** Forget a session's watched delivery (it ended, or was replaced). */
  forget(uid: string): void {
    this.unconfirmed.delete(uid);
    this.more.delete(uid);
    this.refused.delete(uid);
    this.cantSave.delete(uid);
    this.outOfBox(uid);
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
    this.typeUntil = Date.now() + TYPING_MS;
    for (const w of windows) {
      if (this.rt.stopping?.()) return;
      w.queueHeld = null;
      if (!w.queued) continue;
      const hold = (over: QueueHold | { by: string }) => {
        const since = this.oldest(w.uid);
        w.queueHeld = since === null ? null : typeof over === 'object' ? { reason: 'covered', since, by: over.by } : { reason: over, since };
      };
      if (settingUp(w)) {
        hold(w.status === 'waiting' ? 'gate' : 'starting');
        continue;
      }
      if (w.status === 'busy') {
        hold((await this.rt.comingUp?.(w)) ? 'starting' : 'working');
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
      // One that takes it to another model may go through: a limit can be one model's. So does what
      // you said at the limit, once the one before it is seen.
      const [first] = this.items(w.uid);
      if (this.rt.limited?.(w) && !first?.launchChange && !first?.past) {
        hold('limit');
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
        // Not typed: it isn't at its prompt yet, a screen is in front of it, or words from before stay in its box.
        const why = async (): Promise<QueueHold | { by: string }> =>
          this.cantSave.has(w.uid) ? 'unsaved' : (await this.rt.asksFirst?.(w)) ?? (this.leftIn(w.uid).length ? 'box' : (await this.rt.comingUp?.(w)) ? 'starting' : 'working');
        // Looked at each pass, and not tried: it goes in once that's gone from the screen.
        const asks = await this.rt.asksFirst?.(w);
        // Seen for sure: a look that can't tell after this begins its minute anew.
        if (asks && typeof asks === 'object') for (const [id, { uid }] of this.unreadSince) if (uid === w.uid) this.unreadSince.delete(id);
        if (asks && (asks !== 'unread' || this.waitsUnread(w.uid))) return hold(asks);
        if (await this.stillRefused(w)) return hold(await why());
        // It couldn't be saved a moment ago: tried again before anything is touched. Nothing is owed otherwise, and nothing waits.
        if (this.cantSave.has(w.uid) && !(await this.kept(w.uid))) return hold('unsaved');
        const typed = await this.typeFirst(w, false);
        if (typed) w.status = 'busy';
        if (w.queued) hold(typed ? 'working' : await why());
      });
    }
  }

  /** Since when each queued message has waited for a screen ah can't read: one clock each, not begun anew by a later look. */
  private unreadSince = new Map<string, { uid: string; at: number }>();

  private waitsUnread(uid: string): boolean {
    const t0 = now();
    const items = this.items(uid);
    for (const [id, { uid: whose }] of this.unreadSince) if (whose === uid && !items.some((q) => q.id === id)) this.unreadSince.delete(id);
    for (const { id } of items) if (!this.unreadSince.has(id)) this.unreadSince.set(id, { uid, at: t0 });
    return !!items[0] && t0 - this.unreadSince.get(items[0].id)!.at < UNREAD_SECONDS;
  }

  /** The session's oldest message has waited past `maxWait`. */
  private overdue(uid: string, t0 = now()): boolean {
    const wait = this.rt.maxWait?.() ?? 0;
    const oldest = this.oldest(uid);
    return wait > 0 && oldest !== null && t0 - oldest >= wait;
  }

  /** It has, behind a turn its agent takes messages into; or it's what's left of those that were going in together. */
  private dueMidTurn(w: WindowView, t0: number): boolean {
    return (this.overdue(w.uid, t0) || ((this.rt.maxWait?.() ?? 0) > 0 && this.more.has(w.uid))) && !!this.rt.midTurn?.(w) && !starting(w, t0) && !this.rt.agentGone?.(w);
  }

  /**
   * Into a running turn, as often as something is due in it: only where its prompt box shows and
   * is empty. Text there is somebody's (half typed in the terminal) and isn't ah's to send; no box
   * is a dialog in front of it, which typed text would answer. Those typed in before needn't be
   * in the conversation yet: an empty box says the agent has them, and each stays watched.
   */
  private async midTurn(w: WindowView, hold: (over: QueueHold | { by: string }) => void): Promise<void> {
    if (this.rt.justSent(w.uid)) return;
    // Only what can be watched for in its conversation, and nothing that switches its model:
    // a slash command or a switch is the next turn's.
    const first = this.items(w.uid)[0];
    if (!first || !this.goesMidTurn(w.uid, first)) return void this.more.delete(w.uid);
    if (await this.stillRefused(w)) return;
    const read = () => this.rt.inputBox(w.id).catch(() => null);
    // No box may be a screen caught half drawn: read once more before it's said to be covered.
    const box = (await read()) ?? (await new Promise((r) => setTimeout(r, 300)).then(read));
    // Nothing over it, only not readable (a status line of one's own): it goes as the turn ends. "Close it (Esc)" would stop the turn.
    const over = box === null ? (this.rt.asksFirst ? await this.rt.asksFirst(w) : 'covered') : null;
    if (box === null) return hold(!over || over === 'unread' ? 'working' : typeof over === 'object' ? over : 'covered');
    if (box) return hold('box');
    const waited = now() - (this.oldest(w.uid) ?? now());
    if (this.cantSave.has(w.uid) && !(await this.kept(w.uid))) return hold('unsaved');
    if (await this.typeFirst(w, true)) devlog.event('queue', { action: 'mid-turn', uid: w.uid, waited });
    if (w.queued) hold(this.cantSave.has(w.uid) ? 'unsaved' : 'working');
  }

  /** Whether `item`, first in line, goes into the running turn: another session's, or anyone's once one has waited too long. */
  private goesMidTurn(uid: string, item: QueueItem): boolean {
    return confirmable(item) && !item.launchChange && (!!theirs(item) || this.overdue(uid));
  }

  /**
   * One about to be typed again whose first copy the conversation has by now, written late: done,
   * and out of the queue. Not sure it has: shown as not confirmed. Typed again it could go in twice.
   */
  private async wroteLate(w: WindowView, item: QueueItem): Promise<boolean> {
    if (!item.since) return false;
    const was = { item, ...item.since };
    const [found] = await this.rt.landed(w.uid, [sought(was)]).catch(() => [UNSURE]);
    const { landed } = found;
    if (landed === 'no') return false;
    this.noteLanded(w.uid, item, found);
    // Let go of meanwhile: gone, not brought back.
    if (!this.items(w.uid).some((q) => q.id === item.id)) return true;
    if (landed === 'unsure') this.doubt(w.uid, was);
    else devlog.event('queue', { action: 'landed-after-all', uid: w.uid, item: item.id });
    this.store(w.uid, this.items(w.uid).filter((q) => q.id !== item.id));
    Object.assign(w, { queued: this.items(w.uid).length, unsent: this.unsent(w.uid).length });
    return true;
  }

  /** The last try to type into a session, where it failed: which message, and what its screen said then. */
  private refused = new Map<string, { item: string; words: string; until: number }>();

  /** Nothing of `item` went in. */
  private async refuse(w: WindowView, item: QueueItem, err: unknown): Promise<void> {
    const words = await this.rt.words?.(w.id).catch(() => undefined);
    // tmux failing says nothing of its screen, which may stand still for good: another go, a while later.
    const until = err instanceof PromptUp || err instanceof BoxHeld ? Infinity : Date.now() + AGAIN_MS;
    if (words !== undefined) this.refused.set(w.uid, { item: item.id, words, until });
  }

  /** The message first in line was refused, and its screen is as it was then: it would be again. */
  private async stillRefused(w: WindowView): Promise<boolean> {
    const was = this.refused.get(w.uid);
    if (!was) return false;
    if (Date.now() < was.until && this.items(w.uid)[0]?.id === was.item && (await this.rt.words?.(w.id).catch(() => null)) === was.words) return true;
    this.refused.delete(w.uid);
    return false;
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
    // Let go of meanwhile, or left for the next ah.
    if (this.rt.stopping?.() || !this.items(w.uid).some((q) => q.id === first.id)) return false;
    // Before it reads as working and the message leaves the queue: both would be taken back, for all to see, each try.
    try {
      await this.rt.clearWay?.(w);
    } catch (err) {
      devlog.event('queue', { action: 'in-its-way', uid: w.uid, item: first.id, window: w.id, error: (err as Error).message });
      await this.refuse(w, first, err);
      return false;
    }
    if (this.rt.stopping?.() || !this.items(w.uid).some((q) => q.id === first.id)) return false;
    this.rt.markSent(w.uid);
    // Watched from before it's typed: ah stopping halfway still owes it. Behind what else is
    // watched, in a turn that runs; one that starts a turn has nothing before it (deliverDue).
    const { next, rest } = this.take(w.uid, first.id, mark && { mark })!;
    if ((await this.outForGood(w.uid, next)) !== 'out') {
      this.rt.notSent?.(w.uid);
      w.queued = this.items(w.uid).length;
      return false;
    }
    let typed = false;
    try {
      await this.rt.paste(w.id, next.text, next.enter, w, next.id);
      typed = true;
      if (next.named) this.noteDelivered(w.uid, next.id);
      devlog.event('queue', { action: 'delivered', uid: w.uid, ...(midTurn ? { midTurn } : {}), item: next.id, window: w.id, chars: next.text.length, left: rest.length, watched: !!mark });
      if (next.launchChange) this.rt.applyLaunchChange(w.uid, next.launchChange);
      if (mark && (midTurn || theirs(next)) && this.rt.midTurn?.(w)) await this.typeBehind(w, midTurn);
    } catch (err) {
      if (!typed && (err as { typed?: boolean }).typed !== false) this.half(w.uid, next);
      console.error(`queue delivery to ${w.id} failed:`, err);
      devlog.event('queue', { action: 'failed', uid: w.uid, item: next.id, window: w.id, typed: (err as { typed?: boolean }).typed !== false, error: (err as Error).message });
      // Nothing reached the window: the follow-up is still owed, so it goes
      // back first in line. Once any text landed it stays delivered (never twice).
      if ((err as { typed?: boolean }).typed === false) {
        this.rt.notSent?.(w.uid);
        this.requeue(w.uid, next);
        this.leave(w.uid, next);
        w.queued = this.items(w.uid).length;
        if (this.items(w.uid)[0]?.id === next.id) await this.refuse(w, next, err);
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
   * What goes in straight behind a message that just did, each as it was sent (its sender's card in
   * the chat), for an agent that takes them into the turn: other sessions' messages, so ten reports
   * from a Chief go in together, not one a turn; and in a turn that runs already (`midTurn`),
   * everything while one of them has waited too long. In order: the first that doesn't go ends it.
   * Each only into an empty box; one that doesn't empty in time, or this pass's time being up
   * (TYPING_MS), leaves the rest to the next pass. No limit on how many: each is short (a long
   * mail is cut, with how to read the rest), and the agent takes all it holds at once anyway.
   * Watched with the first (`after`): one the agent never takes goes back in line.
   */
  private async typeBehind(w: WindowView, midTurn: boolean): Promise<void> {
    this.more.add(w.uid);
    for (;;) {
      const next = this.items(w.uid)[0];
      if (!next || !(midTurn ? this.goesMidTurn(w.uid, next) : theirs(next) && confirmable(next) && !next.launchChange)) return void this.more.delete(w.uid);
      if (this.rt.stopping?.() || Date.now() > this.typeUntil || !(await this.boxEmpties(w.id))) return;
      if (await this.wroteLate(w, next)) continue;
      const mark = await this.markFor(w, next);
      if (!mark || this.rt.stopping?.() || !this.take(w.uid, next.id, { mark })) return;
      if ((await this.outForGood(w.uid, next)) !== 'out') return;
      try {
        await this.rt.paste(w.id, next.text, next.enter, w, next.id);
      } catch (err) {
        if ((err as { typed?: boolean }).typed !== false) this.half(w.uid, next);
        console.error(`queue delivery to ${w.id} failed:`, err);
        devlog.event('queue', { action: 'failed', uid: w.uid, item: next.id, window: w.id, typed: (err as { typed?: boolean }).typed !== false, error: (err as Error).message });
        if ((err as { typed?: boolean }).typed === false) {
          this.requeue(w.uid, next);
          return this.leave(w.uid, next);
        }
        if (next.named) this.noteDelivered(w.uid, next.id);
        return;
      } finally {
        this.typed(w.uid);
      }
      this.rt.markSent(w.uid);
      if (next.named) this.noteDelivered(w.uid, next.id);
      devlog.event('queue', { action: 'delivered', uid: w.uid, item: next.id, window: w.id, chars: next.text.length, behind: true });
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
