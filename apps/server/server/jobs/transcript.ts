// What a scheduled run needs from a session's transcript: the messages typed and the
// replies written after a mark (the byte length before the run spoke). Bounded: a long
// turn can write megabytes, so only the head of what's new (where the message lands)
// and its tail (where the latest reply is) are read. Whose answer a reply is, its place
// says (`ownAfter`), which misses nothing in between.
import { open, stat } from 'node:fs/promises';
import { ADAPTERS } from '../feed/feed.ts';
import type { Entry } from '../feed/schema.ts';
import { transcriptErrors } from '../recovery/classify.ts';

const SPAN = 2 * 1024 * 1024;

export type AfterMark = { size: number; user: string[]; replies: Array<{ text: string; at: number }> };

/** The message a run asks about: by its id, as the session's queue knows it; `want`: its words, where no id says. */
export type OwnAsk = {
  id: string;
  want: string | null;
  /** Where it was found to stand before. */
  at?: number;
  /** ah stopped as it was typed in, so its id may not be noted: its words say. */
  words?: true;
};

/**
 * Where one message stands in its conversation, and what came of it. An answer is its own by that place alone: the
 * last the agent said after its line in the same turn, whenever it was written. The next message begins another
 * turn once the agent had said its last; one that comes while it's at work is in this one.
 */
export type Own = {
  /** Where its line begins. Null: which one is its own can't be told. */
  at: number | null;
  /** The last the agent said after it in its turn. */
  reply?: { text: string; at: number };
  /** Something it did stands after that: it may not have been done. */
  open?: true;
  /** Its turn was stopped. */
  cut?: true;
  /** An error broke its turn off (a usage limit), or ah had it go on after one: nothing was said since. */
  broke?: true;
  /** Another message is in the same turn: what's said is to both. */
  shared?: true;
  /** Another turn has begun since: this is all there'll be. */
  over?: true;
};

/** Where the session's queue says a message stands; that it `waits` still; that it was `typed` in, with no line known; null: it isn't known there. */
export type Place = { file: string; turn: number } | 'waits' | 'typed' | null;

/** As far as a conversation was followed: `said`, the last message's words until its own is found, then those of its own; `busy`: that turn hadn't ended when its own came. */
type Following = { own: Own | null; said: string; busy?: boolean };
/** `at`: its line, by its id (`sure`) or as found before. */
type Sought = { want: string | null; at?: number; sure?: boolean };

/** How to look for the message `own`, by where the queue says it is; null: it isn't in the conversation. */
export function seek(own: OwnAsk, place: Place): Sought | null {
  if (place === 'waits') return null;
  if (place && place !== 'typed') return { want: null, at: place.turn, sure: true };
  if (own.at !== undefined) return { want: own.want, at: own.at };
  // Not known there: taken out of the queue, or never in it. The same words are somebody else's.
  return place || own.words ? { want: own.want } : null;
}

const wordsOf = (e: Pick<Entry, 'role' | 'parts' | 'from'>): string => {
  const text = e.parts.map((p) => (p.type === 'text' ? p.text : '')).filter(Boolean).join('\n').trim();
  // What ah said about a question is known by its run: an answer can be one short word.
  return e.role === 'user' && text && e.from?.run ? `${text}\n${e.from.run}` : text;
};

/** ah itself had a turn go on after a limit, a crash or a restart: no message of anybody's. */
const goesOn = (e: Pick<Entry, 'from'>): boolean => e.from?.by === 'ah' && (e.from.event === 'continue' || e.from.event === 'interrupted');
const stopped = (e: Pick<Entry, 'parts'>): boolean => e.parts.some((p) => p.type === 'notice' && p.kind === 'interrupted');
const isMessage = (e: Pick<Entry, 'role' | 'parts'>, text: string): boolean => e.role === 'user' && (!!text || e.parts.some((p) => p.type === 'media'));
const works = (e: Pick<Entry, 'role' | 'parts'>): boolean => e.role === 'tool' || (e.role === 'assistant' && e.parts.some((p) => p.type === 'tool_call'));

/** One entry further on, up to its own message: what it came into. */
function ahead(f: Following, e: Pick<Entry, 'role' | 'parts' | 'from'>): Following {
  const text = wordsOf(e);
  if (stopped(e)) return { ...f, busy: false };
  if (isMessage(e, text)) return { ...f, busy: true, said: text };
  if (works(e)) return { ...f, busy: true, said: '' };
  return e.role === 'assistant' && text ? { ...f, busy: false } : f;
}

/** One entry further on. `error`: the agent's own notice that an error broke its turn off. */
export function follow(f: Following, e: Pick<Entry, 'role' | 'parts' | 'from' | 'at'>, key: number, o: Sought, error = false): Following {
  const text = wordsOf(e);
  const message = isMessage(e, text);
  const itsWords = message && !!o.want && text.includes(o.want);
  const { own } = f;
  if (!own) {
    if (o.at === undefined ? !itsWords : key < o.at) return ahead(f, e);
    if (o.at !== undefined && !(key === o.at && message && (o.sure || itsWords))) return { ...f, own: { at: null } };
    // Typed in twice, with nothing in between, is one question.
    return { own: { at: key, ...(f.busy && f.said !== text ? { shared: true } : {}) }, said: text };
  }
  if (own.at === null) return f;
  // Its line isn't known, and another one has its words.
  const twice = !own.reply && !own.open && !own.cut && !own.broke && text === f.said;
  if (itsWords && o.at === undefined && !twice) return { ...f, own: { at: null } };
  if (own.over) return f;
  const { at, shared } = own;
  const so = { at, ...(shared ? { shared } : {}) };
  if (stopped(e)) return { ...f, own: { ...own, cut: true } };
  // What it said before isn't the answer: it's asked to go on from there.
  if ((error && !own.cut) || (message && goesOn(e))) return { ...f, own: { ...so, broke: true } };
  if (message) {
    if (twice) return f;
    if (own.cut || (own.reply && !own.open)) return { ...f, own: { ...own, over: true } };
    return { ...f, own: { ...own, shared: true } };
  }
  const reply = e.role === 'assistant' && text ? { text, at: e.at } : own.reply;
  if (works(e)) return { ...f, own: { ...so, ...(reply ? { reply } : {}), open: true } };
  return e.role === 'assistant' && text ? { ...f, own: { ...so, reply } } : f;
}

/** How far each message asked about was followed, so a long turn is read once. The latest used are kept. */
const followed = new Map<string, Following & { pos: number }>();
const FOLLOWED = 100;
/** How much before its line is read, for whether it came into a turn at work. */
const BEFORE = 256 * 1024;

async function ownIn(file: string, adapter: string, from: number, o: Sought): Promise<Own | null> {
  const parse = ADAPTERS[adapter];
  const size = (await stat(file).catch(() => null))?.size;
  const start = o.at ?? from;
  // Not a conversation with that line in it any more.
  if (!parse || size === undefined || start > size) return o.at === undefined ? null : { at: null };
  const key = JSON.stringify([file, adapter, start, o]);
  const was = followed.get(key);
  let f: Following & { pos: number } = was && was.pos <= size ? was : { own: null, said: '', pos: start };
  if (f.pos < size) {
    const fh = await open(file, 'r');
    const take = (line: string, at: number | null): boolean => {
      if (!line.trim()) return true;
      let d: unknown;
      try {
        d = JSON.parse(line);
      } catch {
        return false;
      }
      const e = parse(d, 1);
      if (at === null) {
        if (e) f = { ...f, ...ahead(f, e) };
        return true;
      }
      const error = /"(isApiErrorMessage|error|stream_error)"/.test(line) && transcriptErrors(adapter, [line]).length > 0;
      if (e || error) f = { ...f, ...follow(f, e ?? { role: 'system', parts: [], at: 0 }, at, o, error) };
      return true;
    };
    try {
      if (f.pos === start && !f.own && start > 0) {
        const from = Math.max(0, start - BEFORE);
        const lines = (await slice(file, from, start - from)).split('\n');
        // The first is cut, unless the file begins there. Its own isn't among them.
        for (const line of from ? lines.slice(1) : lines) take(line, null);
      }
      for (let length = SPAN; f.pos < size; ) {
        const buf = Buffer.alloc(Math.min(length, size - f.pos));
        const { bytesRead } = await fh.read(buf, 0, buf.length, f.pos);
        if (!bytesRead) break;
        const { pos } = f;
        let at = 0;
        for (let end = buf.indexOf(0x0a); end >= 0 && end < bytesRead; end = buf.indexOf(0x0a, at)) {
          take(buf.toString('utf8', at, end), pos + at);
          at = end + 1;
        }
        // The last line may still be being written: from its start the next time, unless it's whole.
        const last = pos + bytesRead >= size;
        if (last && at < bytesRead && take(buf.toString('utf8', at, bytesRead), pos + at)) at = bytesRead;
        f = { ...f, pos: pos + at };
        if (last) break;
        length = at ? SPAN : length * 2;
      }
    } finally {
      await fh.close();
    }
  }
  followed.delete(key);
  followed.set(key, f);
  if (followed.size > FOLLOWED) followed.delete(followed.keys().next().value!);
  return f.own;
}

/** Where the message `own` stands in a session's conversation (null: it isn't in it), and what came after it. */
export async function ownAfter(file: string, adapter: string, from: number, own: OwnAsk, place: Place): Promise<(AfterMark & { own: Own | null }) | null> {
  const size = (await stat(file).catch(() => null))?.size;
  if (size === undefined || !ADAPTERS[adapter]) return null;
  const o = seek(own, place);
  // In the file it was found in: the session may have begun another conversation since.
  const where = o?.sure && place && typeof place === 'object' ? place.file : file;
  return { size, user: [], replies: [], own: o && (await ownIn(where, adapter, from, o)) };
}

async function slice(file: string, from: number, length: number): Promise<string> {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await fh.read(buf, 0, length, from);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

export async function readAfter(file: string, adapter: string, from: number): Promise<AfterMark | null> {
  const parse = ADAPTERS[adapter];
  const s = await stat(file).catch(() => null);
  if (!s || !parse) return null;
  if (from >= s.size) return { size: s.size, user: [], replies: [] };
  const spans: string[] = [];
  if (s.size - from <= 2 * SPAN) spans.push(await slice(file, from, s.size - from));
  else spans.push(await slice(file, from, SPAN), await slice(file, s.size - SPAN, SPAN));
  const user: string[] = [];
  const replies: Array<{ text: string; at: number }> = [];
  let seq = 0;
  for (const span of spans) {
    for (const line of span.split('\n')) {
      if (!line.trim()) continue;
      let d: unknown;
      try {
        d = JSON.parse(line);
      } catch {
        continue; // a span's cut first or last line
      }
      const e = parse(d, ++seq);
      if (!e) continue;
      const text = wordsOf(e);
      if (!text) continue;
      if (e.role === 'user') user.push(text);
      else if (e.role === 'assistant') replies.push({ text, at: e.at });
    }
  }
  return { size: s.size, user, replies };
}

/**
 * Complete lines written after byte `from` (at most the last 1 MB of them), and the
 * file's length now. A first line cut by the window is dropped; so is an unfinished last one.
 */
export async function linesAfter(file: string, from: number): Promise<{ size: number; lines: string[] }> {
  const s = await stat(file).catch(() => null);
  if (!s || from >= s.size) return { size: s?.size ?? 0, lines: [] };
  const start = Math.max(from, s.size - 1024 * 1024);
  const text = await slice(file, start, s.size - start);
  const lines = text.split('\n');
  if (start > from) lines.shift();
  const done = text.endsWith('\n');
  if (!done) lines.pop();
  // An unfinished last line is read again next time, from where it starts.
  const size = done ? s.size : s.size - Buffer.byteLength(text.slice(text.lastIndexOf('\n') + 1));
  return { size, lines: lines.filter((l) => l.trim()) };
}
