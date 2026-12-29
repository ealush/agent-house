import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Ask, Win } from './api.ts';
import { changing } from './boxEdit.ts';
import { lastPress } from './pointer.ts';

// A key pressed before you could have read a question never answers it. Keys come in bursts (held down,
// pressed twice, words being typed): a burst that began before the question was on screen, or before the
// keyboard was on it, still belongs to what came before, however many presses it has. A pause ends it.
// A press of the mouse or a finger is always a new one: you aimed at what's there.

/** A burst is over once nothing was pressed for this long: longer than a key's repeat takes to start. */
export const PAUSE_MS = 600;

let began = Infinity;
let last = -Infinity;
/** What was pressed: a mouse or a finger, on its choice; a digit, which names its choice; or a key that
 *  presses whatever the keyboard is on. */
let by: 'pointer' | 'digit' | 'key' = 'key';
let repeat = false;
/** The one key this burst is, pressed again and again; null once there's another in it: then it may be words. */
let only: string | null = null;
/** When the last press itself was made. */
let own = -Infinity;
/** That it came as fast on the one before as two of the same in a word do. */
let quick = false;

/** A digit or a letter sooner than this after the last may be the second of "22 things", not that answer asked for again. */
export const TWICE_MS = 250;

/** Keys with a name that act or write as a letter does: 'Process' and 'Unidentified' are what an input
 *  method and a phone's keyboard say instead of the letter. */
const WRITES = new Set(['Enter', 'Backspace', 'Delete', 'Process', 'Unidentified', 'Dead']);
/** Any letter may be behind these. */
const ANY = new Set(['Process', 'Unidentified', 'Dead']);

/** Keys that only change another one. */
const HELD_WITH = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

/** When Enter last chose something in a dialog that takes you somewhere, if nothing else was pressed since. */
let choice = -Infinity;
/** Say it as that Enter is handled. */
export const chose = (): void => void (choice = landing());
/** Whether the Enter pressed now goes on with the one that chose where you are: a second press, or the same held.
 *  A terminal can't tell what it would do there: send what was begun, or say yes. Not after a pause, any other key or a click. */
export const goesOnFromChoice = (): boolean => choice !== -Infinity && began <= choice;

/** What a key says: letters, digits, Enter and Space act or type; arrows, Tab and Escape only move you. */
export function pressed(key: string, at: number, repeating = false, /** Held with it: Ctrl+Alt+Enter isn't Enter. */ chord = ''): void {
  if (key !== 'Enter' && !HELD_WITH.has(key)) choice = -Infinity;
  if (key.length !== 1 && !WRITES.has(key)) return;
  // A repeating key goes on with what it began, however late its first repeat; one held since before
  // anything here was pressed is older than any question.
  if (repeating) began = last === -Infinity ? -Infinity : began;
  else {
    const which = ANY.has(key) ? null : chord + key;
    const fresh = at - last > PAUSE_MS || began === Infinity;
    if (fresh) began = at;
    only = fresh || only === which ? which : null;
    quick = !fresh && key.length === 1 && at - last < TWICE_MS;
    own = at;
  }
  last = at;
  by = /^\d$/.test(key) ? 'digit' : 'key';
  repeat = repeating;
}

/** Message boxes the page itself put the keyboard in, and when. */
const brought = new WeakMap<Element, number>();
let written = -Infinity;
export const bring = (box: Element, at = performance.now()): void => void brought.set(box, at);
/** Whether the Enter pressed now goes on with what brought you to this box: pressed twice in the palette, it isn't
 *  the message begun here being sent. Not once you've written, moved the caret or clicked, or paused. */
export const cameWith = (box: Element): boolean => {
  const at = brought.get(box) ?? -Infinity;
  return began < at && written < at;
};

const CARET = /^(Arrow|Home$|End$|Page)/;
/** The caret moved in a box: you're there, and what you press next is meant for it. A held key goes on from before. */
export const caretMoved = (key: string, box: unknown, at: number, repeating = false): void => {
  if (!repeating && CARET.test(key) && brought.has(box as Element)) written = at;
};

/** What's written changed, by whatever means: words composed, pasted, cut, dictated, corrected. Not `yours`: the page
 *  wrote it for a press (a quote, an answer), whose key may still be down in the box the words went to, and would send them. */
export function edited(at: number, yours = true): void {
  if (yours) written = at;
  choice = -Infinity;
  if (at - last > PAUSE_MS || began === Infinity) began = at;
  last = at;
  by = 'key';
  only = null;
}

/** What was pressed before the last press of a pointer. */
let before: { began: number; last: number; by: 'pointer' | 'digit' | 'key'; repeat: boolean; only: string | null; own: number; quick: boolean } = { began, last, by, repeat, only, own, quick };

export function pointed(at: number): void {
  before = { began, last, by, repeat, only, own, quick };
  began = at;
  last = -Infinity;
  by = 'pointer';
  repeat = false;
}

/** That press isn't taken (still.ts): it never was, and words being typed go on. */
export function unpointed(): void {
  ({ began, last, by, repeat, only, own, quick } = before);
}

/**
 * Whether what was just pressed may answer something on screen since `shown`. A finger is on its choice
 * and needs no more than that (the keyboard comes to the card because of it, after it). A digit needs
 * the keyboard to have been in the card (`came`), and Enter and Space on that very choice (`landed`).
 */
export function mayAnswer(shown: number, came = shown, landed = came): boolean {
  return !repeat && began >= (by === 'pointer' ? shown : by === 'digit' ? Math.max(shown, came) : Math.max(shown, came, landed));
}

/**
 * Whether you can have read by now a request that came on screen at `came`: a key answers only after it has stood there as long as
 * a press must wait (`rest`), however you came to it. Alt+Down onto a waiting session and a digit in the same breath
 * is for nobody. Pressed again and again, one and the same key counts by each press's own time, or it would be refused for
 * as long as you go on; not so words, whose letters are for no answer. A pointer's press is judged by where it comes down (still.ts, standing.ts), a screen reader's by the reader;
 * one that isn't on the request (`beside`: Send, under an answer in words) waits as a key does.
 */
export const readable = (came: number, rest = SETTLE_MS, beside = false): boolean =>
  (by === 'pointer' && !beside) || began - came >= rest || (only !== null && !quick && began >= came && own - came >= rest);

/** When the press you're making was itself made: a finger's or a mouse's as it came down, a key's own, whatever was pressed before it; never, by a key that's held. */
export const pressAt = (): number => (by === 'pointer' ? began : repeat ? -Infinity : own);

/** The key press being handled now, if one is. */
let handling: number | null = null;

/** When the keyboard lands somewhere: now, or, moved by a key being handled, at that key. */
export const landing = (): number => handling ?? performance.now();

/** When a dialog last gave the keyboard back. */
let back = -Infinity;

/** `mayAnswer` for a key that needn't be on the question to answer it (a shortcut, the message box): nor was the question on top while a dialog over it was going. */
export const mayAnswerFromAfar = (shown: number, came: () => [at: number, rest: number], beside = false): boolean => readable(...came(), beside) && mayAnswer(shown, back);

/**
 * A dialog gives the keyboard back as it starts to go, sooner than you can see where it went (letGo.ts).
 * What's pressed right after goes on with what closed it, which is older than where the keyboard lands: until a
 * pause it answers nothing there. Say it before the keyboard goes back.
 */
export function left(): void {
  back = landing();
  began = back - 1;
  last = performance.now();
  by = 'key';
  repeat = false;
  only = null;
}

/** The question a session is at: the host's fingerprint of it, else (an older host) its words. A sign-in is
 *  what you answer it with: the words around that move as it waits ("Waiting…", its dots), and it's still the same one. */
export const nameOf = (w: Pick<Win, 'ask' | 'askId'> | undefined): string | null => {
  const ask = w?.ask;
  if (!ask) return null;
  if (ask.gate?.kind === 'signin') return JSON.stringify([ask.gate, ask.options?.map((o) => [o.key, o.label])]);
  // The same request whose yes comes or goes, as more of it is in sight or less: a button that comes under a finger is as new as another request's.
  if (w.askId) return ask.unseen ? `${w.askId} unseen` : w.askId;
  return JSON.stringify([ask.text, ask.options, ask.questions, ask.dialog?.question]);
};

/** After a refused answer another request may take the card's place in a tenth of a second, right under a second,
 *  impatient press meant for the first. For this long nothing answers it, neither a pointer nor a key, and it looks so. */
export const REST_MS = 2000;
/** That's for the request that takes its place, not for one the agent comes to later: this long after, while the old card never left. */
const TAKES_ITS_PLACE_MS = 10_000;
type Asking = Pick<Win, 'ask' | 'askId'> & { key?: string };
/** By session: what was answered when the host refused it, whether it was seen asking nothing since, and until when what came instead rests. */
const refusals = new Map<string, { was: string | null; at: number; gone?: boolean; until?: number }>();
const onRefusal = new Set<() => void>();

/** The host refused an answer to what `w` asks: that request has gone. */
export function refused(w: Asking, at = performance.now()): void {
  if (!w.key) return;
  refusals.set(w.key, { was: nameOf(w), at });
  for (const heard of onRefusal) heard();
}

/** What every session asks now, by the page's newest word from the host. One that asks nothing has no card for the next to
 *  slip under a finger: what it asks then is new, and rests no longer than a second press at the old one may still come. */
export function sawAll(all: readonly Asking[]): void {
  for (const [key, r] of refusals) if (nameOf(all.find((w) => w.key === key)) === null) r.gone = true;
}

/** Until when what this session asks takes no answer: from the first time it's looked at here, or from the refusal if it asked nothing in between. */
export function restsUntil(w: Asking | undefined, now = performance.now()): number {
  const r = w?.key ? refusals.get(w.key) : undefined;
  const name = r ? nameOf(w) : null;
  if (!r || name === null || name === r.was) return -Infinity;
  if (r.until === undefined && now - r.at > (r.gone ? REST_MS : TAKES_ITS_PLACE_MS)) {
    refusals.delete(w!.key!);
    return -Infinity;
  }
  return (r.until ??= (r.gone ? r.at : now) + REST_MS);
}

/** Whether what this session asks rests; drawn again as that begins and ends. */
export function useRests(w: Asking | undefined): boolean {
  const [, again] = useState(0);
  const until = restsUntil(w);
  const rests = until > performance.now();
  useEffect(() => {
    const heard = () => again((n) => n + 1);
    onRefusal.add(heard);
    return () => void onRefusal.delete(heard);
  }, []);
  useEffect(() => {
    if (!rests) return;
    const t = setTimeout(() => again((n) => n + 1), until - performance.now() + 1);
    return () => clearTimeout(t);
  }, [rests, until]);
  return rests;
}

/** On an answer while its request rests: said, faded and pressed by nothing (styles.css), and still there for the keyboard to stay on. */
export const RESTS = { 'aria-disabled': true, 'data-rests': '' } as const;

/** Since when an answer to what the session asks now may have been pressed: since it's been on show here, or has rested. */
export function useAskShown(w: Asking | undefined): number {
  const since = useAskSince(w);
  useRests(w);
  return Math.max(since, restsUntil(w));
}

/** Since when this part of the page has shown the question the session is at now; -Infinity with none. */
function useAskSince(w: Pick<Win, 'ask' | 'askId'> | undefined): number {
  const seen = useRef<{ ask: string | null; at: number }>({ ask: null, at: -Infinity });
  const ask = nameOf(w);
  if (seen.current.ask !== ask) seen.current = { ask, at: ask === null ? -Infinity : performance.now() };
  return seen.current.at;
}

/** Its letters alone: a count, a clock or a spinner in it says nothing new. */
const letters = (words = ''): string => words.replace(/\P{L}+/gu, ' ').trim();

/** Which request it is, and whose, not how it's worded just now: an older host has no name for it, and there it's known by its answers. */
const cameAs = (w: Pick<Win, 'uid' | 'ask' | 'askId'> | undefined): string | null => {
  const ask = w?.ask;
  if (!ask) return null;
  if (w.askId || ask.gate?.kind === 'signin') return `${w.uid} ${nameOf(w)}`;
  const asked = (q: { question: string; options: Array<{ label: string }> }) => [letters(q.question), q.options.map((o) => letters(o.label))];
  return JSON.stringify([w.uid, ask.kind, ask.options?.map((o) => [o.key, letters(o.label)]), ask.questions?.map(asked), ask.dialog && asked(ask.dialog)]);
};

/** Since which frame you've seen the request the session is at now, for `readable`, and how long it must have stood; -Infinity with none. A busy page may draw it long after it knows of it. */
export function useAskCame(w: Win | undefined): () => [at: number, rest: number] {
  const ask = cameAs(w);
  const at = useRef(-Infinity);
  const rest = useRef(SETTLE_MS);
  const was = useRef<Win>(undefined);
  useLayoutEffect(() => {
    at.current = ask === null ? -Infinity : Infinity;
    rest.current = nextAfterYours(w, was.current) ? AFTER_MS : SETTLE_MS;
    was.current = w;
    if (ask === null) return;
    const frame = requestAnimationFrame(() => (at.current = performance.now()));
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask]);
  return useCallback(() => [at.current, rest.current], []);
}

/** A card that opens by itself, or asks something else than it did, takes no press for the first 400 ms it
 *  stands: it came under a finger that was after something else, or pressed twice. */
export const SETTLE_MS = 400;
/** On a phone, where it takes the place of the rows, a finger or a click waits longer: it was on its way to a row, and the card's Yes stands there now. (The app's `RowMoves.rest`.) */
export const COMES_MS = 750;
/** One that comes up into the place of a request you've just answered: a second, for the second press of an impatient finger. */
export const AFTER_MS = 1000;

/** The request you last pressed something in, whichever card it stood in: that card may have gone since. */
let usedIn: string | null = null;
const requestOf = (w: Win | undefined) => (w?.ask ? `${w.uid} ${nameOf(w)}` : null);
const wasUsed = (w: Win | undefined) => usedIn !== null && usedIn === requestOf(w);

/**
 * Whether a session now asks the next part of what it asked before. Nothing names a question over its parts,
 * so everything that can must agree: the session, its turn, how many parts, and one more of them answered.
 * If one doesn't, or isn't known, it's another request. The look back, which sends it all, is no part.
 */
export const nextPart = (was?: Win, now?: Win): boolean => !!now?.turnSince && oneOn(was, now);
const oneOn = (was?: Win, now?: Win): boolean => {
  const [a, b] = [was?.ask?.dialog, now?.ask?.dialog];
  return !!a && !!b && was!.uid === now!.uid && (was!.turnSince ?? null) === (now!.turnSince ?? null) && b.total === a.total && b.answered === a.answered + 1;
};

/** That next part, of a question you were answering yourself, for where its card stands: also from a host that names no turn. `before` is what it asked last. */
export const yourNextPart = (before?: Win, now?: Win): boolean => wasUsed(before) && oneOn(before, now);

/** By session: what you last answered, from whichever card, by a press, a key or in words, and when. */
const yours = new Map<string, { to: Pick<Win, 'uid'> & Partial<Win>; at: number }>();
/** Your answer to it is on its way. */
export const answered = (to: Pick<Win, 'uid'> & Partial<Win>, at = performance.now()): void => void yours.set(to.uid, { to, at });
/** Refused, it was no answer: what comes instead rests by the refusal (`refused`), and what the agent asks later is new. */
export const notAnswered = (uid: string): void => void yours.delete(uid);
/** With its card gone in between, the second press of an impatient finger comes no later than this. */
const AGAIN_MS = 5000;
export const justAnswered = (uid: string | undefined, now = performance.now()): boolean => !!uid && now - (yours.get(uid)?.at ?? -Infinity) < AGAIN_MS;
/**
 * Whether what a session asks now is what it asks next after your answer, and may so have come up under the finger that gave
 * it: by the request's name, whichever is heard of first, the reply to your answer or this. `was`: what stood there until
 * now; if you answered that, however long ago. The next part of the same question is none: it counts from your press.
 */
export function nextAfterYours(w: Win | undefined, was?: Win, now = performance.now()): boolean {
  const mine = w?.ask && yours.get(w.uid)?.to;
  if (!mine || nameOf(mine as Win) === nameOf(w) || nextPart(mine as Win, w)) return false;
  return justAnswered(w.uid, now) || (!!was?.ask && was.uid === w.uid && nameOf(was) === nameOf(mine as Win));
}

/**
 * That rule for one card, made `inert` while `held`; tell it with `used` when you press something in it.
 * `itself`: it opened by itself. `before`: what it asked when it last stood here.
 * The next part of a question you answered counts from your last press, however late it comes: nothing is
 * sent before the look back, so a wrong pick there can be put right. One answered elsewhere came unasked.
 * `after`: it opened in the place of one you've just answered, or came up there, open: when. (What the same session asks next is known here.)
 */
export function useSettling(w: Win | undefined, itself: boolean, before?: Win, after: number | boolean = 0): { asked: number; held: boolean; /** It rests for the longer time. */ long: boolean; /** The next part of what you were answering. */ part: boolean; used: () => void } {
  const asked = useAskSince(w);
  const [was, setWas] = useState(() => ({ at: asked, by: w, part: wasUsed(before) && nextPart(before, w), next: nextAfterYours(w) }));
  // Counted, so one that changes again while it waits waits from then.
  const [wait, setWait] = useState(itself || was.next ? 1 : 0);
  const now = useRef(w);
  now.current = w;
  if (asked !== was.at) {
    const next = nextAfterYours(w, was.by);
    setWas({ at: asked, by: w, part: wasUsed(was.by) && nextPart(was.by, w), next });
    // The host's name for a request stays when its screen is only drawn again. An older host has none, and there
    // the words may change under your eyes: only once you used it.
    if (w?.askId || next || wasUsed(was.by)) setWait(wait + 1);
  }
  const part = was.part;
  // Only as it comes there: what it asks next waits as any other does.
  const [opened, setOpened] = useState(asked);
  // Open already, and now in that place: from here on as well.
  const [came, setCame] = useState(after);
  if (after !== came) {
    setCame(after);
    if (after) (setOpened(asked), setWait(wait + 1));
  }
  const long = was.next || (!!after && asked === opened);
  const ms = long ? AFTER_MS : SETTLE_MS;
  // Before it's drawn: a part that comes late enough is never seen taking no press.
  useLayoutEffect(() => {
    if (!wait) return;
    const stood = performance.now();
    let t: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      const left = (part ? lastPress() : stood) + ms - performance.now();
      if (left <= 0) setWait(0);
      else t = setTimeout(look, left);
    };
    look();
    return () => clearTimeout(t);
  }, [wait, part, ms]);
  const [used] = useState(() => () => void (usedIn = requestOf(now.current)));
  return { asked, held: !!wait, long, part, used };
}

/** For a plain Approve or Deny. The session works between two prompts, so its button goes and comes back
 *  new; a second Enter on that one would answer a prompt nobody read. Should a host ever go straight
 *  from one prompt to the next, the button would stay, and so would a key held on it. A dialog left by
 *  Escape may put the keyboard back on it (`left`). */
export function useMayAnswer(w: Win | undefined): () => boolean {
  const shown = useAskShown(w);
  const came = useAskCame(w);
  return () => mayAnswerFromAfar(shown, came);
}

/** Whether a message sent now would answer the question: one of its keys alone ("2", "y"), or any words
 *  where it has neither choices nor a form. Anything else waits in the queue until it's answered. */
export function answersAsk(ask: Ask, text: string): boolean {
  const typed = text.trim().toLowerCase();
  if (ask.options?.length) return ask.options.some((o, i) => o.key === typed || (o.key.startsWith('nav:') && String(i + 1) === typed));
  return ask.kind !== 'choice' && !ask.gate;
}

/** How long after a finger, a button or a key is let go its click may still come. */
const CLICK_MS = 400;

export function listen(target: EventTarget): void {
  // Space or Enter from its press until just after it's let go: a click in that time is its own. Space
  // clicks as it's let go, which may be long after the question it was pressed for is gone.
  let held: { key: string; began: number; repeat: boolean; only: string | null; own: number; quick: boolean; up?: number } | null = null;
  target.addEventListener('keydown', (event) => {
    const e = event as KeyboardEvent;
    pressed(e.key, e.timeStamp, e.repeat, `${e.ctrlKey ? '^' : ''}${e.altKey ? '⌥' : ''}${e.metaKey ? '⌘' : ''}`);
    caretMoved(e.key, e.target, e.timeStamp, e.repeat);
    // With Command down macOS never says a key was let go, and such a key clicks nothing.
    if ((e.key === ' ' && !(e.repeat && held?.key === ' ')) || e.key === 'Enter') held = e.metaKey ? null : { key: e.key, began, repeat, only, own, quick };
    handling = e.timeStamp;
    // Over once every listener has had it; the timer is for one that stops it on its way.
    setTimeout(() => handling === e.timeStamp && (handling = null));
  }, true);
  target.addEventListener('keydown', () => (handling = null));
  target.addEventListener('keyup', (event) => {
    const was = held;
    if (!was || (event as KeyboardEvent).key !== was.key) return;
    was.up = event.timeStamp;
    setTimeout(() => held === was && (held = null));
  }, true);
  // The window left with a key down: its release is told elsewhere.
  target.addEventListener('blur', () => (held = null));
  let down = false;
  let lifted: ReturnType<typeof setTimeout> | undefined;
  const over = () => {
    clearTimeout(lifted);
    down = false;
  };
  target.addEventListener('pointerdown', (e) => {
    clearTimeout(lifted);
    down = true;
    pointed(e.timeStamp);
  }, true);
  // A press that ends without a click (a scroll, a drag, words selected) is over too.
  target.addEventListener('pointerup', () => {
    clearTimeout(lifted);
    lifted = setTimeout(over, CLICK_MS);
  }, true);
  target.addEventListener('pointercancel', over, true);
  // Only text says how it changed (a ticked box doesn't). While a finger is down it's the finger's doing:
  // leaving the field finishes the word.
  target.addEventListener('input', (e) => {
    if (!down && (e as InputEvent).inputType) edited(e.timeStamp, !changing());
  }, true);
  target.addEventListener('click', (e) => {
    if (down) {
      // Its label's or its button's own click comes in the same breath, and is the same press.
      clearTimeout(lifted);
      lifted = setTimeout(over);
    } else if (held && (held.up === undefined || e.timeStamp - held.up <= CLICK_MS)) {
      ({ began, only, own, quick } = held);
      by = 'key';
      // Enter clicks again with every repeat; Space only once, however long it was down.
      repeat = held.key === 'Enter' && held.repeat;
    } else if (handling === null) {
      // Neither a pointer's nor a key's: a screen reader's press, one of its own.
      pointed(e.timeStamp);
    }
  }, true);
}

if (typeof window !== 'undefined') listen(window);
