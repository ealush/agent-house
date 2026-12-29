// A day's turns on this host, read from retained turn snapshots. Each snapshot is
// taken before its turn starts and diffs against the previous capture, so turn i's
// changes come from the immediately following snapshot in the same session (none
// for the newest turn, which has no later snapshot yet).
import { basename } from 'node:path';
import type { PrismaClient } from '../generated/prisma/client.ts';

export type BriefingChanges = { files: number; insertions: number; deletions: number };
export type BriefingRetention = { days: number; turns: number };
export type BriefingTurn = {
  id: number;
  turn: number;
  createdAt: number;
  promptExcerpt: string;
  changes: BriefingChanges | null;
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
export type BriefingDay = { from: number; to: number; retention: BriefingRetention; sessions: BriefingSession[] };

/** Browser-local midnights, end exclusive: also works on 23/25-hour DST days.
 * A request can never read more than one (long) day. Pure; the edge maps null to 400. */
export function briefingRange(from: string | null, to: string | null): { from: number; to: number } | null {
  if (!from || !to || !/^\d{1,10}$/.test(from) || !/^\d{1,10}$/.test(to)) return null;
  const a = Number(from), b = Number(to);
  return b > a && b - a <= 90_000 ? { from: a, to: b } : null;
}

const DEFAULT_RETENTION = (): BriefingRetention => ({ days: 7, turns: 50 });

export class Briefing {
  private db: PrismaClient;
  private retention: () => BriefingRetention;
  constructor(db: PrismaClient, retention: () => BriefingRetention = DEFAULT_RETENTION) {
    this.db = db;
    this.retention = retention;
  }

  async day(from: number, to: number): Promise<BriefingDay> {
    // Equality on kind, then the day's range in Snapshot_kind_createdAt_id_idx.
    // Only small display columns; no git, transcript files or full-text tables.
    // Each turn's changes come from the next snapshot in the same session (sought
    // through Snapshot(uid, turn) even if that next capture fell on the next day
    // or was a safety capture right before restore). Blank prompts are omitted from
    // display, though their snapshots still supply the preceding turn's diff.
    const rows = await this.db.$queryRaw<Array<{
      id: number; uid: string; turn: number; createdAt: number; promptExcerpt: string;
      repoRoot: string; title: string | null; harness: string | null; cwd: string | null; lifecycle: string | null;
      nextFiles: number | null; nextInsertions: number | null; nextDeletions: number | null;
    }>>`
      SELECT p.id, p.uid, p.turn, p.createdAt, p.promptExcerpt, p.repoRoot,
             s.title, s.harness, s.cwd, s.lifecycle,
             n.filesChanged AS nextFiles, n.insertions AS nextInsertions, n.deletions AS nextDeletions
      FROM Snapshot AS p
      LEFT JOIN Session AS s ON s.uid = p.uid
      LEFT JOIN Snapshot AS n ON n.id = (
        SELECT n2.id FROM Snapshot AS n2
        WHERE n2.uid = p.uid AND n2.turn > p.turn
        ORDER BY n2.turn ASC LIMIT 1
      )
      WHERE p.kind = 'turn' AND p.createdAt >= ${from} AND p.createdAt < ${to}
      ORDER BY p.createdAt DESC, p.id DESC
    `;
    const sessions = new Map<string, BriefingSession>();
    for (const row of rows) {
      const prompt = row.promptExcerpt.trim();
      if (!prompt) continue;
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
      const files = row.nextFiles === null ? 0 : Number(row.nextFiles);
      group.turns.push({
        id: Number(row.id), turn: Number(row.turn), createdAt: Number(row.createdAt), promptExcerpt: prompt,
        changes: files > 0 ? { files, insertions: Number(row.nextInsertions ?? 0), deletions: Number(row.nextDeletions ?? 0) } : null,
      });
    }
    return { from, to, retention: this.retention(), sessions: [...sessions.values()] };
  }
}
