// The last thing said in each live session, for lists to show the way a chat app shows a
// conversation's last message: read from the end of the agent's own transcript, and read
// again only when that file has grown. Lists used to show `detail`, the last tool the
// agent ran ("$ git push …"), which says little once a turn is over.
import { open, stat } from 'node:fs/promises';
import { ADAPTERS, DOC_ADAPTERS, FOLDS } from './feed/feed.ts';
import type { Entry } from './feed/schema.ts';

/**
 * `role`: who said it (the person, or the agent); `text`: its words, plain, clipped; `userAt`: when the
 * person last said something (ms), which is `at` when the person has the last word. Absent when it's
 * not in the part of the transcript that was read and wasn't seen before.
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

/** The newest message with words in it (the person's or the agent's), and when the person last spoke, or null. Not one from another session: nobody here said it. */
export function lastSaid(entries: Entry[]): LastReply | null {
  let found: LastReply | null = null;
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

/** The last message in the final `TAIL_BYTES` of a line transcript, or in a whole document (a SQLite store: Gemini's). */
export async function readLastSaid(file: string, size: number, adapter: string): Promise<LastReply | null> {
  const parse = ADAPTERS[adapter];
  if (!parse) {
    const doc = DOC_ADAPTERS[adapter];
    return doc ? lastSaid((await doc(file)) ?? []) : null;
  }
  const start = Math.max(0, size - TAIL_BYTES);
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
    // A read from the middle starts inside a line; the last one may still be being written.
    if (start > 0) lines.shift();
    const entries: Entry[] = [];
    const fold = FOLDS[adapter];
    let was: unknown;
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      try {
        const json = JSON.parse(line);
        // A session's mail with a picture is told from yours only by the line after it.
        const last = entries.at(-1);
        const mail = last && was && fold?.waits(last) ? fold.into(last, json, was) : null;
        if (mail?.from) entries[entries.length - 1] = mail;
        const entry = parse(json, i);
        if (entry) entries.push(entry);
        if (entry || !last || !fold?.past(last, json)) was = entry && json;
      } catch {}
    });
    return lastSaid(entries);
  } finally {
    await fh.close();
  }
}

export type ReplyTarget = { uid: string; file: string; adapter: string };

/**
 * How a conversation stands, to read it again only once it's changed: a line transcript's size; a
 * document's store (without the `#<id>` of one many share) and its write-ahead log, by size and time.
 */
async function versionOf(t: ReplyTarget): Promise<{ size: number; version: string } | null> {
  if (ADAPTERS[t.adapter]) {
    const s = await stat(t.file).catch(() => null);
    return s ? { size: s.size, version: String(s.size) } : null;
  }
  const store = t.file.includes('#') ? t.file.slice(0, t.file.lastIndexOf('#')) : t.file;
  const [s, wal] = await Promise.all([store, `${store}-wal`].map((f) => stat(f).catch(() => null)));
  return s ? { size: s.size, version: `${s.size}:${s.mtimeMs}:${wal?.size ?? 0}:${wal?.mtimeMs ?? 0}` } : null;
}

/** Each live session's last message, kept between ticks. */
export class LastReplies {
  private known = new Map<string, { file: string; version: string; reply: LastReply | null }>();
  private running: Promise<boolean> | null = null;

  /** What `uid` last said, as far as read so far. */
  peek(uid: string): LastReply | null {
    return this.known.get(uid)?.reply ?? null;
  }

  /**
   * Reads again each transcript that grew (or moved) since the last look, one pass at a time;
   * a tick never waits for it and picks up the result on its next pass. True if anything changed.
   */
  refresh(targets: ReplyTarget[]): Promise<boolean> {
    return (this.running ??= this.pass(targets).finally(() => (this.running = null)));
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
    if (prune) for (const uid of [...this.known.keys()]) if (!live.has(uid)) this.known.delete(uid);
    for (const t of targets) {
      const v = await versionOf(t);
      if (!v) continue;
      const before = this.known.get(t.uid);
      if (before && before.file === t.file && before.version === v.version) continue;
      let reply = await readLastSaid(t.file, v.size, t.adapter).catch(() => before?.reply ?? null);
      // A long answer can push the person's last message out of the tail that is read: it's still the last.
      if (reply && reply.userAt === undefined && before?.file === t.file && before.reply?.userAt !== undefined) reply = { ...reply, userAt: before.reply.userAt };
      this.known.set(t.uid, { file: t.file, version: v.version, reply });
      if (JSON.stringify(reply) !== JSON.stringify(before?.reply ?? null)) changed = true;
    }
    return changed;
  }
}
