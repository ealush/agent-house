// Between the process that searches (searchChild.ts) and what ah writes to the same database. While a
// statement there reads, SQLite makes a write wait at its commit, and that wait holds ah's own thread,
// with every page and terminal. So here a write waits first, without blocking, and has the reader let
// go: it never waits for a whole search, and a search goes on once it's quiet.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { sqliteAdapter } from './sqliteAdapter.ts';
import { Written } from './uploadReferences.ts';

/** So long without a write is quiet: one message sent is a dozen of them, some way apart. */
const QUIET_MS = 100;
/** Writes that never end hold a search up no longer than this each time it let go. */
const PATIENCE_MS = 500;

export class ReadGate {
  private reading = false;
  private letGo: (() => void) | null = null;
  private writing = 0;
  private waiting = 0;
  /** How many writes there were. */
  private writes = 0;
  private inputs = new Set<unknown[]>();
  private observers = new Set<(content: unknown[]) => void>();

  /** A Clear sees writes already under way as well as ones that start beside its scan. */
  watchWrites(add: (content: unknown[]) => void): () => void {
    this.observers.add(add);
    for (const input of this.inputs) add(input);
    return () => { this.observers.delete(add); };
  }

  /** Called before a statement can wait for its turn. Transactions retain all their inputs until they end. */
  recordWrite(content: unknown[]): void {
    for (const add of this.observers) add(content);
  }
  private changed: Array<() => void> = [];

  private change(): Promise<void> {
    return new Promise((done) => this.changed.push(done));
  }
  private tell(): void {
    for (const done of this.changed.splice(0)) done();
  }

  /** Filesystem-backed input owners use the same journal without holding a database turn. */
  trackWrite(content: unknown[]): () => void {
    this.inputs.add(content);
    this.recordWrite(content);
    return () => { this.inputs.delete(content); };
  }

  /** A write waits here until nothing reads; the function it gets says that it's done. */
  async toWrite(content: unknown[] = []): Promise<() => void> {
    const untrack = this.trackWrite(content);
    this.waiting++;
    while (this.reading) {
      this.letGo?.();
      await this.change();
    }
    this.waiting--;
    this.writing++;
    let over = false;
    return () => {
      if (over) return;
      over = true;
      this.writing--;
      untrack();
      this.writes++;
      this.tell();
    };
  }

  /**
   * The reader's turn, once no write is under way; `letGo` is called when one waits for its end, which the function
   * it gets says. `again`: it let go for one, so more may follow, and it waits till it's quiet.
   */
  async toRead(again: boolean, letGo: () => void): Promise<() => void> {
    for (const late = performance.now() + PATIENCE_MS; again && performance.now() < late; ) {
      const { writes } = this;
      await new Promise((done) => setTimeout(done, QUIET_MS));
      if (writes === this.writes && !this.writing && !this.waiting) break;
    }
    while (this.reading) await this.change();
    this.reading = true; // from here on a write waits, so they come to an end
    while (this.writing) await this.change();
    this.letGo = letGo;
    if (this.waiting) letGo();
    let over = false;
    return () => {
      if (over) return;
      over = true;
      this.reading = false;
      this.letGo = null;
      this.tell();
    };
  }
}

const gates = new Map<string, ReadGate>();

/** The gate of the database at `path`: the same for everyone in this process. */
export function gateOf(path: string): ReadGate {
  let key = resolve(path);
  try {
    key = realpathSync(key);
  } catch {}
  let gate = gates.get(key);
  if (!gate) gates.set(key, (gate = new ReadGate()));
  return gate;
}

type Factory = ReturnType<typeof sqliteAdapter>;
type Adapter = Awaited<ReturnType<Factory['connect']>>;

/** What only reads needn't wait for a search, nor it for this. */
const READS = /^\s*(?:SELECT|EXPLAIN)\b/i;

const TABLE = /^\s*(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(?:[`"[]?main[`"\]]?\s*\.\s*)?[`"[]?(\w+)/i;
/** The table a writing statement names first, as Prisma and ah's own raw statements write it; null when it names none (a script, a pragma). */
export const tableOf = (sql: string): string | null => TABLE.exec(sql)?.[1] ?? null;
const journal = (query: { sql: string; args: unknown[] }): unknown[] => [new Written(tableOf(query.sql), query.args)];

/** The connection ah writes on: each write, and each transaction from its begin to its end, goes through the gate. */
export function throughGate(factory: Factory, gate: ReadGate): Factory {
  const write = async <T>(content: unknown[], run: () => Promise<T>): Promise<T> => {
    const written = await gate.toWrite(content);
    try {
      return await run();
    } finally {
      written();
    }
  };
  const gated = (adapter: Adapter): Adapter => ({
    provider: adapter.provider,
    adapterName: adapter.adapterName,
    queryRaw: (query) => (READS.test(query.sql) ? adapter.queryRaw(query) : write(journal(query), () => adapter.queryRaw(query))),
    executeRaw: (query) => write(journal(query), () => adapter.executeRaw(query)),
    executeScript: (script) => write([script], () => adapter.executeScript(script)),
    ...(adapter.getConnectionInfo ? { getConnectionInfo: () => adapter.getConnectionInfo!() } : {}),
    dispose: () => adapter.dispose(),
    async startTransaction(isolationLevel) {
      const inputs: unknown[] = [];
      const written = await gate.toWrite(inputs);
      const record = (query: Parameters<Adapter['executeRaw']>[0]) => {
        if (READS.test(query.sql)) return;
        const entry = journal(query);
        inputs.push(...entry);
        gate.recordWrite(entry);
      };
      try {
        const tx = await adapter.startTransaction(isolationLevel);
        return {
          provider: tx.provider,
          adapterName: tx.adapterName,
          options: tx.options,
          queryRaw: (query) => { record(query); return tx.queryRaw(query); },
          executeRaw: (query) => { record(query); return tx.executeRaw(query); },
          ...(tx.createSavepoint ? { createSavepoint: (name: string) => tx.createSavepoint!(name) } : {}),
          ...(tx.rollbackToSavepoint ? { rollbackToSavepoint: (name: string) => tx.rollbackToSavepoint!(name) } : {}),
          ...(tx.releaseSavepoint ? { releaseSavepoint: (name: string) => tx.releaseSavepoint!(name) } : {}),
          commit: () => tx.commit().finally(written),
          rollback: () => tx.rollback().finally(written),
        };
      } catch (err) {
        written();
        throw err;
      }
    },
  });
  return { ...factory, connect: async () => gated(await factory.connect()) };
}
