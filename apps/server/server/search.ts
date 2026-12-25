// Full-text search across transcripts and side chats (F27 extension, issue #9).
//
// One FTS5 index in the same SQLite file as the rest of ah's state: one row
// per transcript entry (keyed by its feed `seq`, so a result is a jump target)
// and one per side-chat message. The index is derived data: it is rebuilt from
// the transcripts on disk and the ChatMessage table, fingerprinted per source
// so a refresh only re-reads what changed. Disabling search drops the FTS
// tables outright; the indexed text does not linger.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { hostName } from './host.ts';
import { Prisma, type PrismaClient } from '../generated/prisma/client.ts';
import { ADAPTERS, DOC_ADAPTERS } from './feed/feed.ts';
import { storeVersion } from './feed/storeVersion.ts';
import { IndexedRows, letOthersIn } from './searchRows.ts';
import type { Entry } from './feed/schema.ts';

export type TranscriptSource = {
  file: string;
  harness: string;
  /** Feed adapter name (preset `feed`), used to parse the transcript. */
  adapter: string;
  harnessId: string;
  /** Registry id when ah ran the session, else `harness:harnessId`. */
  ref: string;
  uid: string | null;
  title: string;
  cwd: string;
  model?: string;
};

export type SearchParams = {
  q: string;
  scope?: 'transcripts' | 'chats' | 'all';
  /** 'user' or 'agent' (assistant). */
  role?: string;
  project?: string;
  host?: string;
  model?: string;
  limit?: number;
  offset?: number;
  from?: number;
  to?: number;
  order?: 'recent';
  /** Only these conversations: session uids or `harness:harnessId` keys (a lineage, server/portable). */
  refs?: string[];
  /** With each result's score, to set it beside another host's. */
  scored?: boolean;
};

export type SearchExcerpt = { seq: number | null; msgId: number | null; role: string; at: number; snippet: string };

export type SearchHit = {
  kind: 'transcript' | 'chat';
  host: string;
  ref: string | null;
  uid: string | null;
  harness: string | null;
  harnessId: string | null;
  title: string;
  cwd: string;
  at: number;
  matches: number;
  excerpts: SearchExcerpt[];
  /** The host its session runs on, when that's another one of this House: `uid` opens it. */
  hostId?: string;
  score?: number;
};

export type SearchResponse = {
  enabled: boolean;
  building: boolean;
  results: SearchHit[];
  total: number;
  tookMs: number;
  notes: Array<{ host: string; error: string }>;
};

export type SearchStatus = {
  enabled: boolean;
  building: boolean;
  sourcesIndexed: number;
  sourcesKnown: number;
  entries: number;
  transcriptEntries: number;
  chatEntries: number;
  lastBuiltAt: number;
};

const ENABLED_KEY = 'search.enabled';
const CLIP = 64 * 1024;
const BATCH = 200;
/** As much text as goes in at once, for the few entries that are very long. Smaller writes aren't shorter: each has a cost of its own. */
const BATCH_TEXT = 2 * 1024 * 1024;
/** Snippet highlight markers: control characters that never appear in real text. */
export const MARK_START = '\u0001';
export const MARK_END = '\u0002';

// ---------- query building

/**
 * Splits a raw user query into FTS terms and quoted phrases. Anything that is
 * not a word character is dropped, so FTS operators typed literally (quotes,
 * AND/OR/NEAR, column filters, parens) can never become query syntax: the
 * MATCH string below is built only from sanitized tokens and is always passed
 * as a bound parameter.
 */
export function tokenizeQuery(raw: string): { terms: string[]; phrases: string[] } {
  const phrases: string[] = [];
  const rest = raw.replace(/"([^"]*)"/g, (_m, inner: string) => {
    const words = inner.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
    if (words.length) phrases.push(words.join(' '));
    return ' ';
  });
  const terms = (rest.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((t) => t.length > 0);
  return { terms, phrases };
}

/**
 * Builds the FTS5 MATCH expression: phrases must match exactly; terms are
 * ANDed, with prefix matching on the final term for typed-ahead search.
 * Returns null when nothing searchable remains (punctuation-only queries).
 */
export function buildFtsMatch(raw: string): string | null {
  const { terms, phrases } = tokenizeQuery(raw);
  const parts: string[] = phrases.map((p) => `"${p}"`);
  // Every term is quoted: a bare word like "or" or "near" in a MATCH string
  // would be query syntax, not a search term.
  terms.forEach((t, i) => parts.push(i === terms.length - 1 && !raw.trimEnd().endsWith('"') ? `"${t}"*` : `"${t}"`));
  return parts.length ? parts.join(' AND ') : null;
}

// ---------- entry text

/**
 * Bump when entryText changes what it produces: every transcript is indexed
 * again once, so old rows don't keep the old text (2: calls as words, not JSON; 3: what ah typed
 * for a session or for itself isn't said by you).
 */
const TEXT_VERSION = 3;

/** Who said it, for `role:`: "user" is what you typed yourself, never what ah typed for another (server/envelope.ts). */
const roleOf = (e: Entry) => (e.from ? 'system' : e.role);

/** The words in a value: its strings, at any depth, without the JSON around them ("echo hi · Create hello.txt"). */
function words(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    if (value.trim()) out.push(value.trim());
  } else if (typeof value === 'number' || typeof value === 'boolean') out.push(String(value));
  else if (Array.isArray(value)) for (const v of value) words(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) words(v, out);
  return out;
}

/** The searchable text of one feed entry: prose, reasoning, tool calls and results, as words a person reads. */
export function entryText(entry: Entry): string {
  const out: string[] = [];
  for (const part of entry.parts) {
    if (part.type === 'text' || part.type === 'reasoning') out.push(part.text);
    else if (part.type === 'tool_call') out.push(`${part.call.name}: ${words(part.call.args).join(' · ')}`);
    else if (part.type === 'tool_result') out.push(part.result.text);
    else if (part.type === 'notice') out.push(part.text);
    else if (part.type === 'widget') out.push(words(part.widget).join(' · '));
  }
  const text = out.join('\n').trim();
  return text.length > CLIP ? text.slice(0, CLIP) : text;
}

// ---------- result merging across hosts

/** Merges per-host responses (hub fan-out): failures become notes, never a failed search. */
export function combineResponses(parts: Array<{ host: string; body?: SearchResponse; error?: string }>, page: { offset?: number; limit?: number; order?: 'recent' | 'best' } = {}): SearchResponse {
  const notes: Array<{ host: string; error: string }> = [];
  const results: SearchHit[] = [];
  let enabled = false;
  let building = false;
  let tookMs = 0;
  let total = 0;
  for (const part of parts) {
    if (!part.body) {
      notes.push({ host: part.host, error: part.error ?? 'unreachable' });
      continue;
    }
    enabled ||= part.body.enabled;
    building ||= part.body.building;
    tookMs = Math.max(tookMs, part.body.tookMs);
    total += part.body.total;
    results.push(...part.body.results.map((hit) => ({ ...hit, host: part.host })));
    notes.push(...part.body.notes);
  }
  results.sort((a, b) => (page.order === 'best' ? (b.score ?? 0) - (a.score ?? 0) : 0) || b.at - a.at || a.host.localeCompare(b.host) || a.kind.localeCompare(b.kind) || (a.ref ?? a.uid ?? '').localeCompare(b.ref ?? b.uid ?? ''));
  return { enabled, building, results: results.slice(page.offset ?? 0, page.limit === undefined ? undefined : (page.offset ?? 0) + page.limit).map(({ score: _score, ...hit }) => hit), total, tookMs, notes };
}

// ---------- the indexer

type SourceRow = { source: string; kind: string; ref: string; sig: string; last_key: number; entries: number };

/** Raw rows come back with 64-bit integers as BigInt (epoch ms does not fit an Int). */
function normalizeSourceRow(row: Record<string, unknown>): SourceRow {
  return {
    source: String(row.source),
    kind: String(row.kind),
    ref: String(row.ref),
    sig: String(row.sig),
    last_key: Number(row.last_key),
    entries: Number(row.entries),
  };
}

export class SearchIndexer {
  private db: PrismaClient;
  private listTranscripts: () => Promise<TranscriptSource[]>;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;
  /** Sources whose last pass finished here, so no uncommitted rows of theirs can be left behind. */
  private clean = new Set<string>();
  /**
   * How each whole-document conversation stood when its rows were last made, and the row that says so.
   * Kept only here: after a restart each is read once, so nothing that changed meanwhile is missed.
   */
  private asRead = new Map<string, { version: string; sig: string }>();
  private rows: IndexedRows;
  building = false;
  /** What search can't find whole just now: conversations being made again, or everything (a first build, a rebuild). */
  private partly = { all: false, sources: new Set<string>() };
  private lastBuiltAt = 0;
  private sourcesKnown = 0;
  private mutations: Promise<unknown> = Promise.resolve();

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.mutations.catch(() => {}).then(fn);
    this.mutations = task;
    return task;
  }

  private now: () => number;

  constructor(db: PrismaClient, listTranscripts: () => Promise<TranscriptSource[]>, now: () => number = Date.now) {
    this.db = db;
    this.rows = new IndexedRows(db);
    this.listTranscripts = listTranscripts;
    this.now = now;
  }

  async enabled(): Promise<boolean> {
    const row = await this.db.setting.findUnique({ where: { key: ENABLED_KEY } }).catch(() => null);
    return row?.value !== '0';
  }

  private async setSetting(value: string) {
    await this.db.setting.upsert({ where: { key: ENABLED_KEY }, create: { key: ENABLED_KEY, value }, update: { value } });
  }

  /** Creates the FTS tables and the fingerprint table if they are not there. Safe to repeat. */
  async ensureTables(): Promise<void> {
    await this.db.$executeRawUnsafe(
      `CREATE VIRTUAL TABLE IF NOT EXISTS transcript_fts USING fts5(
         text,
         title UNINDEXED, uid UNINDEXED, ref UNINDEXED, harness UNINDEXED, harness_id UNINDEXED,
         cwd UNINDEXED, model UNINDEXED, seq UNINDEXED, role UNINDEXED, at UNINDEXED)`,
    );
    await this.db.$executeRawUnsafe(
      `CREATE VIRTUAL TABLE IF NOT EXISTS chat_fts USING fts5(
         text,
         title UNINDEXED, uid UNINDEXED, msg_id UNINDEXED, role UNINDEXED, at UNINDEXED)`,
    );
    await this.db.$executeRawUnsafe(
      `CREATE TABLE IF NOT EXISTS SearchSource (
         source TEXT PRIMARY KEY, kind TEXT NOT NULL DEFAULT '', ref TEXT NOT NULL DEFAULT '',
         sig TEXT NOT NULL DEFAULT '', last_key INTEGER NOT NULL DEFAULT 0,
         entries INTEGER NOT NULL DEFAULT 0, indexed_at INTEGER NOT NULL DEFAULT 0)`,
    );
  }

  /** Disable drops the indexed content itself, not just the UI. Enable rebuilds from scratch. */
  setEnabled(on: boolean): Promise<void> {
    return this.serialize(async () => {
      await this.setSetting(on ? '1' : '0');
      if (!on) {
        await this.db.$executeRawUnsafe(`DROP TABLE IF EXISTS transcript_fts`);
        await this.db.$executeRawUnsafe(`DROP TABLE IF EXISTS chat_fts`);
        await this.db.$executeRawUnsafe(`DROP TABLE IF EXISTS SearchSource`);
        this.rows.forget();
        return;
      }
      await this.ensureTables();
      await this.run(true);
    });
  }

  start() {
    void this.refresh().catch((err) => console.error('search index build failed:', err));
    this.timer = setInterval(() => void this.refresh().catch(() => {}), 5000);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Full rebuild: every source is re-read, stale rows for it are dropped first. */
  rebuild(): Promise<void> {
    return this.serialize(async () => {
      if (!(await this.enabled())) return;
      await this.ensureTables();
      await this.run(true);
    });
  }

  /** Incremental pass, serialized with rebuilds and toggles. */
  refresh(): Promise<void> {
    return this.serialize(async () => {
      if (!(await this.enabled())) return;
      await this.ensureTables();
      await this.run(false);
    });
  }

  private run(force: boolean): Promise<void> {
    this.running ??= (async () => {
      this.building = true;
      try {
        this.partly.all = force || !(await this.db.$queryRaw<unknown[]>`SELECT 1 FROM SearchSource LIMIT 1`).length;
        const sources = await this.listTranscripts();
        this.sourcesKnown = sources.length + 1; // transcripts + the chat store
        for (const src of sources) await this.indexTranscript(src, force).catch((err) => console.error(`search index ${src.file}:`, err));
        await this.pruneTranscripts(sources);
        await this.indexChats(force).catch((err) => console.error('search index chats:', err));
        this.lastBuiltAt = Date.now();
      } finally {
        this.building = false;
        this.partly = { all: false, sources: new Set() };
      }
    })().finally(() => (this.running = null));
    return this.running;
  }

  private async sourceRow(source: string): Promise<SourceRow | null> {
    // The 64-bit columns are cast to TEXT: Prisma decodes a declared INTEGER
    // as 32-bit and refuses epoch-ms values outright.
    const rows = await this.db.$queryRawUnsafe<Array<Record<string, unknown>>>(
      `SELECT source, kind, ref, sig, CAST(last_key AS TEXT) AS last_key, CAST(entries AS TEXT) AS entries FROM SearchSource WHERE source = ?`,
      source,
    );
    return rows[0] ? normalizeSourceRow(rows[0]) : null;
  }

  private async saveSource(row: SourceRow): Promise<void> {
    await this.db.$executeRawUnsafe(
      `INSERT INTO SearchSource (source, kind, ref, sig, last_key, entries, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(source) DO UPDATE SET kind = excluded.kind, ref = excluded.ref, sig = excluded.sig,
         last_key = excluded.last_key, entries = excluded.entries, indexed_at = excluded.indexed_at`,
      row.source, row.kind, row.ref, row.sig, row.last_key, row.entries, Date.now(),
    );
  }

  private async indexTranscript(src: TranscriptSource, force: boolean): Promise<void> {
    const doc = DOC_ADAPTERS[src.adapter];
    // A whole-document store (opencode, Hermes, Gemini's agy) is read whole, as feedFor does.
    if (doc && !ADAPTERS[src.adapter]) return this.indexDocument(src, doc, force);
    const parse = ADAPTERS[src.adapter];
    if (!parse) return;
    const s = await stat(src.file).catch(() => null);
    if (!s) return;
    const meta = createHash('sha256').update(JSON.stringify([TEXT_VERSION, src.ref, src.uid, src.title, src.cwd, src.model])).digest('hex');
    // ino:size:mtime:meta, then the byte offset the last pass read up to.
    const sig = `${s.ino}:${s.size}:${Math.floor(s.mtimeMs)}:${meta}`;
    const key = `t:${src.file}`;
    const prev = await this.sourceRow(key);
    const [ino, size, mtime, prevMeta, at] = prev?.sig.split(':') ?? [];
    if (!force && prev && `${ino}:${size}:${mtime}:${prevMeta}` === sig) return;

    // Appends continue where the last pass stopped, reading only the new bytes (a
    // working agent's transcript runs to hundreds of MB); a shrunk or replaced file
    // (a /clear, a rotation) starts over and its stale rows are deleted first.
    let fromSeq = 0;
    let kept = 0;
    let fromByte = 0;
    if (!force && prev && Number(ino) === s.ino && s.size > Number(size) && prev.ref === src.ref && prevMeta === meta) {
      fromSeq = prev.last_key;
      kept = prev.entries;
      // Rows from before offsets were kept don't say where they stopped: those re-read from the top once.
      const off = Number(at);
      if (at && Number.isSafeInteger(off) && off <= s.size) fromByte = off;
    }
    // Clean stale rows (a start-over) or an uncommitted tail left by a failed or interrupted
    // pass; an append after a pass that finished here has none.
    if (!fromSeq) await this.startOver(key, src, prev);
    else if (!this.clean.has(key)) await this.rows.remove(src.ref, fromSeq);
    this.clean.delete(key);

    let lastSeq = fromSeq;
    const rows = this.writer(src);
    if (!s.size) {
      await this.saveSource({ source: key, kind: 'transcript', ref: src.ref, sig: `${sig}:0`, last_key: 0, entries: 0 });
      this.clean.add(key);
      this.partly.sources.delete(key);
      return;
    }
    let lineNo = fromByte ? fromSeq : 0;
    const consume = async (line: string) => {
      lineNo++;
      if (lineNo <= fromSeq) return;
      lastSeq = lineNo;
      if (!line.trim()) return;
      let json: unknown;
      try { json = JSON.parse(line); } catch { return; }
      const entry = parse(json, lineNo);
      if (!entry) return;
      await rows.add(entry);
    };
    // Only whole lines count: a line still being written (no newline yet) is read next pass.
    let offset = fromByte;
    let rest: Buffer = Buffer.alloc(0);
    const stream = createReadStream(src.file, { start: fromByte, end: s.size - 1 });
    try {
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        const buf = rest.length ? Buffer.concat([rest, chunk]) : chunk;
        let start = 0;
        for (let nl = buf.indexOf(10); nl !== -1; nl = buf.indexOf(10, start)) {
          const end = nl > start && buf[nl - 1] === 13 ? nl - 1 : nl;
          await consume(buf.toString('utf8', start, end));
          offset += nl + 1 - start;
          start = nl + 1;
        }
        rest = buf.subarray(start);
      }
    } finally {
      stream.destroy();
    }
    await rows.flush();
    await this.saveSource({ source: key, kind: 'transcript', ref: src.ref, sig: `${sig}:${offset}`, last_key: lastSeq, entries: kept + rows.written() });
    this.clean.add(key);
    this.partly.sources.delete(key);
  }

  private async indexDocument(src: TranscriptSource, load: (file: string) => Promise<Entry[] | null>, force: boolean): Promise<void> {
    const key = `t:${src.file}`;
    const prev = await this.sourceRow(key);
    // Asked before it's read: a change from here on makes it another version, and it's read again.
    const stands = await storeVersion(src.file, src.adapter, this.now());
    const version = stands && JSON.stringify([src, stands.version]);
    const last = this.asRead.get(key);
    if (!force && version && prev && last?.version === version && last.sig === prev.sig) return;
    this.asRead.delete(key);
    const entries = await load(src.file);
    if (!entries) return;
    const sig = createHash('sha256').update(JSON.stringify([TEXT_VERSION, src, entries])).digest('hex');
    const read = () => void (version && stands.settled && this.asRead.set(key, { version, sig }));
    if (!force && prev?.sig === sig) return read();
    await this.startOver(key, src, prev);
    const rows = this.writer(src);
    for (const e of entries) await rows.add(e);
    await rows.flush();
    await this.saveSource({ source: key, kind: 'transcript', ref: src.ref, sig, last_key: entries.at(-1)?.seq ?? 0, entries: rows.written() });
    this.partly.sources.delete(key);
    read();
  }

  /**
   * Removes a conversation's rows before they're made again. That it's unfinished is written first, so
   * an ah that stops halfway makes it whole when it's back, whatever its file is like by then.
   */
  private async startOver(key: string, src: TranscriptSource, prev: SourceRow | null): Promise<void> {
    this.partly.sources.add(key);
    const unfinished = (ref: string) => this.saveSource({ source: key, kind: 'transcript', ref, sig: '', last_key: 0, entries: 0 });
    if (prev) await unfinished(prev.ref);
    if (prev && prev.ref !== src.ref) {
      await this.rows.remove(prev.ref);
      await unfinished(src.ref);
    }
    await this.rows.remove(src.ref);
  }

  /** Puts a conversation's entries in, some at a time, with room for others between. */
  private writer(src: TranscriptSource) {
    let batch: Prisma.Sql[] = [];
    let length = 0;
    let seq = 0;
    let written = 0;
    const flush = async () => {
      if (!batch.length) return;
      await this.rows.writing(src.ref, seq);
      await this.db.$executeRaw`INSERT INTO transcript_fts (text, title, uid, ref, harness, harness_id, cwd, model, seq, role, at) VALUES ${Prisma.join(batch)}`;
      written += batch.length;
      batch = [];
      length = 0;
      await letOthersIn();
    };
    const add = async (e: Entry) => {
      const text = entryText(e);
      if (!text) return;
      batch.push(Prisma.sql`(${text}, ${src.title}, ${src.uid ?? ''}, ${src.ref}, ${src.harness}, ${src.harnessId}, ${src.cwd}, ${src.model ?? ''}, ${e.seq}, ${roleOf(e)}, ${e.at})`);
      length += text.length;
      seq = Math.max(seq, e.seq);
      if (batch.length >= BATCH || length >= BATCH_TEXT) await flush();
    };
    return { add, flush, written: () => written };
  }

  /** Transcripts that vanished from discovery lose their rows and fingerprint. */
  private async pruneTranscripts(sources: TranscriptSource[]): Promise<void> {
    const keep = new Set(sources.map((s) => `t:${s.file}`));
    // One whose folder was renamed is still here, by the same ref: its rows were just made from its new path.
    const refs = new Set(sources.map((s) => s.ref));
    const rows = (
      await this.db.$queryRawUnsafe<Array<Record<string, unknown>>>(
        `SELECT source, kind, ref, sig, CAST(last_key AS TEXT) AS last_key, CAST(entries AS TEXT) AS entries FROM SearchSource WHERE kind = 'transcript'`,
      )
    ).map(normalizeSourceRow);
    for (const row of rows) {
      if (keep.has(row.source)) continue;
      if (!refs.has(row.ref)) await this.rows.remove(row.ref);
      await this.db.$executeRawUnsafe(`DELETE FROM SearchSource WHERE source = ?`, row.source);
      this.asRead.delete(row.source);
    }
  }

  private async indexChats(force: boolean): Promise<void> {
    const key = 'chats';
    const prev = await this.sourceRow(key);
    const agg = await this.db.$queryRawUnsafe<Array<{ maxId: number | null; count: number }>>(
      `SELECT MAX(id) AS maxId, COUNT(*) AS count FROM ChatMessage`,
    );
    const maxId = Number(agg[0]?.maxId ?? 0);
    const count = Number(agg[0]?.count ?? 0);
    const sig = `${maxId}:${count}`;
    if (!force && prev?.sig === sig) return;

    let fromId = 0;
    let kept = 0;
    if (!force && prev && maxId > prev.last_key && count - Number(prev.sig.split(':')[1]) === await this.db.chatMessage.count({ where: { id: { gt: prev.last_key } } })) {
      fromId = prev.last_key;
      kept = prev.entries;
    }
    await this.db.$executeRaw`DELETE FROM chat_fts WHERE msg_id > ${fromId}`;

    const sessions = await this.db.session.findMany({ select: { uid: true, harness: true, harnessId: true, title: true } });
    const titles = new Map<string, string>();
    for (const s of sessions) {
      titles.set(s.uid, s.title || s.uid);
      if (s.harnessId) titles.set(`${s.harness}:${s.harnessId}`, s.title || s.uid);
    }
    let inserted = 0;
    let batch: Prisma.Sql[] = [];
    const flush = async () => {
      if (!batch.length) return;
      await this.db.$executeRaw`INSERT INTO chat_fts (text, title, uid, msg_id, role, at) VALUES ${Prisma.join(batch)}`;
      inserted += batch.length;
      batch = [];
    };
    // Page through messages so a huge history never loads whole.
    let after = fromId;
    for (;;) {
      const rows = await this.db.chatMessage.findMany({ where: { id: { gt: after } }, orderBy: { id: 'asc' }, take: BATCH * 5 });
      if (!rows.length) break;
      for (const m of rows) {
        after = m.id;
        if (!m.text.trim()) continue;
        // ChatMessage.at is seconds; transcript entries are ms. Store ms so
        // ranking and display treat both the same.
        batch.push(Prisma.sql`(${m.text.slice(0, CLIP)}, ${titles.get(m.uid) ?? m.uid}, ${m.uid}, ${m.id}, ${m.role}, ${m.at * 1000})`);
        if (batch.length >= BATCH) await flush();
      }
    }
    await flush();
    await this.saveSource({ source: key, kind: 'chat', ref: '', sig, last_key: maxId, entries: kept + inserted });
  }

  // ---------- query

  /**
   * Answers at once, also while the index is being brought up to date: that can take half a minute,
   * and `building` says when something is missing for now. The tables can be gone, though: search is
   * just being turned off (then it says so), or on, or never ran here yet.
   */
  async search(params: SearchParams): Promise<SearchResponse> {
    try {
      return await this.query(params);
    } catch (err) {
      if (!/no such table/.test(String((err as Error)?.message))) throw err;
      return this.serialize(async () => {
        if (await this.enabled()) await this.ensureTables();
        return this.query(params);
      });
    }
  }

  private partial(): boolean {
    return this.partly.all || this.partly.sources.size > 0;
  }

  private async query(params: SearchParams): Promise<SearchResponse> {
    const t0 = Date.now();
    const empty: SearchResponse = { enabled: true, building: this.partial(), results: [], total: 0, tookMs: 0, notes: [] };
    if (!(await this.enabled())) return { ...empty, enabled: false };
    const match = buildFtsMatch(params.q ?? '');
    if (!match) return { ...empty, tookMs: Date.now() - t0 };
    if (params.host && !hostName().toLowerCase().includes(params.host.toLowerCase())) return { ...empty, tookMs: Date.now() - t0 };
    const limit = Math.min(50, Math.max(1, params.limit ?? 20));
    const offset = Math.max(0, params.offset ?? 0);
    const role = params.role === 'agent' ? 'assistant' : params.role === 'user' ? 'user' : null;
    const scope = params.scope ?? 'all';
    let building = this.partial(); // asked again at the end: either way something may be missing
    const { terms, phrases } = tokenizeQuery(params.q);
    const needles = [...terms, ...phrases];
    const hits = new Map<string, SearchHit & { score: number }>();

    const addRows = (kind: 'transcript' | 'chat', rows: Array<Record<string, unknown>>) => {
      for (const row of rows) {
        const ref = kind === 'transcript' ? String(row.ref) : null;
        const uid = String(row.uid) || null;
        const key = `${kind}:${ref ?? uid}`;
        let hit = hits.get(key);
        if (!hit) {
          hit = {
            kind,
            host: hostName(),
            ref,
            uid,
            harness: kind === 'transcript' ? String(row.harness) : null,
            harnessId: kind === 'transcript' ? String(row.harness_id) : null,
            title: String(row.title),
            cwd: kind === 'transcript' ? String(row.cwd) : '',
            at: 0,
            matches: 0,
            excerpts: [],
            score: 0,
          };
          hits.set(key, hit);
        }
        hit.matches = Number(row.matches);
        const at = Number(row.at) || 0;
        hit.at = Math.max(hit.at, Number(row.latest_at) || at);
        if (hit.excerpts.length < 3) {
          hit.excerpts.push({
            seq: kind === 'transcript' ? Number(row.seq) : null,
            msgId: kind === 'chat' ? Number(row.msg_id) : null,
            role: String(row.role),
            at,
            snippet: String(row.snippet),
          });
        }
        // bm25 returns lower-is-better negatives; add recency and a title
        // boost so ordering is useful and, for a fixed corpus, deterministic.
        const titleHit = needles.some((n) => hit!.title.toLowerCase().includes(n)) ? 1.5 : 0;
        hit.score = Math.max(hit.score, -Number(row.rank) + titleHit + hit.at / 1e13);
      }
    };

    if (scope !== 'chats') {
      const filters: Prisma.Sql[] = [Prisma.sql`transcript_fts MATCH ${match}`];
      if (role) filters.push(Prisma.sql`role = ${role}`);
      if (params.project) filters.push(Prisma.sql`instr(lower(cwd), lower(${params.project})) > 0`);
      if (params.from) filters.push(Prisma.sql`at >= ${params.from}`);
      if (params.to) filters.push(Prisma.sql`at <= ${params.to}`);
      if (params.model) filters.push(Prisma.sql`instr(lower(model), lower(${params.model})) > 0`);
      if (params.refs) filters.push(params.refs.length ? Prisma.sql`(ref IN (${Prisma.join(params.refs)}) OR (harness || ':' || harness_id) IN (${Prisma.join(params.refs)}))` : Prisma.sql`0`);
      const rows = await this.db.$queryRaw<Array<Record<string, unknown>>>`
        WITH matched AS MATERIALIZED (
          SELECT uid, ref, harness, harness_id, cwd, title, seq, role, at,
                 snippet(transcript_fts, 0, ${MARK_START}, ${MARK_END}, '…', 24) AS snippet,
                 bm25(transcript_fts) AS rank
          FROM transcript_fts WHERE ${Prisma.join(filters, ' AND ')}
        ), grouped AS (
          SELECT *, COUNT(*) OVER (PARTITION BY ref) AS matches,
                 MAX(at) OVER (PARTITION BY ref) AS latest_at,
                 ROW_NUMBER() OVER (PARTITION BY ref ORDER BY rank, seq) AS excerpt
          FROM matched
        ) SELECT * FROM grouped WHERE excerpt <= 3 ORDER BY rank, seq`;
      addRows('transcript', rows);
    }
    if (scope !== 'transcripts' && !params.model) {
      const filters: Prisma.Sql[] = [Prisma.sql`chat_fts MATCH ${match}`];
      if (role) filters.push(Prisma.sql`role = ${role}`);
      if (params.project) filters.push(Prisma.sql`uid IN (SELECT uid FROM Session WHERE instr(lower(cwd), lower(${params.project})) > 0)`);
      if (params.from) filters.push(Prisma.sql`at >= ${params.from}`);
      if (params.to) filters.push(Prisma.sql`at <= ${params.to}`);
      if (params.refs) filters.push(params.refs.length ? Prisma.sql`uid IN (${Prisma.join(params.refs)})` : Prisma.sql`0`);
      const rows = await this.db.$queryRaw<Array<Record<string, unknown>>>`
        WITH matched AS MATERIALIZED (
          SELECT uid, msg_id, title, role, at,
                 snippet(chat_fts, 0, ${MARK_START}, ${MARK_END}, '…', 24) AS snippet,
                 bm25(chat_fts) AS rank
          FROM chat_fts WHERE ${Prisma.join(filters, ' AND ')}
        ), grouped AS (
          SELECT *, COUNT(*) OVER (PARTITION BY uid) AS matches,
                 MAX(at) OVER (PARTITION BY uid) AS latest_at,
                 ROW_NUMBER() OVER (PARTITION BY uid ORDER BY rank, at DESC, msg_id DESC) AS excerpt
          FROM matched
        ) SELECT * FROM grouped WHERE excerpt <= 3 ORDER BY rank, at DESC, msg_id DESC`;
      addRows('chat', rows);
    }

    building ||= this.partial();
    const all = [...hits.values()].sort((a, b) => (params.order === 'recent' ? 0 : b.score - a.score) || b.at - a.at || (a.ref ?? a.uid ?? '').localeCompare(b.ref ?? b.uid ?? ''));
    const page = all.slice(offset, offset + limit).map(({ score, ...hit }) => (params.scored ? { ...hit, score } : hit));
    return { enabled: true, building, results: page, total: all.length, tookMs: Date.now() - t0, notes: [] };
  }

  async status(): Promise<SearchStatus> {
    const enabled = await this.enabled();
    let transcriptEntries = 0;
    let chatEntries = 0;
    let sourcesIndexed = 0;
    if (enabled) {
      const t = await this.db.$queryRawUnsafe<Array<{ c: number }>>(`SELECT COUNT(*) AS c FROM transcript_fts`).catch(() => [{ c: 0 }]);
      const c = await this.db.$queryRawUnsafe<Array<{ c: number }>>(`SELECT COUNT(*) AS c FROM chat_fts`).catch(() => [{ c: 0 }]);
      transcriptEntries = Number(t[0]?.c ?? 0);
      chatEntries = Number(c[0]?.c ?? 0);
      const s = await this.db.$queryRawUnsafe<Array<{ c: number }>>(`SELECT COUNT(*) AS c FROM SearchSource`).catch(() => [{ c: 0 }]);
      sourcesIndexed = Number(s[0]?.c ?? 0);
    }
    return {
      enabled,
      building: this.building,
      sourcesIndexed,
      sourcesKnown: this.sourcesKnown,
      entries: transcriptEntries + chatEntries,
      transcriptEntries,
      chatEntries,
      lastBuiltAt: this.lastBuiltAt,
    };
  }
}
