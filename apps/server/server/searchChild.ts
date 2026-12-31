// The process that searches (searchReader.ts starts it, and ends it), with a connection that only reads: a
// search is never in the way of what ah does. Every entry that matches is read and rated, in one pass: SQLite
// makes the list of words that begin so, and what the ratings go by, anew for each statement, over the whole
// index. In 300 pieces that was over a minute, in one it's two seconds.
import { DatabaseSync } from 'node:sqlite';
import type { Asked, Match, Matching, Passages, StorageUsage, Table, ToChild, ToReader } from './searchReader.ts';

/** So long it goes on with a write waiting, once it has its first row: that took a while itself, and with writes without end it would hardly get on. */
const LEAST_MS = 250;
/** And no longer than this without letting go: programs other than ah write too. */
const MOST_MS = 500;
/** Nor this, once it has come to what was added since it began. */
const TAIL_MS = 500;
/** So long it's at it before it looks whether anyone said something. */
const SLICE_MS = 20;

class Stopped extends Error {}

let db: DatabaseSync | null = null;
let stopped = false;
let wanted = false;
let go: (() => void) | null = null;
const say = (m: ToReader) => void process.send!(m);

process.on('disconnect', () => process.exit()); // ah is gone
process.on('message', (m: ToChild) => {
  if ('what' in m) void answer(m);
  else if (m.is === 'go') go?.();
  else if (m.is === 'let go') wanted = true;
  else stopped = true;
});

async function answer(asked: Asked): Promise<void> {
  stopped = false;
  try {
    say({ found: 'storage' in asked.what ? await storageUsage(asked) : 'where' in asked.what ? await matching(asked.what, asked) : await passages(asked.what, asked) });
  } catch (err) {
    say({ error: err instanceof Stopped ? 'stopped' : String((err as Error)?.message ?? err) });
  }
}

/** How often storage turns check IPC (`let go` / `stop`) so a waiting save is heard within a few ms. */
const STORAGE_YIELD_MS = 5;
/** Idle bound for measuring one non-search B-tree via dbstat; a waiting save preempts immediately via leastMs. */
const OTHER_TABLE_MAX_MS = 50;
/** How many times a non-search B-tree measurement retries if preempted by a save before marking partial. */
const OTHER_TABLE_RETRIES = 3;
const SEARCH_TABLE = /^(?:transcript_fts|chat_fts|SearchSource)/;

/** The index is measured here too: no long SQLite statement on the server's event loop. Nothing is rebuilt or removed. */
async function storageUsage(asked: Asked): Promise<StorageUsage> {
  const { path, leastMs = LEAST_MS, mostMs = MOST_MS } = asked;
  let usedBytes = 0;
  let freeBytes = 0;
  let hasSearch = false;
  let otherBtrees: string[] = [];
  const tableCols = new Map<Table, { source: string; idCol: string; cols: string; textCol: string; atCol: string }>();

  const takeTurn = async (again: boolean): Promise<void> => {
    wanted = false;
    await new Promise<void>((may) => { go = may; say({ turn: 'wanted', again }); });
    try {
      if (stopped) throw new Stopped();
      if (!db) {
        db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
        db.exec('PRAGMA query_only = ON');
      }
    } catch (err) {
      say({ turn: 'over' });
      throw err;
    }
  };

  // Phase 1: read schema, page/freelist counts, and FTS shadow-table column mappings (sub-millisecond).
  await takeTurn(false);
  try {
    const master = db!.prepare("SELECT name, type, tbl_name, rootpage FROM sqlite_master WHERE type IN ('table', 'index', 'view')").all() as Array<{ name: string; type: string; tbl_name: string; rootpage: number }>;
    const tableNames = new Set(master.filter((r) => r.type === 'table' || r.type === 'view').map((r) => r.name));
    const pageCount = Number((db!.prepare('PRAGMA page_count').get() as { page_count: number }).page_count);
    const freeCount = Number((db!.prepare('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count);
    const pageSize = Number((db!.prepare('PRAGMA page_size').get() as { page_size: number }).page_size);
    freeBytes = freeCount * pageSize;
    usedBytes = Math.max(0, (pageCount - freeCount) * pageSize);
    hasSearch = master.some((r) => r.rootpage > 0 && SEARCH_TABLE.test(r.tbl_name));
    otherBtrees = ['sqlite_schema', ...master.filter((r) => r.rootpage > 0 && !SEARCH_TABLE.test(r.tbl_name)).map((r) => r.name)];
    for (const table of ['transcript_fts', 'chat_fts'] as const) {
      if (!tableNames.has(table)) continue;
      const content = `${table}_content`;
      if (tableNames.has(content)) {
        // Scanning the FTS5 shadow table by INTEGER PRIMARY KEY seeks in O(log N) per piece,
        // avoiding FTS5's O(N^2) rowid rescan on large indexes.
        const info = db!.prepare(`PRAGMA table_info(${table})`).all() as Array<{ cid: number; name: string }>;
        const col = (name: string, fallback = "''") => {
          const found = info.find((c) => c.name === name);
          return found ? `c${found.cid}` : fallback;
        };
        const textCol = col('text', "''");
        const uidCol = col('uid');
        const refCol = table === 'transcript_fts' ? col('ref', uidCol) : uidCol;
        const cwdCol = table === 'transcript_fts' ? col('cwd') : "''";
        const titleCol = col('title');
        const atCol = col('at', '0');
        tableCols.set(table, { source: content, idCol: 'id', cols: `${uidCol}, ${refCol}, ${cwdCol}, ${titleCol}`, textCol, atCol });
      } else {
        const cols = table === 'transcript_fts' ? 'uid, ref, cwd, title' : "uid, uid, '', title";
        tableCols.set(table, { source: table, idCol: 'rowid', cols, textCol: 'text', atCol: 'at' });
      }
    }
  } finally { say({ turn: 'over' }); }

  // Phase 2 (inverted): measure only the small non-search B-trees (page-by-page bounded), then
  // derive searchBytes = usedBytes - nonSearchBytes. Never scans a 1 GB search index in dbstat.
  let yieldedForWrite = false;
  let nonSearchBytes = 0;
  let nonSearchPartial = false;
  const tableMaxMs = Math.min(Math.max(mostMs, OTHER_TABLE_MAX_MS), 100);
  if (hasSearch) {
    for (const name of otherBtrees) {
      for (let attempt = 1; attempt <= OTHER_TABLE_RETRIES; attempt++) {
        await takeTurn(yieldedForWrite);
        let rows: Iterator<unknown[]> | null = null;
        let bytes = 0;
        let finished = false;
        let preempted = false;
        const began = performance.now();
        let slice = began;
        try {
          const all = db!.prepare('SELECT pgsize FROM dbstat WHERE name = ?');
          all.setReturnArrays(true);
          rows = all.iterate(name) as unknown as Iterator<unknown[]>;
          for (;;) {
            const step = rows.next();
            if (step.done) { finished = true; break; }
            bytes += Number(step.value[0]);
            const now = performance.now();
            if (now - slice >= STORAGE_YIELD_MS) {
              await new Promise((r) => setImmediate(r));
              slice = performance.now();
              if (stopped) throw new Stopped();
            }
            const elapsed = performance.now() - began;
            if (wanted && elapsed >= leastMs) { preempted = true; break; }
            if (elapsed >= tableMaxMs) break;
          }
        } finally {
          rows?.return?.();
          yieldedForWrite = wanted;
          say({ turn: 'over' });
        }
        if (finished) {
          nonSearchBytes += bytes;
          break;
        }
        // Only retry if a save preempted us; an unexpectedly huge non-search table stops at its bound.
        if (!preempted || attempt === OTHER_TABLE_RETRIES) {
          nonSearchBytes += bytes;
          nonSearchPartial = true;
          break;
        }
      }
    }
  }
  let searchBytes = hasSearch ? Math.max(0, usedBytes - nonSearchBytes) : 0;

  // Phase 3: attribute logical text bytes per conversation in bounded, interruptible pieces.
  // Checks elapsed time on every row (and IPC every 5 ms) so a slow cold row never stretches a turn.
  const sources = new Map<string, StorageUsage['sources'][number]>();
  for (const [, spec] of tableCols) {
    let last: number | null = null;
    let end = 0;
    let whole = false;
    while (!whole) {
      await takeTurn(yieldedForWrite);
      let rows: Iterator<unknown[]> | null = null;
      const began = performance.now();
      let slice = began;
      try {
        if (last === null) end = Number((db!.prepare(`SELECT ${spec.idCol} AS id FROM ${spec.source} ORDER BY ${spec.idCol} DESC LIMIT 1`).get() as { id: number } | undefined)?.id ?? 0);
        const all = db!.prepare(`SELECT ${spec.idCol}, ${spec.cols}, length(CAST(${spec.textCol} AS BLOB)), ${spec.atCol} FROM ${spec.source}${last === null ? '' : ` WHERE ${spec.idCol} > CAST(? AS INTEGER)`} ORDER BY ${spec.idCol}`);
        all.setReturnArrays(true);
        rows = all.iterate(...(last === null ? [] : [last])) as unknown as Iterator<unknown[]>;
        for (;;) {
          const { value: row, done } = rows.next();
          if ((whole = !!done)) break;
          last = row[0] as number;
          const [, uid, ref, cwd, title, bytes, at] = row as [number, string, string, string, string, number, number];
          const key = `${uid ?? ''}\0${ref ?? ''}\0${cwd ?? ''}`;
          let source = sources.get(key);
          if (!source) sources.set(key, (source = { uid: uid ?? '', ref: ref ?? '', cwd: cwd ?? '', title: title ?? '', bytes: 0, at: 0 }));
          source.bytes += Number(bytes);
          source.at = Math.max(source.at, Number(at) || 0);
          const now = performance.now();
          if (now - slice >= STORAGE_YIELD_MS) {
            await new Promise((r) => setImmediate(r));
            slice = performance.now();
            if (stopped) throw new Stopped();
          }
          const elapsed = performance.now() - began;
          if (last > end ? elapsed >= TAIL_MS : elapsed >= mostMs || (wanted && elapsed >= leastMs)) break;
        }
      } finally {
        rows?.return?.();
        yieldedForWrite = wanted;
        say({ turn: 'over' });
      }
    }
  }
  if (nonSearchPartial) {
    // An unexpectedly huge non-search table hit its turn bound: never credit its unread pages to search.
    const logicalText = [...sources.values()].reduce((n, s) => n + s.bytes, 0);
    searchBytes = Math.min(searchBytes, logicalText);
    return { searchBytes, freeBytes, partial: true, sources: [...sources.values()] };
  }
  return { searchBytes, freeBytes, sources: [...sources.values()] };
}

/**
 * Every row of a statement in the order of its rowid, its first column: lets go of the database on the way, and goes on from there.
 * `added`: the row is newer than the pass.
 */
async function pass(asked: Asked, table: Table, sql: string, values: unknown[], each: (row: unknown[], added: boolean) => void): Promise<void> {
  const { path, leastMs = LEAST_MS, mostMs = MOST_MS } = asked;
  let last: number | null = null;
  let end = 0;
  for (let whole = false; !whole; ) {
    wanted = false;
    await new Promise<void>((may) => {
      go = may;
      say({ turn: 'wanted', again: last !== null });
    });
    let rows: Iterator<unknown[]> | null = null;
    try {
      if (stopped) throw new Stopped();
      if (!db) {
        // It may repair, though it never writes: what a killed program left half done has to be undone before anyone reads.
        db = new DatabaseSync(path, { timeout: 1000 });
        db.exec('PRAGMA query_only = ON');
      }
      if (last === null) end = Number((db.prepare(`SELECT rowid AS id FROM ${table} ORDER BY rowid DESC LIMIT 1`).get() as { id: number } | undefined)?.id ?? 0);
      const all = db.prepare(`${sql}${last === null ? '' : ' AND rowid > CAST(? AS INTEGER)'} ORDER BY rowid`);
      all.setReturnArrays(true);
      rows = all.iterate(...([...values, ...(last === null ? [] : [last])] as never[])) as unknown as Iterator<unknown[]>;
      let began = 0;
      let slice = 0;
      for (let n = 1; ; n++) {
        const { value: row, done } = rows.next();
        if ((whole = !!done)) break;
        last = row[0] as number;
        each(row, last > end);
        if (began && n % 256) continue;
        const now = performance.now();
        began ||= slice = now;
        if (now - slice > SLICE_MS) {
          await new Promise((done) => setImmediate(done));
          slice = performance.now();
          if (stopped) throw new Stopped();
        }
        // What was added meanwhile is read to its end in one go: it's little, and with writes without end there'd always be more.
        if (last > end ? now - began > TAIL_MS : now - began > mostMs || (wanted && now - began > leastMs)) break;
      }
    } finally {
      rows?.return?.();
      say({ turn: 'over' });
    }
  }
}

const COLUMNS = {
  transcript_fts: 'rowid AS id, bm25(transcript_fts) AS rank, uid, ref, harness, harness_id, cwd, title, seq, role, at',
  chat_fts: 'rowid AS id, bm25(chat_fts) AS rank, uid, msg_id, title, role, at',
};

/** Best first; as good, the earlier entry of a conversation, the later message of a chat. */
const better = {
  transcript_fts: (a: Match, b: Match) => a.rank - b.rank || Number(a.seq) - Number(b.seq),
  chat_fts: (a: Match, b: Match) => a.rank - b.rank || Number(b.at) - Number(a.at) || Number(b.msg_id) - Number(a.msg_id),
};

/**
 * Each conversation's best three, with how many match in it and when the last of them was. An entry is rated by the index as it
 * is when it's read (how long entries are on average): one that grows a lot meanwhile can change which of a conversation's
 * entries come first. Every one that matches is still found and counted once.
 */
async function matching({ table, where, values }: Matching, asked: Asked): Promise<Match[]> {
  const names = COLUMNS[table].split(', ').map((c) => c.split(' ').at(-1)!);
  const [rankAt, whoseAt, placeAt, timeAt] = ['rank', ...(table === 'chat_fts' ? ['uid', 'msg_id'] : ['ref', 'seq']), 'at'].map((c) => names.indexOf(c)) as [number, number, number, number];
  const order = better[table];
  const of = new Map<unknown, { best: Match[]; matches: number; latest: number; upTo: number }>();
  await pass(asked, table, `SELECT ${COLUMNS[table]} FROM ${table} WHERE ${where}`, values, (row, added) => {
    let is = of.get(row[whoseAt]);
    if (!is) of.set(row[whoseAt], (is = { best: [], matches: 0, latest: 0, upTo: -1 }));
    // A conversation made again meanwhile: its entries went, and came back at the end. What was read of them isn't read twice.
    if (added && Number(row[placeAt]) <= is.upTo) return;
    is.upTo = Math.max(is.upTo, Number(row[placeAt]));
    is.matches++;
    is.latest = Math.max(is.latest, Number(row[timeAt]) || 0);
    if (is.best.length === 3 && (row[rankAt] as number) > is.best[2]!.rank) return;
    is.best.push(Object.fromEntries(row.map((v, i) => [names[i], v])) as Match);
    if (is.best.length > 1) is.best.sort(order);
    if (is.best.length > 3) is.best.pop();
  });
  return [...of.values()].flatMap(({ best, matches, latest }) => best.map((m) => ({ ...m, matches, latest_at: latest }))).sort(order);
}

/** The words around some of the matches, by rowid. */
async function passages({ table, match, rows, marks }: Passages, asked: Asked): Promise<Array<{ id: number; whose: string; at: number; text: string }>> {
  const out: Array<{ id: number; whose: string; at: number; text: string }> = [];
  // `+`: one pass over what matches. By their numbers, the index would be asked anew for each.
  const sql = `SELECT rowid, ${table === 'chat_fts' ? 'uid, msg_id' : 'ref, seq'}, snippet(${table}, 0, ?, ?, '…', 24) FROM ${table} WHERE ${table} MATCH ? AND +rowid IN (SELECT value FROM json_each(?))`;
  await pass(asked, table, sql, [...marks, match, JSON.stringify(rows)], (row) => void out.push({ id: Number(row[0]), whose: String(row[1]), at: Number(row[2]), text: String(row[3]) }));
  return out;
}
