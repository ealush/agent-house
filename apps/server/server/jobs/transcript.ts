// What a scheduled run needs from a session's transcript: the messages typed and the
// replies written after a mark (the byte length before the run spoke). Bounded: a long
// turn can write megabytes, so only the head of what's new (where the message lands)
// and its tail (where the latest reply is) are read. Whose answer a reply is, its place
// says (`ownAfter`), which misses nothing in between.
import { open, stat } from 'node:fs/promises';
import { ADAPTERS, DOC_ADAPTERS } from '../feed/feed.ts';
import { UNREAD } from '../feed/landed.ts';
import type { Entry } from '../feed/schema.ts';
import { storeVersion } from '../feed/storeVersion.ts';
import { turnMark } from '../recovery/classify.ts';
import { brokenOff, follow, seek, wordsOf, type Following, type Own, type OwnAsk, type Place, type Sought } from './turn.ts';

const SPAN = 2 * 1024 * 1024;

/** `gone`: its agent isn't in its window any more. */
export type AfterMark = { size: number; user: string[]; replies: Array<{ text: string; at: number }>; gone?: true };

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
  if (!parse || size === undefined || start > size) return o.at === undefined ? null : { at: null, turn: 'taken' };
  const key = JSON.stringify([file, adapter, start, o]);
  const was = followed.get(key);
  let f: Following & { pos: number } = was && was.pos <= size ? was : { own: null, pos: start };
  if (f.pos < size) {
    const fh = await open(file, 'r');
    const take = (line: string, at: number): boolean => {
      if (!line.trim()) return true;
      let d: unknown;
      try {
        d = JSON.parse(line);
      } catch {
        return false;
      }
      const e = parse(d, 1);
      const mark = turnMark(adapter, d);
      if (e || mark) f = { ...f, ...follow(f, e ?? { role: 'system', parts: [], at: 0 }, at, o, mark) };
      return true;
    };
    try {
      if (f.pos === start && !f.own && start > 0) {
        const from = Math.max(0, start - BEFORE);
        const lines = (await slice(file, from, start - from)).split('\n');
        // The first is cut, unless the file begins there. Its own isn't among them.
        for (const line of from ? lines.slice(1) : lines) take(line, -1);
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
  if (o.gone !== undefined && f.pos >= o.gone) f = { ...f, ...brokenOff(f) };
  followed.delete(key);
  followed.set(key, f);
  if (followed.size > FOLLOWED) followed.delete(followed.keys().next().value!);
  return f.own;
}

/** The whole conversations last read (agy, opencode, Hermes, goose keep no line file), by where they are: read again only once one changed. */
const stores = new Map<string, { version: string; entries: Entry[] }>();
const STORES = 20;
/** Those that give a place out again: a message taken back leaves it to the next one, and older ones deleted move the rest up. */
const REUSES = new Set(['gemini', 'opencode']);

/**
 * Such a conversation, in order; null when there's none to read. An entry's place in it is its `seq`, as it is for
 * the queue that says where a message went in (feed/landed.ts), and its `size` is one past the last.
 */
async function entriesOf(source: string, adapter: string): Promise<Entry[] | null> {
  const key = `${adapter} ${source}`;
  // Asked before it's read: what's written meanwhile is a change.
  const stands = await storeVersion(source, adapter);
  const had = stores.get(key);
  if (had && stands?.settled && had.version === stands.version) return had.entries;
  const entries = (await DOC_ADAPTERS[adapter]?.(source).catch(() => null)) ?? null;
  stores.delete(key);
  if (entries && stands?.settled) stores.set(key, { version: stands.version, entries });
  if (stores.size > STORES) stores.delete(stores.keys().next().value!);
  return entries;
}

const sizeOf = (entries: Entry[]): number => (entries.at(-1)?.seq ?? -1) + 1;

function ownAmong(entries: Entry[], from: number, o: Sought): Own | null {
  const start = o.at ?? from;
  if (o.at !== undefined && start >= sizeOf(entries)) return { at: null, turn: 'taken' };
  let f: Following = { own: null };
  // Its words are there, and whether they're of before or after isn't known.
  if (from === UNREAD && o.at === undefined) return o.want && entries.some((e) => e.role === 'user' && wordsOf(e).includes(o.want!)) ? { at: null, turn: 'taken' } : null;
  // None of these agents says which of its words are its last, or that its turn is over.
  for (const e of entries) f = follow(f, e, e.seq < start ? -1 : e.seq, o);
  if (o.gone !== undefined && sizeOf(entries) >= o.gone) f = brokenOff(f);
  return f.own;
}

/** One conversation: how long it is, and where the message `o` stands in it. */
type Conversation = { size: number; own: (from: number, o: Sought) => Own | null | Promise<Own | null> };

/** The one kept at `source`, a file of lines or its agent's own store; null when there's none to read. */
async function conversationAt(source: string | null, adapter: string): Promise<Conversation | null> {
  if (source === null) return null;
  if (DOC_ADAPTERS[adapter]) {
    const entries = await entriesOf(source, adapter);
    return entries && { size: sizeOf(entries), own: (from, o) => ownAmong(entries, from, o) };
  }
  const size = (await stat(source).catch(() => null))?.size;
  return size === undefined || !ADAPTERS[adapter] ? null : { size, own: (from, o) => ownIn(source, adapter, from, o) };
}

/** The conversation a message was typed into, which its session has left since: its file, once ah has found it, and when that was. */
export type Left = { file: string | null; at: number };

/**
 * Where the message `own` stands in a session's conversation (null: it isn't in it), and what came after it. `file`: the
 * one it's in now; null: it was cleared, and has none yet. `left`: the one it was typed into, when that's another.
 * `typedAt`: when it was typed in, where that's known.
 */
export async function ownAfter(file: string | null, adapter: string, from: number, own: OwnAsk, place: Place, left: Left | null = null, typedAt?: number): Promise<(AfterMark & { own: Own | null }) | null> {
  let o = seek(own, place);
  // It couldn't be read as the message was typed: what's new in it since, the entries' own times say.
  if (o && !o.sure && from === UNREAD && typedAt !== undefined) [o, from] = [{ ...o, since: typedAt }, 0];
  const now = await conversationAt(file, adapter);
  if (o && !o.sure && left) {
    const said = { size: now?.size ?? 0, user: [], replies: [] };
    // First where it was typed in; or it waited in the agent's own hands, and went into the new one.
    const there = (await (await conversationAt(left.file, adapter))?.own(from, o)) ?? null;
    if (there && there.at !== null) return { ...said, own: { ...there, moved: true } };
    const here = (await now?.own(0, { ...o, since: left.at })) ?? null;
    return { ...said, own: here && here.at !== null ? here : there ? { ...there, moved: true } : here };
  }
  // In the file it was found in: the session may have begun another conversation since.
  const where = o?.sure && place && typeof place === 'object' ? place.file : file;
  const its = where === file ? now : await conversationAt(where, adapter);
  const size = (now ?? (file === null ? its : null))?.size;
  if (size === undefined) return null;
  // By its place alone only where that's never another's.
  const asked = o?.sure && REUSES.has(adapter) ? { ...o, want: own.want, sure: false } : o;
  // No conversation there: not one with that line in it any more.
  const found = o && (its ? await its.own(from, asked!) : o.at === undefined ? null : { at: null, turn: 'taken' as const });
  return { size, user: [], replies: [], own: found && where !== file ? { ...found, moved: true } : found };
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
  if (DOC_ADAPTERS[adapter]) {
    const entries = await entriesOf(file, adapter);
    // Asked how long it is, for what comes after: not "nothing in it yet".
    if (!entries && from === UNREAD && (await storeVersion(file, adapter))) return { size: UNREAD, user: [], replies: [] };
    return entries && { size: sizeOf(entries), ...saidIn(entries.filter((e) => e.seq >= from)) };
  }
  const parse = ADAPTERS[adapter];
  const s = await stat(file).catch(() => null);
  if (!s || !parse) return null;
  if (from >= s.size) return { size: s.size, user: [], replies: [] };
  const spans: string[] = [];
  if (s.size - from <= 2 * SPAN) spans.push(await slice(file, from, s.size - from));
  else spans.push(await slice(file, from, SPAN), await slice(file, s.size - SPAN, SPAN));
  const entries: Entry[] = [];
  for (const span of spans) {
    for (const line of span.split('\n')) {
      if (!line.trim()) continue;
      let d: unknown;
      try {
        d = JSON.parse(line);
      } catch {
        continue; // a span's cut first or last line
      }
      const e = parse(d, entries.length + 1);
      if (e) entries.push(e);
    }
  }
  return { size: s.size, ...saidIn(entries) };
}

function saidIn(entries: Entry[]): Pick<AfterMark, 'user' | 'replies'> {
  const user: string[] = [];
  const replies: Array<{ text: string; at: number }> = [];
  for (const e of entries) {
    const text = wordsOf(e);
    if (!text) continue;
    if (e.role === 'user') user.push(text);
    else if (e.role === 'assistant') replies.push({ text, at: e.at });
  }
  return { user, replies };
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
