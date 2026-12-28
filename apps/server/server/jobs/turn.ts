// Whether the agent has done what a run's message asked, and which answer is to it: told by where that message
// stands in the conversation and how its turn stands since. Pure: the lines in (jobs/transcript.ts reads them), a
// verdict out (jobs/scheduler.ts acts on it). The table both halves follow is in docs/spec/13-conductor.md.
import type { Entry } from '../feed/schema.ts';
import type { TurnMark } from '../recovery/classify.ts';

/** The message a run asks about: by its id, as the session's queue knows it; `want`: its words, where no id says. */
export type OwnAsk = {
  id: string;
  want: string | null;
  /** Where it was found to stand before. */
  at?: number;
  /** ah stopped as it was typed in, so its id may not be noted: its words say. */
  words?: true;
  /** How long the conversation was when its agent was gone from the window: a turn at work there was broken off. */
  gone?: number;
};

/**
 * How a message's turn stands, as its conversation says (what a run makes of each: docs/spec/13-conductor.md):
 * - `taken`: nothing was said or done to it yet;
 * - `doing`: a command has no result yet, or the agent's words say it goes on;
 * - `did`: a command's result is the last there is;
 * - `said`: words are, of an agent that doesn't mark which are its last;
 * - `ended`: by itself, as the agent's own mark says;
 * - `broken`: an error broke it off, or its agent was gone in the middle of it;
 * - `resumed`: ah had it go on after that, and nothing came yet;
 * - `stopped`: by a person.
 */
export const TURNS = ['taken', 'doing', 'did', 'said', 'ended', 'broken', 'resumed', 'stopped'] as const;
export type Turn = (typeof TURNS)[number];

/**
 * Where one message stands in its conversation, and what came of it. An answer is its own by that place alone: the
 * last the agent said after its line in the same turn, whenever it was written.
 */
export type Own = {
  /** Where its line begins. Null: which one is its own can't be told. */
  at: number | null;
  turn: Turn;
  /** The last the agent said after it in its turn; none once that broke off. */
  reply?: { text: string; at: number };
  /** Another message is in the same turn: what's said is to both. */
  shared?: true;
  /** That turn is closed, or another has begun since: this is all there'll be. */
  over?: true;
  /** The session's conversation is another file by now: nothing more of that turn comes in this one. */
  moved?: true;
};

/** Where the session's queue says a message stands; that it `waits` still; that it was `typed` in, with no line known; null: it isn't known there. */
export type Place = { file: string; turn: number } | 'waits' | 'typed' | null;

/**
 * How far a message got, as the session's own machine knows it. `waits`: in the queue, and it never went in (or its
 * words were taken back out of the box); `sent`: typed in, or that may have been; `moved`: the same, and the session has
 * gone on in another conversation since; `none`: it isn't known there, neither waiting nor typed.
 * Only the first is said again by itself, and the last of a session that ended.
 */
export const WENT = ['waits', 'sent', 'moved', 'none'] as const;
export type Went = (typeof WENT)[number];

/**
 * As far as a conversation was followed. `turn`: how the latest turn stands; `calls`: its commands without a result;
 * `begins`: another has begun, its message is still to come; `said`: the latest message's words; `cut`: that its
 * agent was gone is taken in.
 */
export type Following = { own: Own | null; turn?: Turn; calls?: string[]; begins?: boolean; said?: string; cut?: boolean };
type Line = Pick<Entry, 'role' | 'parts' | 'from' | 'at'>;
/** `at`: its line, by its id (`sure`) or as found before. `since`: when it was typed, where the conversation may hold older ones. */
export type Sought = { want: string | null; at?: number; sure?: boolean; gone?: number; since?: number };

/** How to look for the message `own`, by where the queue says it is; null: it isn't in the conversation. */
export function seek(own: OwnAsk, place: Place): Sought | null {
  if (place === 'waits') return null;
  const gone = own.gone === undefined ? {} : { gone: own.gone };
  if (place && place !== 'typed') return { want: null, at: place.turn, sure: true, ...gone };
  if (own.at !== undefined) return { want: own.want, at: own.at, ...gone };
  // Not known there: taken out of the queue, or never in it. The same words are somebody else's.
  return place || own.words ? { want: own.want, ...gone } : null;
}

export const wordsOf = (e: Pick<Entry, 'role' | 'parts' | 'from'>): string => {
  const text = e.parts.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join('\n').trim();
  // What ah said about a question is known by its run: an answer can be one short word.
  return e.role === 'user' && text && e.from?.run ? `${text}\n${e.from.run}` : text;
};

/** ah itself had a turn go on after a limit, a crash or a restart: no message of anybody's. */
const goesOn = (e: Pick<Entry, 'from'>): boolean => e.from?.by === 'ah' && (e.from.event === 'continue' || e.from.event === 'interrupted');
const stopped = (e: Pick<Entry, 'parts'>): boolean => e.parts.some((p) => p.type === 'notice' && p.kind === 'interrupted');
const isMessage = (e: Pick<Entry, 'role' | 'parts'>, text: string): boolean => e.role === 'user' && (!!text || e.parts.some((p) => p.type === 'media'));
const works = (e: Pick<Entry, 'role' | 'parts'>): boolean => e.role === 'tool' || (e.role === 'assistant' && e.parts.some((p) => p.type === 'tool_call'));

/** The commands without a result after one more line. */
function callsAfter(calls: string[], e: Line): string[] {
  const left = new Set(calls);
  for (const p of e.parts) {
    if (p.type === 'tool_call') left.add(p.call.id);
    else if (p.type === 'tool_result') left.delete(p.result.callId);
  }
  return [...left];
}

/** How the turn stands after a line that is no message; null: as before (a thought, a note). */
function onward(f: Following, e: Line, mark: TurnMark | null): Pick<Following, 'turn' | 'calls'> | null {
  // Its own word that it ended stands, whatever comes of a turn it begins by itself.
  if (f.turn === 'ended' && (stopped(e) || mark === 'failed')) return null;
  if (stopped(e)) return { turn: 'stopped', calls: [] };
  if (mark === 'failed') return f.turn === 'stopped' ? null : { turn: 'broken', calls: [] };
  if (mark === 'over') return f.turn === 'stopped' || f.turn === 'broken' ? null : { turn: 'ended', calls: [] };
  if (works(e)) {
    const calls = callsAfter(f.calls ?? [], e);
    return { turn: calls.length ? 'doing' : 'did', calls };
  }
  if (e.role !== 'assistant' || !wordsOf(e)) return null;
  if (mark === 'goes on') return { turn: 'doing', calls: f.calls ?? [] };
  // It speaks once it has its results, also where they aren't written down.
  return { turn: mark === 'ends' ? 'ended' : 'said', calls: [] };
}

/** How much earlier than ah noted it a message's own time may be: agents write theirs from their own start of it. */
const CLOCK_MS = 2000;

/** Whether a message that comes now is in the turn there is. One is never given to an agent whose command has no result: that turn broke off. */
const joins = (f: Following, mark: TurnMark | null): boolean => !f.begins && (f.turn === 'taken' || (f.turn === 'did' && mark !== 'opens'));

/**
 * One line further on, by the table in docs/spec/13-conductor.md. `mark`: what the agent's own line says of its turn.
 * `key`: where it begins; under 0 it stands before where its own is looked for.
 */
export function follow(f: Following, e: Line, key: number, o: Sought, mark: TurnMark | null = null): Following {
  if (o.gone !== undefined && key >= o.gone) f = brokenOff(f);
  const text = wordsOf(e);
  const message = isMessage(e, text);
  const itsWords = message && !!o.want && text.includes(o.want) && !(o.since !== undefined && e.at && e.at < o.since - CLOCK_MS);
  const { own } = f;
  if (own?.at === null) return f;
  // Typed in twice, with nothing in between, is one question.
  const again = message && !f.begins && f.turn === 'taken' && f.said === text;

  if (!own && key >= 0 && (o.at === undefined ? itsWords : key >= o.at)) {
    if (o.at !== undefined && !(key === o.at && message && (o.sure || itsWords))) return { ...f, own: { at: null, turn: 'taken' } };
    return { own: { at: key, turn: 'taken', ...(!again && joins(f, mark) ? { shared: true } : {}) }, turn: 'taken', calls: [], begins: false, said: text };
  }
  // Its line isn't known, and another one has its words.
  if (own && itsWords && o.at === undefined && !again) return { ...f, own: { at: null, turn: 'taken' } };
  if (own?.over) return f;

  if (message) {
    if (again) return f;
    const next: Following = { ...f, turn: 'taken', calls: [], begins: false, said: text };
    if (!own) return next;
    const { at, turn, reply, shared } = own;
    // What it said before isn't the answer: it's asked to go on from there.
    if (goesOn(e)) return { ...next, turn: 'resumed', own: { at, turn: 'resumed', ...(shared ? { shared } : {}) } };
    if (joins(f, mark)) return { ...next, own: { ...own, turn: 'taken', shared: true } };
    const done = turn === 'ended' || turn === 'said' || turn === 'stopped';
    return { ...next, own: { at, turn: done ? turn : 'broken', ...(done && reply ? { reply } : {}), ...(shared ? { shared } : {}), over: true } };
  }
  // It says so before the message it's for.
  if (mark === 'begins') return { ...f, begins: true };
  const now = onward(f, e, mark);
  if (!now) return f;
  if (!own) return { ...f, ...now, begins: false };
  const reply = now.turn === 'broken' ? undefined : e.role === 'assistant' && text ? { text, at: e.at } : own.reply;
  return { ...f, ...now, begins: false, own: { at: own.at, turn: now.turn!, ...(reply ? { reply } : {}), ...(own.shared ? { shared: true } : {}), ...(mark === 'over' && now.turn === 'ended' ? { over: true } : {}) } };
}

/** Its agent was gone here: a turn that hadn't ended broke off. */
export function brokenOff(f: Following): Following {
  const { own } = f;
  if (f.cut || !own || own.at === null) return f;
  if (own.over || own.turn === 'ended' || own.turn === 'stopped') return { ...f, cut: true };
  return { ...f, cut: true, turn: 'broken', calls: [], own: { at: own.at, turn: 'broken', ...(own.shared ? { shared: true } : {}) } };
}

/**
 * What a run comes to by how its message's turn stands (`Turn`), line by line the table in
 * docs/spec/13-conductor.md: done, why that can't be told, or null while it goes on. `settled`: the session is at
 * rest; `quiet`: for a while, nothing written; `gone`: its agent isn't in the window; `left`: it went in the middle of
 * this turn, some time ago, and neither the turn nor ah has gone on since.
 */
export function comesTo(own: Own, o: { settled: boolean; quiet: boolean; gone: boolean; left: boolean }): 'done' | { why: string } | null {
  const rests = o.settled || o.gone || !!own.over || !!own.moved;
  if (own.at === null) return rests ? { why: 'which answer in the conversation is to its message can’t be told' } : null;
  if (own.turn === 'ended') return rests ? 'done' : null;
  if (own.turn === 'stopped') return rests ? { why: 'its turn was stopped before it was done' } : null;
  if (own.over || own.moved) return own.turn === 'said' ? 'done' : { why: own.over ? 'its turn broke off, and another message came before it went on' : 'its conversation went on in another file in the middle of its turn' };
  if (o.left) return { why: 'its agent went away in the middle of its turn' };
  if (o.gone || !o.settled) return null;
  return own.turn === 'said' || (own.turn === 'did' && o.quiet) ? 'done' : null;
}
