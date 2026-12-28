// The last thing said in each live session, for lists to show the way a chat app shows a
// conversation's last message: read from the end of the agent's own transcript, and read
// again only when that file has grown. Lists used to show `detail`, the last tool the
// agent ran ("$ git push …"), which says little once a turn is over.
import { open, stat, type FileHandle } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { ADAPTERS, DOC_ADAPTERS, FOLDS } from './feed/feed.ts';
import type { Entry } from './feed/schema.ts';

/**
 * `role`: who said it (the person, or the agent); `text`: its words, plain, clipped; `userAt`: when the
 * person last said something (ms), which is `at` when the person has the last word. Absent when they
 * never did, and until a long transcript has been looked through for it (`LastReplies.look`).
 */
export type LastReply = { role: 'assistant' | 'user'; text: string; at: number; userAt?: number };

/** How much of a transcript's end is read: enough for a long last answer and its tools. */
const TAIL_BYTES = 256 * 1024;
const MAX_CHARS = 300;

/** Harness wrappers around a typed command or its output, which nobody said. */
const WRAPPER = /^<(command-|local-command-|system-reminder|bash-|user-memory-input)/;

/** Plain words for a one- or two-line preview: no Markdown marks, no runs of whitespace. */
export function plain(text: string): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > MAX_CHARS ? flat.slice(0, MAX_CHARS - 1).trimEnd() + '…' : flat;
}

/** The words of a message somebody here said (not a tool, not one from another session, not a harness wrapper), or null. */
function wordsOf(e: Entry): string | null {
  if ((e.role !== 'assistant' && e.role !== 'user') || e.from) return null;
  const words = e.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n').trim();
  return !words || WRAPPER.test(words) ? null : words;
}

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

/** The last message in the final `TAIL_BYTES` of a line transcript, and where its last whole line ends (the next may still be being written). */
async function readTail(file: string, size: number, adapter: string): Promise<{ reply: LastReply | null; upTo: number }> {
  const start = Math.max(0, size - TAIL_BYTES);
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    const got = buf.subarray(0, bytesRead);
    const lines = got.toString('utf8').split('\n');
    // A read from the middle starts inside a line.
    if (start > 0) lines.shift();
    return { reply: lastSaid(entriesOf(lines, adapter)), upTo: start + got.lastIndexOf(NEWLINE) + 1 };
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

/** The whole lines of a file's first `size` bytes, from the last back to `from` (a line begun before that was read before), a piece at a time. Throws when the file is shorter by now. */
async function* linesBack(fh: FileHandle, size: number, from: number): AsyncGenerator<string[]> {
  // The end of a line whose start is further up. Pieces are cut at line ends before they're read as text: no letter is.
  let rest: Buffer[] = [];
  for (let end = size; end > from; ) {
    const start = Math.max(from, end - TAIL_BYTES);
    const buf = Buffer.alloc(end - start);
    if ((await fh.read(buf, 0, buf.length, start)).bytesRead < buf.length) throw new Error('shorter than it was');
    end = start;
    const cut = start > from ? buf.indexOf(NEWLINE) : -1;
    if (start > from && cut < 0) {
      rest.unshift(buf);
      continue;
    }
    yield Buffer.concat([buf.subarray(cut + 1), ...rest]).toString('utf8').split('\n');
    rest = [buf.subarray(0, Math.max(0, cut))];
  }
}

/** The last message in what a transcript held from `from` to `size`, however far back the person's is: read backwards, up to that one. */
async function readBack(file: string, id: string, size: number, from: number, adapter: string): Promise<LastReply | null> {
  const fh = await open(file, 'r');
  try {
    if (String((await fh.stat()).ino) !== id) throw new Error('another file by now');
    let found: LastReply | null = null;
    let after: string[] = [];
    let began = performance.now();
    for await (const lines of linesBack(fh, size, from)) {
      found = lastSaid(entriesOf(lines, adapter, after), found);
      if (found?.userAt !== undefined) break;
      after = lines;
      // Rests as long as it worked: this can go on for seconds, and everything else the host does comes first.
      await pause(Math.min(100, performance.now() - began));
      began = performance.now();
    }
    return found;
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
  /** All before this byte is told by `reply`: it's never read again. Less than where the tail begins: there's a part nobody looked at yet. */
  upTo: number;
  /** The size at which looking further back failed: not tried again before the file changes. */
  failed?: number;
};
const unseen = (k: Known) => k.upTo < k.size - TAIL_BYTES && k.failed !== k.size;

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
    const got = await (lines ? readTail(file, v.size, adapter) : readLastSaid(file, v.size, adapter).then((reply) => ({ reply, upTo: v.size }))).catch(() => null);
    const before = this.known.get(file);
    // Read by somebody else meanwhile, and further.
    if (before && before !== last && before.id === v.id && before.size >= v.size) return;
    // Only grown since: what was read then still holds.
    const grown = before && lines && before.id === v.id && before.size <= v.size ? before : undefined;
    if (!got) {
      this.known.set(file, { adapter, ...v, reply: before?.reply ?? null, upTo: grown?.upTo ?? 0, failed: v.size });
      return;
    }
    const start = lines ? Math.max(0, v.size - TAIL_BYTES) : 0;
    // The person's last message, or all there is, stands in what was read; or nobody looked at a part before it.
    const all = got.reply?.userAt !== undefined || !start || (!!grown && start <= grown.upTo);
    const said = got.reply ?? grown?.reply ?? null;
    const userAt = got.reply?.userAt ?? (start ? grown?.reply?.userAt : undefined);
    this.known.set(file, { adapter, ...v, reply: said && withUserAt(said, userAt), upTo: all ? got.upTo : (grown?.upTo ?? 0) });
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
        const way = (file: string) => { const k = this.known.get(file); return k && unseen(k) ? k.size - k.upTo : Infinity; };
        const file = [...new Set(this.files.values())].sort((a, b) => way(a) - way(b))[0];
        const was = file ? this.known.get(file) : undefined;
        if (!was || !unseen(was)) return;
        const got = await readBack(file, was.id, was.size, was.upTo, was.adapter).then((reply) => ({ reply }), () => null);
        const now = this.known.get(file);
        // Another file by now, or a shorter one: what was read isn't about it.
        if (!now || now.id !== was.id || now.size < was.size) continue;
        if (!got) now.failed = now.size;
        else if (unseen(now)) {
          // The tail held words of somebody's, or `now` still says what stood before this part.
          const said = got.reply && !(now.reply && now.reply.at >= got.reply.at) ? got.reply : now.reply;
          now.reply = said && withUserAt(said, got.reply?.userAt ?? now.reply?.userAt);
          now.upTo = was.size - TAIL_BYTES;
        }
      }
    } finally {
      this.looking = false;
    }
  }
}

const withUserAt = ({ userAt: _, ...said }: LastReply, userAt: number | undefined): LastReply => ({ ...said, ...(userAt === undefined ? {} : { userAt }) });
