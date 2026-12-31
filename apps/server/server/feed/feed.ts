// Reads a harness transcript incrementally into normalized entries. Transcripts are
// append-only JSONL, so a byte offset is a complete cursor and the line number is a
// stable sequence. A file that shrinks or is replaced bumps `generation`, telling
// every reader to rebuild instead of appending onto a projection that no longer holds.
import { open, stat } from 'node:fs/promises';
import type { Entry } from './schema.ts';
import { withoutLinkHints } from '../sessionLinks.ts';
import { readMessage } from '../envelope.ts';
import { claudeAwaitsImageSources, claudeBeforeImageSources, claudePromptParent, claudeTypedAgain, parseClaudeLine, parseClaudeSubagentLine, withClaudeImageSources } from './adapters/claude.ts';
import { codexWaits, parseCodexLine } from './adapters/codex.ts';
import { parseGrokLine } from './adapters/grok.ts';
import { parseMuseLine } from './adapters/muse.ts';
import { loadOpencode } from './adapters/opencode.ts';
import { loadHermes } from './adapters/hermes.ts';
import { loadAgy } from './adapters/agy.ts';
import { parseCopilotLine } from './adapters/copilot.ts';
import { parsePiLine } from './adapters/pi.ts';
import { loadGoose } from './adapters/goose.ts';
import { parseKimiLine } from './adapters/kimi.ts';
import { parseCursorLine } from './adapters/cursor.ts';
import { parseDroidLine } from './adapters/droid.ts';
import { parseVibeLine } from './adapters/vibe.ts';

export type Adapter = (line: unknown, seq: number) => Entry | null;

/** Adapter table: one per harness; presets opt in with `feed: '<name>'`. */
export const ADAPTERS: Record<string, Adapter> = asTyped({
  claude: parseClaudeLine,
  /** A Claude Code subagent's transcript (server/subagents). */
  'claude-subagent': parseClaudeSubagentLine,
  codex: parseCodexLine,
  grok: parseGrokLine,
  muse: parseMuseLine,
  copilot: parseCopilotLine,
  pi: parsePiLine,
  kimi: parseKimiLine,
  cursor: parseCursorLine,
  droid: parseDroidLine,
  vibe: parseVibeLine,
});

/**
 * A line that finishes the entry before it: `waits` says an entry may have more coming on
 * the next line, `into` gives it with that line folded in (null: the line is its own). `was`: the entry's own line.
 * `past`: a line that can stand between the two.
 */
export type Fold = { waits: (e: Entry) => boolean; into: (e: Entry, line: unknown, was: unknown) => Entry | null; past: (e: Entry, line: unknown) => boolean };

export const FOLDS: Record<string, Fold> = {
  /** Where the pictures came from that Claude Code took out of your message, or out of a session's: only then is it read as that. */
  claude: { waits: claudeAwaitsImageSources, into: (e, line, was) => asTypedEntry(withClaudeImageSources(e, line, was)), past: claudeBeforeImageSources },
};

/**
 * A message of yours that took the place of one the agent dropped unanswered: `parent` says where
 * a line hangs in the conversation (two of yours on the same one: the second replaced the first),
 * `rest` gives the second as shown when it repeats the first (null: as it is).
 */
export type Resend = { parent: (line: unknown) => string | null; rest: (was: Entry, e: Entry) => Entry | null };

export const RESENDS: Record<string, Resend> = {
  /** Send Now's stop hands back a prompt Claude Code never answered; it goes in again ahead of the urgent one. */
  claude: { parent: claudePromptParent, rest: claudeTypedAgain },
};

/** The same rule for readers that walk a transcript themselves (exports): each entry as shown. */
export class ResendTracker {
  private prompt: { entry: Entry; parent: string } | null = null;
  private readonly resend: Resend | undefined;
  constructor(resend: Resend | undefined) { this.resend = resend; }
  reset() { this.prompt = null; }
  shown(entry: Entry, line: unknown): Entry {
    const parent = typeof line === 'string' || line === null ? line : this.resend?.parent(line) ?? null;
    const was = parent && this.prompt?.parent === parent ? this.prompt.entry : null;
    if (parent && entry.role === 'user' && entry.step === 'message') this.prompt = { entry, parent };
    return (was && this.resend?.rest(was, entry)) || entry;
  }
}

/**
 * Your messages as you typed them: the line ah put after a session's link
 * (server/sessionLinks.ts) is the agent's to read, not part of what you said. One ah typed
 * for another session or for the host (server/envelope.ts) is its body, `from` that session.
 */
function asTypedEntry(e: Entry | null): Entry | null {
  if (!e || e.role !== 'user') return e;
  const texts = e.parts.filter((p) => p.type === 'text');
  const wrapped = texts.length === 1 ? readMessage(texts[0].text) : null;
  if (wrapped) e = { ...e, from: wrapped.from, parts: e.parts.map((p) => (p === texts[0] ? { type: 'text', text: wrapped.body } : p)) };
  let changed = !!wrapped;
  const parts = e.parts.map((p) => {
    if (p.type !== 'text') return p;
    const text = withoutLinkHints(p.text, !e.from);
    if (text === p.text) return p;
    changed = true;
    return { ...p, text };
  });
  return changed ? { ...e, parts } : e;
}

function asTyped(adapters: Record<string, Adapter>): Record<string, Adapter> {
  return Object.fromEntries(Object.entries(adapters).map(([name, parse]) => [name, (line: unknown, seq: number) => asTypedEntry(parse(line, seq))]));
}

/**
 * Document adapters: harnesses whose transcript is not an append-only line
 * stream (a JSON tree, a SQLite store) register a loader instead. The loader
 * returns the conversation's entries in order, or null when there is nothing
 * readable yet.
 */
export type DocAdapter = (source: string) => Promise<Entry[] | null>;

export const DOC_ADAPTERS: Record<string, DocAdapter> = Object.fromEntries(
  Object.entries({
    /** Gemini runs in Antigravity CLI (agy): a SQLite database of protobuf steps per conversation. */
    gemini: loadAgy,
    opencode: loadOpencode,
    hermes: loadHermes,
    goose: loadGoose,
  } as Record<string, DocAdapter>).map(([name, load]) => [name, async (source: string) => (await load(source))?.map((e) => asTypedEntry(e)!) ?? null]),
);

/**
 * Calls that are one thing to a person and several lines to the agent: made once for a feed, it
 * gives each entry as it reads with those before it (null: it only adds to an earlier one).
 */
export type Join = () => (e: Entry) => Entry | null;

export const JOINS: Record<string, Join> = {
  /** Codex waits for a slow command with calls of their own: they're that command's. */
  codex: codexWaits,
};

const CHUNK = 4 * 1024 * 1024;
/** How long an entry waits for the line that would finish it (`Fold`) before it shows as it is. */
const HOLD_MS = 1500;
/** Entries kept in memory per transcript; older ones are dropped and `floor` rises. */
export const MAX_ENTRIES = 5000;

export class TranscriptFeed {
  entries: Entry[] = [];
  generation = 0;
  /** Oldest seq still retained (0 while nothing was dropped). */
  floor = 0;
  /** Line number of the last complete line read. */
  private read = 0;
  /** An entry waiting for the line that may finish it (`Fold`), since when, and where its line hangs (`Resend`). */
  private held: { entry: Entry; line: unknown; since: number; parent: string | null } | null = null;
  private readonly resends: ResendTracker;
  private offset = 0;
  private rest = Buffer.alloc(0);
  private ino = 0;
  private reading: Promise<void> | null = null;

  readonly file: string;
  private readonly adapter: Adapter;
  /** Lines before this one aren't this conversation's (a spawned Codex thread's copy of its parent's history). */
  private readonly from: number;
  private readonly fold: Fold | undefined;
  private readonly resend: Resend | undefined;
  private readonly join: Join | undefined;
  private joined: ((e: Entry) => Entry | null) | undefined;
  /** When each call still without its result was made. */
  private calledAt = new Map<string, number>();

  constructor(file: string, adapter: Adapter, from = 0, fold?: Fold, resend?: Resend, join?: Join) {
    this.file = file;
    this.join = join;
    this.joined = join?.();
    this.adapter = adapter;
    this.from = from;
    this.fold = fold;
    this.resend = resend;
    this.resends = new ResendTracker(resend);
  }

  /** Line number of the last line read, short of an entry still held: readers carry on from it. */
  get head(): number {
    return this.held ? this.held.entry.seq - 1 : this.read;
  }

  /** Reads whatever was appended since the last call. Concurrent callers share one read. */
  update(): Promise<void> {
    this.reading ??= this.readNew().finally(() => (this.reading = null));
    return this.reading;
  }

  after(seq: number): Entry[] {
    let i = this.entries.length;
    while (i > 0 && this.entries[i - 1].seq > seq) i--;
    return this.entries.slice(i);
  }

  /** The newest `limit` entries older than `before`. */
  page(before: number, limit: number): { entries: Entry[]; hasOlder: boolean } {
    let end = this.entries.length;
    while (end > 0 && this.entries[end - 1].seq >= before) end--;
    const start = Math.max(0, end - limit);
    return { entries: this.entries.slice(start, end), hasOlder: start > 0 };
  }

  private async readNew() {
    const s = await stat(this.file).catch(() => null);
    if (!s) return;
    if ((this.ino && s.ino !== this.ino) || s.size < this.offset) this.reset();
    this.ino = s.ino;
    if (this.held && Date.now() - this.held.since > HOLD_MS) this.release();
    if (s.size === this.offset) return;
    const fh = await open(this.file, 'r');
    try {
      while (this.offset < s.size) {
        const buf = Buffer.alloc(Math.min(CHUNK, s.size - this.offset));
        const { bytesRead } = await fh.read(buf, 0, buf.length, this.offset);
        if (!bytesRead) break;
        this.offset += bytesRead;
        this.consume(buf.subarray(0, bytesRead));
      }
    } finally {
      await fh.close();
    }
    if (this.entries.length > MAX_ENTRIES) {
      this.entries.splice(0, this.entries.length - MAX_ENTRIES);
      this.floor = this.entries[0].seq;
    }
  }

  /** Splits at byte level so a multi-byte character across chunks stays intact. */
  private consume(chunk: Buffer) {
    let data = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    let nl: number;
    while ((nl = data.indexOf(0x0a)) >= 0) {
      this.line(data.subarray(0, nl).toString('utf8'));
      data = data.subarray(nl + 1);
    }
    this.rest = Buffer.from(data);
  }

  private line(text: string) {
    const seq = ++this.read;
    if (!text.trim() || seq < this.from) return;
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return;
    }
    if (this.held) {
      const folded = this.fold?.into(this.held.entry, json, this.held.line);
      if (folded) {
        const { parent } = this.held;
        this.held = null;
        this.push(folded, parent);
        return;
      }
      if (this.fold?.past(this.held.entry, json)) return;
      this.release();
    }
    const read = this.adapter(json, seq);
    const entry = read && this.timed(this.joined ? this.joined(read) : read);
    const parent = this.resend?.parent(json) ?? null;
    if (entry && this.fold?.waits(entry)) this.held = { entry, line: json, since: Date.now(), parent };
    else if (entry) this.push(entry, parent);
  }

  /** Its results with how long they took, from their call's time to theirs. */
  private timed(e: Entry | null): Entry | null {
    if (!e?.at) return e;
    let took = false;
    const parts = e.parts.map((p) => {
      if (p.type === 'tool_call') this.calledAt.set(p.call.id, e.at);
      if (p.type !== 'tool_result') return p;
      const from = this.calledAt.get(p.result.callId);
      if (from === undefined || p.result.running) return p;
      this.calledAt.delete(p.result.callId);
      took = true;
      return { ...p, result: { ...p.result, ms: Math.max(0, e.at - from) } };
    });
    return took ? { ...e, parts } : e;
  }

  private release() {
    if (this.held) this.push(this.held.entry, this.held.parent);
    this.held = null;
  }

  /** In order; a message that took the place of the last one, repeating it, shows only what it adds. */
  private push(entry: Entry, parent: string | null) {
    this.entries.push(this.resends.shown(entry, parent));
  }

  private reset() {
    this.entries = [];
    this.offset = 0;
    this.read = 0;
    this.held = null;
    this.resends.reset();
    this.joined = this.join?.();
    this.calledAt.clear();
    this.floor = 0;
    this.rest = Buffer.alloc(0);
    this.generation++;
  }
}

/**
 * A feed over a whole-document transcript. Every poll reloads the document
 * (they are small compared to line transcripts, and two of the sources, a
 * rewritten JSON file and a SQLite store, have no cheaper cursor). Its
 * entries are rewritten where they stand (agy streams a reply into the step
 * it began as; a tool's result lands among entries already sent), so each
 * entry carries the `revision` it last changed in, and a viewer is sent the
 * entries changed since the revision it has (`changedSince`): both clients
 * merge by seq, a re-sent one replacing their copy. Only a document whose
 * entries went away or changed identity bumps `generation`, like a truncated
 * line transcript, so viewers rebuild from a snapshot.
 */
export class DocumentFeed {
  entries: Entry[] = [];
  generation = 0;
  head = 0;
  floor = 0;
  /** Bumped by every reload that added or rewrote an entry. */
  revision = 0;
  /** Each retained entry's revision, and its JSON (to tell a rewrite), by seq. */
  private revs = new Map<number, { rev: number; json: string }>();
  private sig = '';
  private loading: Promise<void> | null = null;

  readonly file: string;
  private readonly load: DocAdapter;

  constructor(file: string, load: DocAdapter) {
    this.file = file;
    this.load = load;
  }

  update(): Promise<void> {
    this.loading ??= this.reload().finally(() => (this.loading = null));
    return this.loading;
  }

  after(seq: number): Entry[] {
    let i = this.entries.length;
    while (i > 0 && this.entries[i - 1].seq > seq) i--;
    return this.entries.slice(i);
  }

  page(before: number, limit: number): { entries: Entry[]; hasOlder: boolean } {
    let end = this.entries.length;
    while (end > 0 && this.entries[end - 1].seq >= before) end--;
    const start = Math.max(0, end - limit);
    return { entries: this.entries.slice(start, end), hasOlder: start > 0 };
  }

  private async reload() {
    const next = await this.load(this.file).catch(() => null);
    if (!next) return;
    const sig = JSON.stringify(next);
    if (sig === this.sig) return;
    const retained = next.slice(-MAX_ENTRIES);
    const floor = next.length > MAX_ENTRIES ? retained[0].seq : 0;
    const bySeq = new Map(next.map((e) => [e.seq, e]));
    // An entry edited where it stands (tokens, tool results, same-length changes), or one showing
    // up among those already sent (agy writes a step that renders nothing until it's done, and
    // parallel tools finish out of order), goes to viewers again under its seq. One gone, or
    // another in its place (opencode numbers by position), leaves their copy wrong: a snapshot.
    const replaced = this.entries.some((e) => e.seq >= floor && bySeq.get(e.seq)?.id !== e.id);
    if (this.entries.length && replaced) {
      this.generation++;
      this.revs.clear();
    }
    const rev = this.revision + 1;
    const revs = new Map<number, { rev: number; json: string }>();
    let changed = false;
    for (const e of retained) {
      const json = JSON.stringify(e);
      const was = this.revs.get(e.seq);
      if (was?.json === json) revs.set(e.seq, was);
      else {
        revs.set(e.seq, { rev, json });
        changed = true;
      }
    }
    if (changed) this.revision = rev;
    this.revs = revs;
    this.entries = retained;
    this.sig = sig;
    this.head = next.length ? next[next.length - 1].seq : 0;
    this.floor = floor;
  }

  /** The entries added or rewritten after `revision`, in order. */
  changedSince(revision: number): Entry[] {
    return this.entries.filter((e) => (this.revs.get(e.seq)?.rev ?? 0) > revision);
  }
}

export type AnyFeed = TranscriptFeed | DocumentFeed;

// Open feeds are shared by every viewer of the same transcript; a few stay cached
// after the last viewer leaves so switching back to the GUI is instant.
const feeds = new Map<string, AnyFeed>();
const KEEP = 8;

export function feedFor(file: string, adapter: string, from = 0): AnyFeed | null {
  const parse = ADAPTERS[adapter];
  const doc = DOC_ADAPTERS[adapter];
  if (!parse && !doc) return null;
  const key = `${adapter}\0${from}\0${file}`;
  let feed = feeds.get(key);
  if (feed) feeds.delete(key);
  else if (doc && !parse) feed = new DocumentFeed(file, doc);
  else feed = new TranscriptFeed(file, parse!, from, FOLDS[adapter], RESENDS[adapter], JOINS[adapter]);
  feeds.set(key, feed); // most recently used last
  while (feeds.size > KEEP) feeds.delete(feeds.keys().next().value!);
  return feed;
}
