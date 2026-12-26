// What you've written, on this device until the host has it (CON-4): a box's words from the key that wrote
// them, a message from the press that sent it. One record a box and window in localStorage, written in the
// same step as the key: a page thrown away a moment later (a phone's memory, a crash, a reload) loses nothing.
//
// A record is let go only when the host has its words, or you empty or dismiss them, sign out, or remove its
// machine; or it's 30 days old and was found so on 30 different days: one look at a clock proves nothing, it may
// be years off, now or as the words were written.
//
// Each window keeps its own. One that closed leaves them to the next window that looks (`takeOver`); an open
// one's are never taken: it holds a lock by its name for as long as it lives, however it ends.
// Storage full, or refused: they're in memory, as they always were, and that's said once (`onFull`).
//
// No React in here: web/useDraftSync.ts and web/outbox.ts say what's done with them.
import { CLIENT_ID } from './api.ts';
import type { DraftPart } from './snippets.ts';

/** `draft`: a message box's. `send`: a message on its way, or that couldn't go. `edit`: a queued one on its way back to the box. The other boxes name their own. */
export type WordsKind = 'draft' | 'send' | 'edit' | 'new' | 'side' | 'handoff' | 'comment' | 'review' | 'answer';
export type Words = {
  kind: WordsKind;
  /** The host's address on this page (`HostApi.base`), and the box there: a session, a layer, a question. */
  base: string;
  uid: string;
  /** Which, where a box has more than one: a message's id. */
  id: string;
  text: string;
  at: number;
  /** The window that keeps it (`WINDOW`). */
  page: string;
  /** The window that wrote it: a draft the host has from that one is an earlier copy of this. */
  by: string;
  /** Its chips; the host's text it was written over; the files it named that weren't uploaded yet. */
  parts?: DraftPart[];
  over?: string;
  lost?: string[];
  /** Written elsewhere, on this device. */
  from?: string;
  /** The host has no name for who wrote them: said wherever they stand. */
  unknown?: boolean;
  /** The machine its session runs on. */
  on?: string;
  /** Its session's conversation, once that's known: a relaunch goes on with it under a new id (`goesOn`). */
  conv?: string;
  /** Not in the box: the words that lost to what is (`othersOf`). */
  other?: boolean;
  /** A message: it couldn't go; and its host knows it by its id, so sent again it's never typed twice. */
  failed?: boolean;
  named?: boolean;
  /** It may have arrived, on a host that couldn't tell a second one from the first. */
  maybe?: boolean;
  /** It asked something after you pressed Send, so this didn't go by itself: it would have been taken for the answer. */
  asked?: boolean;
  /** It couldn't go, and ah put its words in the box: sent from there as they are, they're this message, not another that says the same. */
  boxed?: boolean;
  /** What else a box keeps with its words. */
  data?: unknown;
  /** The days, by this device's clock, on which a page found it older than `KEEP_MS`. */
  old?: number[];
};
type Box = Pick<Words, 'kind' | 'base' | 'uid'> & { id?: string };

const PRE = 'ah.words.';
const HOLDS = 'ah-page-';
const DAY_MS = 86400_000;
const KEEP_MS = 30 * DAY_MS;
/** This window, for as long as it's loaded: the name the host has its drafts under, too. */
export const WINDOW = CLIENT_ID;

/** This window's records, by where each is stored. What's here is what counts; storage follows it. */
const mine = new Map<string, Words>();
const listeners = new Set<() => void>();
let version = 0;
/** The words beside a box, or a message, changed. (A box's own words change with every key: nobody is told.) */
function tell() {
  version++;
  for (const fn of listeners) fn();
}
export const onWords = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
export const wordsVersion = () => version;
/** Every record of a kind for a box, by its id: questions a side chat is still to answer. */
export function everyOf(kind: WordsKind, base: string, uid: string) {
  const found = [...mine].filter(([, w]) => w.kind === kind && !w.other && w.base === base && w.uid === uid);
  for (const [key] of found) unread.delete(key);
  return found.map(([, w]) => w);
}

const locks = () => (typeof navigator === 'undefined' ? undefined : navigator.locks);
void locks()?.request(HOLDS + WINDOW, () => new Promise(() => {}))?.catch?.(() => {});

let full = false;
const told = new Set<() => void>();
/** Told once when this browser doesn't take what's written here: until the host has it, it's only on the page. */
export function onFull(fn: () => void) {
  told.add(fn);
  if (full) fn();
  return () => void told.delete(fn);
}
/** By a box: its session's conversation. By a conversation: the running session of it whose box is open here. */
const convOf = new Map<string, string>();
const runsIn = new Map<string, string>();
function write(key: string, w: Words) {
  const conv = convOf.get(`${w.base} ${w.uid}`);
  if (conv) w.conv = conv;
  mine.set(key, w);
  try {
    localStorage.setItem(key, JSON.stringify(w));
  } catch {
    if (full || !w.text.trim()) return;
    full = true;
    for (const fn of told) fn();
  }
}
function erase(key: string) {
  mine.delete(key);
  unread.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {}
}
const same = (w: Words, b: Box) => w.kind === b.kind && w.uid === b.uid && w.base === b.base && w.id === (b.id ?? '');
/** A closed window's words no box here has read yet: it was drawn before they came, so its next key isn't written over them. */
const unread = new Set<string>();
const keyOf = (b: Box) => [...mine].find(([, w]) => !w.other && same(w, b))?.[0];
/** The words a box is about to write over, or let go of, are its own: ones it never showed go aside, or back. */
function own(b: Box) {
  const key = keyOf(b);
  if (!key || !unread.delete(key)) return key;
  const w = mine.get(key)!;
  if (HAS_LINE.has(w.kind)) write(key, { ...w, other: true });
  else {
    // No window's: the next page has them.
    write(key, { ...w, page: '' });
    mine.delete(key);
  }
  tell();
  return undefined;
}
const newKey = () => `${PRE}${Math.random().toString(36).slice(2, 12)}`;

/** A box's words as they are now, over what it had. */
export function keepWords(w: Box & Partial<Omit<Words, 'page'>> & { text: string }): Words {
  const kept = { id: '', at: Date.now(), by: WINDOW, ...w, page: WINDOW } as Words;
  write(own(w) ?? newKey(), kept);
  if (w.kind === 'send') tell();
  return kept;
}
export function dropWords(kind: WordsKind, base: string, uid: string, id = '') {
  const key = own({ kind, base, uid, id });
  if (!key) return;
  erase(key);
  if (kind === 'send') tell();
}
export function wordsOf(kind: WordsKind, base: string, uid: string, id = ''): Words | undefined {
  const key = keyOf({ kind, base, uid, id });
  if (key) unread.delete(key);
  return key ? mine.get(key) : undefined;
}
/** Every message kept for a session, the oldest first. */
export const sendsOf = (base: string, uid: string) => [...mine.values()].filter((w) => w.kind === 'send' && w.base === base && w.uid === uid).sort((a, b) => a.at - b.at);

/**
 * Whether `a` goes on from `b`: it starts with all of it, in whole words, so nothing is lost with `b`. Found
 * further in, it may say the opposite: "don't stop yet" isn't "stop", nor "not now" "no".
 */
export function holds(a: string, b: string): boolean {
  const [all, start] = [a.trim(), b.trim()];
  const letter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  return all.startsWith(start) && !(letter(start.at(-1)) && letter(all[start.length]));
}

/**
 * A session's box opens, and its conversation is known: what's kept for the same one under another id (it was
 * relaunched) is this one's from now on. Returns the drafts that came, and the ids they were kept under.
 */
export function goesOn(base: string, uid: string, conv: string): Array<{ w: Words; was: string }> {
  convOf.set(`${base} ${uid}`, conv);
  runsIn.set(`${base} ${conv}`, uid);
  const came: Array<{ w: Words; was: string }> = [];
  for (const [key, w] of [...mine]) {
    if (w.base !== base) continue;
    if (w.uid === uid) {
      if (w.conv !== conv) write(key, w);
      continue;
    }
    // One ah didn't start has its conversation for a name until it's resumed.
    if (w.conv !== conv && w.uid !== conv) continue;
    const taken = !w.other && w.kind !== 'send' && !!keyOf({ ...w, uid });
    if (taken && !HAS_LINE.has(w.kind)) continue;
    const was = w.uid;
    w.uid = uid;
    if (taken) w.other = true;
    write(key, w);
    came.push({ w, was });
  }
  if (came.length) tell();
  return came;
}
/** Its box closed, or the session ended: a tab left on the old id takes nothing from the one it goes on in. */
export function stopsIn(base: string, uid: string, conv: string) {
  if (runsIn.get(`${base} ${conv}`) === uid) runsIn.delete(`${base} ${conv}`);
}

/** Words that aren't in their box, kept beside it. The same twice is once. */
export function keepOther(w: Box & Partial<Words> & { text: string }) {
  if (!w.text.trim() || othersOf(w.kind, w.base, w.uid).some((o) => o.text === w.text)) return;
  write(newKey(), { id: '', at: Date.now(), by: WINDOW, ...w, other: true, page: WINDOW } as Words);
  tell();
}
/** The words beside a box, the newest first. */
export const othersOf = (kind: WordsKind, base: string, uid: string) => [...mine.values()].filter((w) => w.other && w.kind === kind && w.base === base && w.uid === uid).sort((a, b) => b.at - a.at);
/** Let go of by a press, until it's cleared here: an Undo can still put it back. */
const pressed = new Set<Words>();
/** Lets go of a record because you pressed so. Returns what puts the same one back, its id and time included. */
export function letGo(w: Words): () => void {
  for (const [key, o] of mine) if (o === w) erase(key);
  pressed.add(w);
  tell();
  return () => {
    if (!pressed.delete(w)) return;
    write(newKey(), w);
    tell();
  };
}
export function dropOther(w: Words) {
  for (const [key, o] of mine) if (o === w) erase(key);
  tell();
}

/** The windows open now, or null where the browser can't say (no Web Locks: a page without https). */
async function open(): Promise<Set<string> | null> {
  const q = await locks()?.query().catch(() => null);
  // A shared one is a window waiting for that one to close (`waitFor`).
  return q ? new Set([...(q.held ?? []), ...(q.pending ?? [])].flatMap((l) => (l.mode !== 'shared' && l.name?.startsWith(HOLDS) ? [l.name.slice(HOLDS.length)] : []))) : null;
}

const waiting = new Set<string>();
const closed = new Set<() => void>();
/** Told when an open window that had words closes: they're anyone's then (`takeOver`). */
export const onClosed = (fn: () => void) => (closed.add(fn), () => void closed.delete(fn));
/**
 * The browser gives this window that one's lock once it's gone, which may be a moment after the page
 * that replaces it has loaded (a crash): looking once, as it starts, isn't enough.
 */
function waitFor(page: string) {
  if (waiting.has(page)) return;
  waiting.add(page);
  const over = () => void waiting.delete(page);
  void locks()?.request(HOLDS + page, { mode: 'shared' }, over)?.then(() => { for (const fn of closed) fn(); }, over);
}

/** Boxes with a line over them for words that aren't in them (OtherWords). */
const HAS_LINE = new Set<WordsKind>(['draft', 'new']);

/**
 * The words closed windows left, this window's from here on: once, whichever window asks first. What's being
 * written here stays in its box; of two closed windows' for one box, the newer is in it, also where the browser
 * frees them one after the other: `untouched` says that what came first is still nobody's here. The other is beside
 * it, or where a box has no place for a second, left as it is for a page that opens later. Returns those now
 * in their boxes, and the messages.
 */
export async function takeOver(untouched: (here: Words) => boolean = () => false): Promise<Words[]> {
  const take = async () => {
    const alive = await open();
    const got: Words[] = [];
    let keys: string[] = [];
    try {
      keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k?.startsWith(PRE));
    } catch {}
    for (const key of keys) {
      let w: Words | null = null;
      try {
        w = JSON.parse(localStorage.getItem(key) ?? 'null') as Words | null;
      } catch {}
      if (!w || typeof w.text !== 'string') {
        if (!mine.has(key)) erase(key);
        continue;
      }
      // Who can't say who's open leaves a window's words a minute after their last key.
      if (w.page === WINDOW) continue;
      const age = Date.now() - w.at;
      if (alive ? alive.has(w.page) : age >= 0 && age < 60_000) {
        if (alive) waitFor(w.page);
        continue;
      }
      if (age > KEEP_MS) {
        const today = Math.floor(Date.now() / DAY_MS);
        if (!w.old?.includes(today)) {
          if (w.old && w.old.length >= 30) {
            if (!mine.has(key)) erase(key);
            continue;
          }
          w.old = [...(w.old ?? []), today];
          try {
            localStorage.setItem(key, JSON.stringify(w));
          } catch {}
        }
      } else delete w.old;
      // A New session's, its page closed before Start was answered: a draft again.
      const taken = { ...w, page: WINDOW, ...(w.kind === 'new' ? { id: '' } : {}) };
      const goes = runsIn.get(`${w.base} ${w.conv ?? w.uid}`);
      if (goes) taken.uid = goes;
      const at = w.other || w.kind === 'send' ? undefined : keyOf(taken);
      const here = at && mine.get(at);
      if (here) {
        const [newer, older] = here.text.trim() && (here.at >= w.at || !(got.includes(here) || unread.has(at) || untouched(here))) ? [here, taken] : [taken, here];
        if (!HAS_LINE.has(w.kind) && older.text.trim() && !holds(newer.text, older.text)) continue;
        // Each over a record it stands in, and nothing let go of first: a crash between two steps leaves both.
        const [to, from] = newer === taken ? [key, at] : [at, key];
        if (newer === taken && unread.delete(at)) unread.add(key);
        write(to, newer);
        if (holds(newer.text, older.text) || !older.text.trim() || othersOf(older.kind, older.base, older.uid).some((o) => o.text === older.text)) erase(from);
        else write(from, { ...older, other: true, page: WINDOW });
        if (newer === taken && !got.includes(taken)) got.push(taken);
        const lost = got.indexOf(older);
        if (lost >= 0) got.splice(lost, 1);
      } else {
        write(key, taken);
        if (w.other) continue;
        got.push(taken);
        // A message box, and a message on its way there or back, are given theirs (bringBack).
        if (w.kind !== 'draft' && w.kind !== 'send' && w.kind !== 'edit') unread.add(key);
      }
    }
    if (keys.length) tell();
    return got;
  };
  return (await locks()?.request('ah-words', take)) ?? take();
}

/** Every half-written answer here. Asking doesn't count as its field having shown it. */
export const answersKept = () => [...mine.values()].filter((w) => w.kind === 'answer');

/** How many boxes and messages have words here, any window's: what signing out would delete. */
export function keptCount(): number {
  const kept = new Map<string, Words>();
  try {
    for (const key of Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)) if (key?.startsWith(PRE)) kept.set(key, JSON.parse(localStorage.getItem(key) ?? 'null') as Words);
  } catch {}
  for (const [key, w] of mine) kept.set(key, w);
  return [...kept.values()].filter((w) => w?.text?.trim()).length;
}

const cleared = new Set<() => void>();
/** Told when every word here is cleared (signing out): what a box has in memory goes too. */
export const onCleared = (fn: () => void) => (cleared.add(fn), () => void cleared.delete(fn));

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
