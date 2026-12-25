// The transcript index's rows, by conversation. The index can't look a conversation up (its other
// columns aren't indexed), so finding or removing one's rows goes through the table, and SQLite runs
// in the server's own thread: done in one statement, that held every page and terminal still for a
// second or two. Here it goes in pieces, each short, with room between.
import { Prisma, type PrismaClient } from '../generated/prisma/client.ts';

/**
 * How long a piece may hold the server. The next one is made longer or shorter by what this one took,
 * and never tiny: each is a write of its own, some 12 ms for a single row as for a hundred.
 * Never long either: one that found nothing to remove is quick, and the next may be all to be removed.
 */
const PIECE_MS = 25;
const PIECE = { first: 500, least: 100, most: 2000 };

/** Whole numbers, said so: a number of ours arrives as a decimal, and the index then ignores the limit and goes through everything. */
export const between = (from: number, to: number) => Prisma.sql`rowid >= CAST(${from} AS INTEGER) AND rowid < CAST(${to} AS INTEGER)`;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** Lets whatever waits run before more is written. */
export const letOthersIn = () => new Promise<void>((done) => setImmediate(done));

export class IndexedRows {
  /** Each conversation with rows: where they begin, and the highest seq among them. Null until looked. */
  private known: Map<string, { from: number; seq: number }> | null = null;
  private db: PrismaClient;

  constructor(db: PrismaClient) {
    this.db = db;
  }

  /** The table was dropped, or is another. */
  forget(): void {
    this.known = null;
  }

  /** Rows are about to be written, `seq` the highest: known before they're there, so a write that fails halfway is too. */
  async writing(ref: string, seq: number): Promise<void> {
    const known = await this.look();
    const had = known.get(ref);
    known.set(ref, had ? { from: had.from, seq: Math.max(had.seq, seq) } : { from: (await this.end()) + 1, seq });
  }

  /** Removes `ref`'s rows with a seq over `after` (all of them, without it). Costs nothing when there are none. */
  async remove(ref: string, after = -1): Promise<void> {
    const known = await this.look();
    const had = known.get(ref);
    if (!had || had.seq <= after) return;
    await this.inPieces(had.from, async (from, to) => {
      await this.db.$executeRaw`DELETE FROM transcript_fts WHERE ${between(from, to)} AND ref = ${ref} AND seq > ${after}`;
    });
    if (after < 0) known.delete(ref);
    else known.set(ref, { from: had.from, seq: after });
  }

  /** Which conversations have rows: looked through once, then kept as they're written and removed. */
  private async look(): Promise<Map<string, { from: number; seq: number }>> {
    if (this.known) return this.known;
    const known = new Map<string, { from: number; seq: number }>();
    await this.inPieces(0, async (from, to) => {
      const rows = await this.db.$queryRaw<Array<{ ref: string; at: string; seq: string }>>`
        SELECT ref, CAST(MIN(rowid) AS TEXT) AS at, CAST(MAX(seq) AS TEXT) AS seq FROM transcript_fts WHERE ${between(from, to)} GROUP BY ref`;
      for (const r of rows) {
        const had = known.get(r.ref);
        known.set(r.ref, { from: had?.from ?? Number(r.at), seq: Math.max(had?.seq ?? -1, Number(r.seq)) });
      }
    });
    return (this.known = known);
  }

  private async end(): Promise<number> {
    const rows = await this.db.$queryRaw<Array<{ at: string }>>`SELECT CAST(rowid AS TEXT) AS at FROM transcript_fts ORDER BY rowid DESC LIMIT 1`;
    return Number(rows[0]?.at ?? 0);
  }

  private async inPieces(from: number, piece: (from: number, to: number) => Promise<void>): Promise<void> {
    const end = await this.end();
    let size = PIECE.first;
    while (from <= end) {
      const began = performance.now();
      await piece(from, from + size);
      const took = performance.now() - began;
      from += size;
      size = Math.round(Math.min(PIECE.most, Math.max(PIECE.least, size * Math.min(2, Math.max(0.1, PIECE_MS / took)))));
      await pause(Math.min(took, PIECE_MS));
    }
  }
}
