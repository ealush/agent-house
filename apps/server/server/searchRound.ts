// What one pass of the search index has to write, put in together. SQLite waits for the disk after
// every write that stands alone, and the whole server with it: ten working conversations made that
// twenty waits every five seconds. As one it's a single wait, and no conversation's rows are ever
// there without the note of how far it was read, or the other way round.
import type { Prisma, PrismaClient } from '../generated/prisma/client.ts';

/** A conversation's part: its statements, and what may be remembered once they're in. */
export type Part = { key: string; writes: Prisma.Sql[]; length: number; written: () => void };

/** As much text as waits for the end of the pass: more would hold the server longer than the disk does. */
const MOST_TEXT = 2 * 1024 * 1024;

export class SearchRound {
  private parts: Part[] = [];
  private db: PrismaClient;
  constructor(db: PrismaClient) {
    this.db = db;
  }

  waits(key: string): boolean {
    return this.parts.some((p) => p.key === key);
  }

  async add(part: Part): Promise<void> {
    this.parts.push(part);
    if (this.parts.reduce((n, p) => n + p.length, 0) >= MOST_TEXT) await this.write();
  }

  /** Writes all that waits. When that fails each part is tried alone, so one that can't be written keeps no other out. */
  async write(): Promise<void> {
    const parts = this.parts;
    this.parts = [];
    if (!parts.length) return;
    try {
      await this.put(parts);
    } catch (err) {
      if (parts.length === 1) return this.failed(parts[0], err);
      for (const p of parts) await this.put([p]).catch((e) => this.failed(p, e));
    }
  }

  private async put(parts: Part[]): Promise<void> {
    await this.db.$transaction(parts.flatMap((p) => p.writes.map((w) => this.db.$executeRaw(w))));
    for (const p of parts) p.written();
  }

  /** Nothing of it is in, and nothing says it is: the next pass reads it again. */
  private failed(part: Part, err: unknown): void {
    console.error(`search index ${part.key}:`, err);
  }
}
