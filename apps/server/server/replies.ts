// The last thing said in each live session, for lists to show the way a chat app shows a
// conversation's last message: read from the end of the agent's own transcript, and read
// again only when that file has grown. Lists used to show `detail`, the last tool the
// agent ran ("$ git push …"), which says little once a turn is over.
import { open, stat, type FileHandle } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as pause } from 'node:timers/promises';
import { ADAPTERS, DOC_ADAPTERS, FOLDS } from './feed/feed.ts';
import type { Entry } from './feed/schema.ts';
import { plain, wordsOf } from './said.ts';

export { plain };

/**
 * `role`: who said it (the person, or the agent); `text`: its words, plain, clipped; `userAt`: when the
 * person last said something (ms), which is `at` when the person has the last word. Absent when they
 * never did, and until a long transcript has been looked through for it (`LastReplies.look`).
 */
export type LastReply = { role: 'assistant' | 'user'; text: string; at: number; userAt?: number };

/** How much of a transcript's end is read: enough for a long last answer and its tools. */
const TAIL_BYTES = 256 * 1024;

/**
 * The newest message with words in it (the person's or the agent's), and when the person last spoke, or null. Not one from
 * another session: nobody here said it. `found`: the newest of what comes after these.
 */
export function lastSaid(entries: Entry[], found: LastReply | null = null): LastReply | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    const words = wordsOf(e);
    if (words === null) continue;
    if (!found) {
      const text = plain(words);
      if (!text) continue;
      found = { role: e.role as 'assistant' | 'user', text, at: e.at };
    }
    if (e.role === 'user') return { ...found, userAt: e.at };
  }
  return found;
}

/**
 * What these lines of a transcript say. `after`: the lines that follow them, only to tell whose the last message is: a
 * session's mail with a picture is told from yours only by the line after it.
 */
function entriesOf(lines: string[], adapter: string, after: string[] = []): Entry[] {
  const parse = ADAPTERS[adapter];
  const fold = FOLDS[adapter];
  const entries: Entry[] = [];
  let was: unknown;
  const read = (line: string, i: number, more: boolean) => {
    if (!line.trim()) return;
    try {
      const json = JSON.parse(line);
      const last = entries.at(-1);
      const mail = last && was && fold?.waits(last) ? fold.into(last, json, was) : null;
      if (mail?.from) entries[entries.length - 1] = mail;
      const entry = parse(json, i);
      if (entry && more) entries.push(entry);
      if (entry || !last || !fold?.past(last, json)) was = entry && more && json;
    } catch {}
  };
  lines.forEach((line, i) => read(line, i, true));
  for (const line of after) {
    if (!was || !fold?.waits(entries.at(-1)!)) break;
    read(line, 0, false);
  }
  return entries;
}

const NEWLINE = 10;
/** A line longer than this is nobody's message (an agent takes no request that long): passed over, not kept in memory. */
const MAX_LINE = 32 * 1024 * 1024;

/** The last message in the final `TAIL_BYTES` of a line transcript, and where the last line that ends in there does; null where none does. */
async function readTail(file: string, size: number, adapter: string): Promise<{ reply: LastReply | null; end: number | null }> {
  const start = Math.max(0, size - TAIL_BYTES);
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    const got = buf.subarray(0, bytesRead);
    const lines = got.toString('utf8').split('\n');
    // A read from the middle starts inside a line.
    if (start > 0) lines.shift();
    const cut = got.lastIndexOf(NEWLINE);
    return { reply: lastSaid(entriesOf(lines, adapter)), end: cut < 0 ? null : start + cut + 1 };
  } finally {
    await fh.close();
  }
}

/** The last message in the final `TAIL_BYTES` of a line transcript, or in a whole document (a SQLite store: Gemini's). */
export async function readLastSaid(file: string, size: number, adapter: string): Promise<LastReply | null> {
  if (ADAPTERS[adapter]) return (await readTail(file, size, adapter)).reply;
  const doc = DOC_ADAPTERS[adapter];
  return doc ? lastSaid((await doc(file)) ?? []) : null;
}

/**
 * A piece of a file, whole, read into `scratch` and returned as a view of it: the next
 * piece overwrites it, so anything kept past that is copied out first. One scratch for a
 * whole scan, not a fresh buffer per piece: an 80 MB line with no end is some hundreds
 * of pieces, and buffers dropped faster than they are collected still count as held
 * (the 80 MB test saw 67,895,584 bytes that way, over its 64 MB line). Throws when the
 * file is shorter by now.
 */
async function piece(fh: FileHandle, start: number, end: number, scratch: Buffer): Promise<Buffer> {
  const buf = scratch.subarray(0, end - start);
  if ((await fh.read(buf, 0, buf.length, start)).bytesRead < buf.length) throw new Error('shorter than it was');
  return buf;
}

/** The lines of a file from `size` back to `from`, where one begins, a piece at a time. */
async function* linesBack(fh: FileHandle, size: number, from: number): AsyncGenerator<string[]> {
  // The end of a line whose start is further up, copied out of the scratch piece by
  // piece and dropped whole once it passes MAX_LINE: never more than that held, and
  // no second copy of it made to read it (the decoder below takes the pieces in
  // order, so a letter split across two of them still reads as one).
  let rest: Buffer[] = [];
  let held = 0;
  const scratch = Buffer.alloc(TAIL_BYTES);
  for (let end = size; end > from; ) {
    const start = Math.max(from, end - TAIL_BYTES);
    const buf = await piece(fh, start, end, scratch);
    end = start;
    const cut = start > from ? buf.indexOf(NEWLINE) : -1;
    if (start > from && cut < 0) {
      held += buf.length;
      rest = held > MAX_LINE ? [] : [Buffer.from(buf), ...rest];
      continue;
    }
    // Without the line that was too long, if one ends here.
    const upTo = held > MAX_LINE ? buf.lastIndexOf(NEWLINE) + 1 : buf.length;
    const decoder = new StringDecoder('utf8');
    const text = [buf.subarray(cut + 1, upTo), ...rest].map((part) => decoder.write(part)).join('') + decoder.end();
    rest = cut > 0 ? [Buffer.from(buf.subarray(0, cut))] : [];
    held = rest[0]?.length ?? 0;
    yield text.split('\n');
  }
}

/** Where the last line that ends between `from` and `size` does, or null. */
async function lastEnd(fh: FileHandle, size: number, from: number): Promise<number | null> {
  const scratch = Buffer.alloc(TAIL_BYTES);
  for (let end = size; end > from; ) {
    const start = Math.max(from, end - TAIL_BYTES);
    const cut = (await piece(fh, start, end, scratch)).lastIndexOf(NEWLINE);
    if (cut >= 0) return start + cut + 1;
    end = start;
  }
  return null;
}

/**
 * The last message in what a transcript held from `upTo` to `size`, however far back the person's is: read backwards, up to that
 * one. `end`: where the last line in there ends; null where none does, and nothing more was read than what's new since `open`.
 */
async function readBack(file: string, { id, size, upTo, open: seen, adapter }: Known): Promise<{ reply: LastReply | null; end: number | null }> {
  const fh = await open(file, 'r');
  try {
    if (String((await fh.stat()).ino) !== id) throw new Error('another file by now');
    const end = await lastEnd(fh, size, seen);
    if (end === null) return { reply: null, end };
    let found: LastReply | null = null;
    let after: string[] = [];
    let began = performance.now();
    for await (const lines of linesBack(fh, size, upTo)) {
      found = lastSaid(entriesOf(lines, adapter, after), found);
      if (found?.userAt !== undefined) break;
      after = lines;
      // Rests as long as it worked: this can go on for seconds, and everything else the host does comes first.
      await pause(Math.min(100, performance.now() - began));
      began = performance.now();
    }
    return { reply: found, end };
  } finally {
    await fh.close();
  }
}

export type ReplyTarget = { uid: string; file: string; adapter: string };

/**
 * How a conversation stands, to read it again only once it's changed: which file a line transcript is, and its size; a
 * document's store (without the `#<id>` of one many share) and its write-ahead log, by size and time.
 */
async function versionOf(t: ReplyTarget): Promise<{ id: string; size: number; version: string } | null> {
  if (ADAPTERS[t.adapter]) {
    const s = await stat(t.file).catch(() => null);
    return s ? { id: String(s.ino), size: s.size, version: `${s.ino}:${s.size}` } : null;
  }
  const store = t.file.includes('#') ? t.file.slice(0, t.file.lastIndexOf('#')) : t.file;
  const [s, wal] = await Promise.all([store, `${store}-wal`].map((f) => stat(f).catch(() => null)));
  return s ? { id: '', size: s.size, version: `${s.size}:${s.mtimeMs}:${wal?.size ?? 0}:${wal?.mtimeMs ?? 0}` } : null;
}

/** What's known of one conversation. */
type Known = {
  adapter: string;
  id: string;
  size: number;
  version: string;
  reply: LastReply | null;
  /** All before this byte is told by `reply`, and never read again: a place right behind a line's end that was seen, or the start. */
  upTo: number;
  /** No line ends between `upTo` and this byte: one still being written, however long, isn't read again and again. */
  open: number;
  /** Lines behind `upTo` that no tail showed whole: to be looked through. */
  unseen: boolean;
};

/** Conversations remembered beyond the live sessions': one that comes back (a restarted agent's) isn't looked through again. */
const KEEP = 1000;

/** Each live session's last message, kept between ticks. */
export class LastReplies {
  private files = new Map<string, string>();
  private known = new Map<string, Known>();
  private running: Promise<boolean> | null = null;
  private looking = false;

  /** What `uid` last said, as far as read so far. */
  peek(uid: string): LastReply | null {
    return this.known.get(this.files.get(uid) ?? '')?.reply ?? null;
  }

  /**
   * Reads again each transcript that grew (or moved) since the last look, one pass at a time;
   * a tick never waits for it and picks up the result on its next pass. True if anything changed.
   */
  refresh(targets: ReplyTarget[]): Promise<boolean> {
    return (this.running ??= this.pass(targets).finally(() => {
      this.running = null;
      void this.look();
    }));
  }

  /**
   * These sessions read now, after any pass under way: one that just stopped working, whose
   * answer its "finished" alert and Live Activity say, can't wait for the next pass. The others
   * are left as they are.
   */
  async readNow(targets: ReplyTarget[]): Promise<void> {
    await this.running?.catch(() => false);
    await this.pass(targets, false);
  }

  private async pass(targets: ReplyTarget[], prune = true): Promise<boolean> {
    let changed = false;
    const live = new Set(targets.map((t) => t.uid));
    if (prune) for (const uid of [...this.files.keys()]) if (!live.has(uid)) this.files.delete(uid);
    for (const t of targets) {
      const v = await versionOf(t);
      if (!v) continue;
      const shown = JSON.stringify(this.peek(t.uid));
      if (this.known.get(t.file)?.version !== v.version) await this.read(t, v);
      this.files.set(t.uid, t.file);
      if (JSON.stringify(this.peek(t.uid)) !== shown) changed = true;
    }
    if (this.known.size > KEEP) {
      const used = new Set(this.files.values());
      for (const file of [...this.known.keys()].slice(0, this.known.size - KEEP)) if (!used.has(file)) this.known.delete(file);
    }
    return changed;
  }

  private async read({ file, adapter }: ReplyTarget, v: { id: string; size: number; version: string }): Promise<void> {
    const lines = !!ADAPTERS[adapter];
    const last = this.known.get(file);
    const got = await (lines ? readTail(file, v.size, adapter) : readLastSaid(file, v.size, adapter).then((reply) => ({ reply, end: 0 }))).catch(() => null);
    const before = this.known.get(file);
    // Read by somebody else meanwhile, and further.
    if (before && before !== last && before.id === v.id && before.size >= v.size) return;
    // Only grown since: what was read then still holds.
    const grown = before && lines && before.id === v.id && before.size <= v.size ? before : undefined;
    const { upTo, open } = grown ?? { upTo: 0, open: 0 };
    if (!got) {
      this.known.set(file, { adapter, ...v, reply: before?.reply ?? null, upTo, open, unseen: false });
      return;
    }
    const start = lines ? Math.max(0, v.size - TAIL_BYTES) : 0;
    const said = got.reply ?? grown?.reply ?? null;
    const userAt = got.reply?.userAt ?? (start ? grown?.reply?.userAt : undefined);
    const now = { adapter, ...v, reply: said && withUserAt(said, userAt) };
    // The person's last message stands in what was read, or every line that's new does.
    if (got.reply?.userAt !== undefined || upTo >= start) this.known.set(file, { ...now, upTo: got.end ?? upTo, open: v.size, unseen: false });
    // Still the one line that was being written.
    else if (got.end === null && open >= start) this.known.set(file, { ...now, upTo, open: v.size, unseen: false });
    else this.known.set(file, { ...now, upTo, open, unseen: true });
  }

  /**
   * Looks through the part of a long transcript that no tail reached, for when the person last spoke: after a restart of ah
   * nothing else tells it. One transcript at a time, the shortest way first; nothing waits for it, and each is looked through
   * once: from then on what's new is enough.
   */
  private async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      for (;;) {
        const way = (file: string) => { const k = this.known.get(file); return k?.unseen ? k.size - k.open : Infinity; };
        const file = [...new Set(this.files.values())].sort((a, b) => way(a) - way(b))[0];
        const was = file ? this.known.get(file) : undefined;
        if (!was?.unseen) return;
        const got = await readBack(file, was).catch(() => null);
        const now = this.known.get(file);
        // Another file by now, or a shorter one: what was read isn't about it. Or its tail told all meanwhile.
        if (!now || now.id !== was.id || now.size < was.size || !now.unseen) continue;
        // Not tried again before the file changes.
        now.unseen = !!got && now.size > was.size;
        if (!got) continue;
        now.open = was.size;
        if (got.end === null) continue;
        now.upTo = got.end;
        // The tail held words of somebody's, or `now` still says what stood before this part.
        const said = got.reply && !(now.reply && now.reply.at >= got.reply.at) ? got.reply : now.reply;
        now.reply = said && withUserAt(said, got.reply?.userAt ?? now.reply?.userAt);
      }
    } finally {
      this.looking = false;
    }
  }
}

const withUserAt = ({ userAt: _, ...said }: LastReply, userAt: number | undefined): LastReply => ({ ...said, ...(userAt === undefined ? {} : { userAt }) });
