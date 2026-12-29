// Prisma 7 reaches SQLite through a driver adapter: one better-sqlite3 connection per client.
// The adapter makes a transaction wait for another, but not a plain query: one that runs while
// a transaction is open runs inside it, on the same connection, and is committed or rolled back
// with it. A worker's claim (`updateMany` eligible → running) undone by another worker's failed
// insert ran its job twice. Prisma 6's engine never mixed them.
//
// So every statement takes turns here: a transaction holds the turn from BEGIN to its COMMIT or
// ROLLBACK, a query outside one only for its own statement (better-sqlite3 runs it synchronously).
// A transaction must use its own client (`tx`), never the outer one, which would wait for it.
//
// Transactions are run here, not by Prisma's adapter. Another program that reads the file (a backup, a query) keeps a
// COMMIT from going through; Prisma then only let its own lock go, without a ROLLBACK, and the connection stayed inside
// that transaction: what was written next was answered as done and gone at the next start, and no transaction could begin
// again. Whatever ends one here, the connection is out of it before the next takes its turn.
import { setTimeout as sleep } from 'node:timers/promises';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';

type Adapter = Awaited<ReturnType<PrismaBetterSqlite3['connect']>>;
type Transaction = Awaited<ReturnType<Adapter['startTransaction']>>;
type Query = Parameters<Adapter['executeRaw']>[0];

/** How long a file another program holds is waited for, from when it was first found held: less than the 30 s a device waits for an answer. */
export const PATIENCE_MS = 25_000;
/** One try stands the whole server still (better-sqlite3 waits where it is), so it's short; in between, the server goes on. */
const TRY_MS = 20;
const PAUSE_MS = [10, 25, 50, 100];
/** Not found held for this long, it's another time. */
const ANOTHER_MS = 5000;

/** Turns, first come first served: `take` resolves with the function that gives the turn back. */
class Turns {
  #last: Promise<void> = Promise.resolve();
  take(): Promise<() => void> {
    let give!: () => void;
    const mine = new Promise<void>((resolve) => (give = resolve));
    const before = this.#last;
    this.#last = before.then(() => mine);
    return before.then(() => give);
  }
}

/** Another program has the file: nothing was done, and the same can be tried again. */
const isBusy = (err: unknown) => ((err as { cause?: { originalCode?: string } } | null)?.cause?.originalCode ?? '').startsWith('SQLITE_BUSY');

/**
 * Tries again while another program has the file, all statements together for `patience` ms: once that's over
 * each gets one try, and its error, so that a file held for good doesn't stop everything for as long each time.
 */
class Held {
  #since = 0;
  #last = 0;
  #patience: number;
  constructor(patience: number) {
    this.#patience = patience;
  }

  /** `wrote`: what came of it was written to the file, so nobody holds it any more. A read goes through beside a program that keeps us from writing, and so does an update that found nothing to change. */
  async waitedFor<T>(run: () => Promise<T>, wrote: (out: T) => boolean): Promise<T> {
    for (let n = 0; ; n++) {
      try {
        const out = await run();
        if (wrote(out)) this.#since = this.#last = 0;
        return out;
      } catch (err) {
        if (!isBusy(err)) throw err;
        const now = performance.now();
        if (!this.#last || now - this.#last > ANOTHER_MS) this.#since = now;
        this.#last = now;
        if (now - this.#since >= this.#patience) throw err;
        await sleep(PAUSE_MS[Math.min(n, PAUSE_MS.length - 1)]);
      }
    }
  }
}

/** A statement that answers with the rows it changed (INSERT … RETURNING) changed some. */
const changed = (query: Query, out: { rows: unknown[] }) => out.rows.length > 0 && !/^\s*(?:select|with|pragma|explain)\b/i.test(query.sql);

function inTurn(adapter: Adapter, patience: number): Adapter {
  // Prisma's adapter keeps its better-sqlite3 connection here; nothing else knows whether a transaction is open on it.
  const { client } = adapter as unknown as { client: { inTransaction: boolean } };
  if (typeof client?.inTransaction !== 'boolean') throw new Error('this version of @prisma/adapter-better-sqlite3 does not say whether a transaction is open');
  const turns = new Turns();
  const held = new Held(patience);
  const says = (sql: string) => adapter.executeRaw({ sql, args: [], argTypes: [] });
  /** SQLite ends some itself (a full disk): there's nothing left to undo then. */
  const undo = async () => (client.inTransaction ? says('ROLLBACK') : 0);
  const alone = async <T>(run: () => Promise<T>, wrote: (out: T) => boolean): Promise<T> => {
    const give = await turns.take();
    try {
      // Never inside what another left open: it would be answered as done, and go with that.
      await undo();
      return await held.waitedFor(run, wrote);
    } finally {
      give();
    }
  };
  return {
    provider: adapter.provider,
    adapterName: adapter.adapterName,
    queryRaw: (query) => alone(() => adapter.queryRaw(query), (out) => changed(query, out)),
    executeRaw: (query) => alone(() => adapter.executeRaw(query), (n) => n > 0),
    executeScript: (script) => alone(() => adapter.executeScript(script), () => false),
    ...(adapter.getConnectionInfo ? { getConnectionInfo: () => adapter.getConnectionInfo!() } : {}),
    dispose: () => adapter.dispose(),
    async startTransaction(isolationLevel) {
      if (isolationLevel && isolationLevel !== 'SERIALIZABLE') throw new Error(`SQLite has no isolation level ${isolationLevel}`);
      const give = await turns.take();
      let open = true;
      let wrote = false;
      const end = async () => {
        if (!open) return;
        open = false;
        await undo().catch((err) => console.error('a transaction could not be undone:', err)).finally(give);
      };
      try {
        await undo();
        // IMMEDIATE: another writer is waited for here, where nothing is held yet that it may be waiting for itself.
        // Its going through doesn't say that a COMMIT will.
        await held.waitedFor(() => says('BEGIN IMMEDIATE'), () => false);
      } catch (err) {
        await end();
        throw err;
      }
      /** In this transaction, never beside it: one SQLite undid itself, or that is over, takes no more. */
      const inside = <T>(run: () => Promise<T>): Promise<T> => (open && client.inTransaction ? run() : Promise.reject(new Error('the transaction is over: what was written in it was undone')));
      const run = (query: Query): Promise<number> => {
        // Prisma sends these two as statements, then calls commit() or rollback(): after a COMMIT that failed, only rollback().
        if (query.sql === 'COMMIT') return inside(() => held.waitedFor(() => adapter.executeRaw(query), () => wrote));
        if (query.sql === 'ROLLBACK') return open ? undo() : Promise.resolve(0);
        return inside(() => adapter.executeRaw(query)).then((n) => ((wrote ||= n > 0), n));
      };
      const savepoint = (sql: string) => inside(() => says(sql)).then(() => {});
      return {
        provider: adapter.provider,
        adapterName: adapter.adapterName,
        options: { usePhantomQuery: false },
        queryRaw: (query) => inside(() => adapter.queryRaw(query)).then((out) => ((wrote ||= changed(query, out)), out)),
        executeRaw: run,
        createSavepoint: (name) => savepoint(`SAVEPOINT ${name}`),
        rollbackToSavepoint: (name) => savepoint(`ROLLBACK TO ${name}`),
        releaseSavepoint: (name) => savepoint(`RELEASE SAVEPOINT ${name}`),
        commit: end,
        rollback: end,
      } satisfies Transaction;
    },
  };
}

/** The adapter for the SQLite file at `path`, its statements in turn (see above). */
export function sqliteAdapter(path: string, patience = PATIENCE_MS): Pick<PrismaBetterSqlite3, 'provider' | 'adapterName' | 'connect' | 'connectToShadowDb'> {
  const factory = new PrismaBetterSqlite3({ url: `file:${path}`, timeout: TRY_MS });
  return {
    provider: factory.provider,
    adapterName: factory.adapterName,
    connect: async () => inTurn(await factory.connect(), patience),
    connectToShadowDb: async () => inTurn(await factory.connectToShadowDb(), patience),
  };
}
