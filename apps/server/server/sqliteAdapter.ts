// Prisma 7 reaches SQLite through a driver adapter: one better-sqlite3 connection per client.
// The adapter makes a transaction wait for another, but not a plain query: one that runs while
// a transaction is open runs inside it, on the same connection, and is committed or rolled back
// with it. A worker's claim (`updateMany` eligible → running) undone by another worker's failed
// insert ran its job twice. Prisma 6's engine never mixed them.
//
// So every statement takes turns here: a transaction holds the turn from BEGIN to its COMMIT or
// ROLLBACK, a query outside one only for its own statement (better-sqlite3 runs it synchronously).
// A transaction must use its own client (`tx`), never the outer one, which would wait for it.
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';

type Adapter = Awaited<ReturnType<PrismaBetterSqlite3['connect']>>;
type Transaction = Awaited<ReturnType<Adapter['startTransaction']>>;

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

function inTurn(adapter: Adapter): Adapter {
  const turns = new Turns();
  const alone = async <T>(run: () => Promise<T>): Promise<T> => {
    const give = await turns.take();
    try {
      return await run();
    } finally {
      give();
    }
  };
  return {
    provider: adapter.provider,
    adapterName: adapter.adapterName,
    queryRaw: (query) => alone(() => adapter.queryRaw(query)),
    executeRaw: (query) => alone(() => adapter.executeRaw(query)),
    executeScript: (script) => alone(() => adapter.executeScript(script)),
    ...(adapter.getConnectionInfo ? { getConnectionInfo: () => adapter.getConnectionInfo!() } : {}),
    dispose: () => adapter.dispose(),
    async startTransaction(isolationLevel) {
      const give = await turns.take();
      let tx: Transaction;
      try {
        tx = await adapter.startTransaction(isolationLevel);
      } catch (err) {
        give();
        throw err;
      }
      let open = true;
      const end = () => {
        if (open) (open = false), give();
      };
      return {
        provider: tx.provider,
        adapterName: tx.adapterName,
        options: tx.options,
        queryRaw: (query) => tx.queryRaw(query),
        executeRaw: (query) => tx.executeRaw(query),
        ...(tx.createSavepoint ? { createSavepoint: (name: string) => tx.createSavepoint!(name) } : {}),
        ...(tx.rollbackToSavepoint ? { rollbackToSavepoint: (name: string) => tx.rollbackToSavepoint!(name) } : {}),
        ...(tx.releaseSavepoint ? { releaseSavepoint: (name: string) => tx.releaseSavepoint!(name) } : {}),
        commit: () => tx.commit().finally(end),
        rollback: () => tx.rollback().finally(end),
      };
    },
  };
}

/** The adapter for the SQLite file at `path`, its statements in turn (see above). */
export function sqliteAdapter(path: string): Pick<PrismaBetterSqlite3, 'provider' | 'adapterName' | 'connect' | 'connectToShadowDb'> {
  const factory = new PrismaBetterSqlite3({ url: `file:${path}` });
  return {
    provider: factory.provider,
    adapterName: factory.adapterName,
    connect: async () => inTurn(await factory.connect()),
    connectToShadowDb: async () => inTurn(await factory.connectToShadowDb()),
  };
}
