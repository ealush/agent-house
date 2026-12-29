// A day's retained turn starts on this host. Snapshots are taken BEFORE a turn:
// their diff is the interval since the preceding capture, never this turn's work.
import { basename } from 'node:path';
import type { PrismaClient } from '../generated/prisma/client.ts';

export type BriefingTurn = {
  id: number;
  turn: number;
  createdAt: number;
  promptExcerpt: string;
  changesBefore: { files: number; insertions: number; deletions: number } | null;
};
export type BriefingSession = {
  uid: string;
  title: string;
  agent: string | null;
  project: string;
  ended: boolean;
  available: boolean;
  turns: BriefingTurn[];
};
export type BriefingDay = { from: number; to: number; sessions: BriefingSession[] };

/** Browser-local midnights, end exclusive: also works on 23/25-hour DST days.
 * A request can never read more than one (long) day. Pure; the edge maps null to 400. */
export function briefingRange(from: string | null, to: string | null): { from: number; to: number } | null {
  if (!from || !to || !/^\d{1,10}$/.test(from) || !/^\d{1,10}$/.test(to)) return null;
  const a = Number(from), b = Number(to);
  return b > a && b - a <= 90_000 ? { from: a, to: b } : null;
}

export class Briefing {
  private db: PrismaClient;
  constructor(db: PrismaClient) { this.db = db; }

  async day(from: number, to: number): Promise<BriefingDay> {
    // Equality on kind, then the day's range in Snapshot_kind_createdAt_id_idx.
    // Only small display columns; no git, transcript files or full-text tables.
    // Session is joined by its primary key, including ended records. Orphaned
    // snapshots stay visible, but cannot promise a conversation that was forgotten.
    const rows = await this.db.$queryRaw<Array<{
      id: number; uid: string; turn: number; createdAt: number; promptExcerpt: string;
      filesChanged: number; insertions: number; deletions: number; repoRoot: string;
      title: string | null; harness: string | null; cwd: string | null; lifecycle: string | null;
    }>>`
      SELECT p.id, p.uid, p.turn, p.createdAt, p.promptExcerpt,
             p.filesChanged, p.insertions, p.deletions, p.repoRoot,
             s.title, s.harness, s.cwd, s.lifecycle
      FROM Snapshot AS p
      LEFT JOIN Session AS s ON s.uid = p.uid
      WHERE p.kind = 'turn' AND p.createdAt >= ${from} AND p.createdAt < ${to}
      ORDER BY p.createdAt DESC, p.id DESC
    `;
    const sessions = new Map<string, BriefingSession>();
    for (const row of rows) {
      let group = sessions.get(row.uid);
      if (!group) {
        group = {
          uid: row.uid, title: row.title || (row.lifecycle === null ? 'Session no longer kept' : 'Untitled session'),
          agent: row.harness || null, project: basename(row.repoRoot || row.cwd || ''),
          ended: row.lifecycle === 'ended', available: row.lifecycle !== null,
          turns: [],
        };
        sessions.set(row.uid, group);
      }
      group.turns.push({
        id: Number(row.id), turn: Number(row.turn), createdAt: Number(row.createdAt), promptExcerpt: row.promptExcerpt,
        changesBefore: row.filesChanged > 0 ? { files: Number(row.filesChanged), insertions: Number(row.insertions), deletions: Number(row.deletions) } : null,
      });
    }
    return { from, to, sessions: [...sessions.values()] };
  }
}
