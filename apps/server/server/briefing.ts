// A day's turns on this host, read from retained turn snapshots. Each snapshot is
// taken before its turn starts and diffs against the previous capture, so turn i's
// changes come from the immediately following snapshot in the same session (none
// for the newest turn, which has no later snapshot yet). The hub can also show
// finished display rows kept from the other hosts of its House.
import { basename } from 'node:path';
import { Prisma, type PrismaClient } from '../generated/prisma/client.ts';
import { readEnvelopeStart } from './envelope.ts';
import { BRIEFING_EXCERPT_MAX, BRIEFING_PAGE_SIZE, BRIEFING_PROJECT_MAX, type BriefingPage, type BriefingPageRequest, type BriefingRow } from './hosts/briefingProtocol.ts';
import type { SessionRecord } from './registry.ts';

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

export type HouseBriefingTurn = BriefingTurn & { hostId: string };
export type HouseBriefingSession = Omit<BriefingSession, 'turns'> & { hostId: string; turns: HouseBriefingTurn[] };
export type HouseBriefingHost = {
  id: string;
  name: string;
  kind: 'local' | 'runner';
  online: boolean;
  status: 'complete' | 'offline' | 'too_old' | 'never_synced' | 'partial';
  asOf: number | null;
  lastSyncedAt: number | null;
  awaySince: number | null;
  clockOffset: number | null;
};
export type HouseBriefingDay = Omit<BriefingDay, 'sessions'> & { sessions: HouseBriefingSession[]; hosts: HouseBriefingHost[] };

type BriefingMachine = { id: string; name: string };
export type BriefingHouse = {
  local: BriefingMachine;
  runners: (BriefingMachine & { online: boolean; lastSeenAt: number | null; briefingVersion: number | null })[];
  session: (uid: string) => Pick<SessionRecord, 'hostId' | 'title' | 'harness' | 'lifecycle'> | undefined;
};

/** Browser-local midnights, end exclusive: also works on 23/25-hour DST days.
 * A request can never read more than one (long) day. Pure; the edge maps null to 400. */
export function briefingRange(from: string | null, to: string | null): { from: number; to: number } | null {
  if (!from || !to || !/^\d{1,10}$/.test(from) || !/^\d{1,10}$/.test(to)) return null;
  const a = Number(from), b = Number(to);
  return b > a && b - a <= 90_000 ? { from: a, to: b } : null;
}

const PASTED_OPEN = /<pasted_content\s+id="[^"]*">/gi;
const PASTED_CLOSE = /<\/pasted_content>/gi;
const KNOWN_KINDS = new Set(['event', 'message', 'mail', 'answer']);
const WRAPPER_NAMES = ['pasted_content', 'ah-message'] as const;
const MAX_EXCERPT = 120;
const MAX_TAIL = 30;
/** Maximum gap (seconds) between two snapshots before a turn's folder change is left out. */
const MAX_CHANGE_GAP = 86_400;
const CLOCK_NOTICE_SECONDS = 300;

/** Drop a trailing unclosed `<pasted_content…` / `<ah-message…` (or closing) tag ONLY when the
 * excerpt was clipped at 120 characters and the `<` stands in its last characters. */
function stripCutTail(s: string, rawLength: number): string {
  if (rawLength < MAX_EXCERPT) return s;
  const lt = s.lastIndexOf('<');
  if (lt < 0 || s.indexOf('>', lt) >= 0 || s.length - lt > MAX_TAIL) return s;
  const tail = s.slice(lt + 1).replace(/^\//, '').toLowerCase();
  const name = tail.split(/[\s/>]/, 1)[0];
  if (name.length >= 2 && WRAPPER_NAMES.some((tag) => tag.startsWith(name) || name === tag)) return s.slice(0, lt).trim();
  return s;
}

/** Read an `<ah-message …` header only when it carries a known `kind="…"` (event, message, mail, answer). */
function knownEnvelope(text: string): Record<string, string> | null {
  const attrs = readEnvelopeStart(text);
  return attrs && KNOWN_KINDS.has(attrs.kind) ? attrs : null;
}

/**
 * Turn a snapshot's 120-character promptExcerpt into what Briefing prints, or null to omit the line.
 * Never cuts or replaces a person's own sentence:
 * - Only `<pasted_content id="…">` counts as a paste wrapper (bare `<pasted_content>` stays).
 * - Only `<ah-message … kind="…">` with a known kind counts as ah's tag.
 * - Words before a known ah tag stay; the tag after them goes.
 * - Leading `kind="event"` falls away; `message`/`mail` names its sender (unescaped) if whole,
 *   else "Message from another session"; `answer` says "Your answer".
 * - Cut half-tags are trimmed only when the excerpt hit 120 characters and `<` is near the end. Pure.
 */
export function briefingPrompt(raw: string): string | null {
  const hadPaste = PASTED_OPEN.test(raw);
  PASTED_OPEN.lastIndex = 0;
  let t = (hadPaste ? raw.replace(PASTED_OPEN, ' ').replace(PASTED_CLOSE, ' ') : raw).replace(/\s+/g, ' ').trim();
  if (!t) return null;
  while (true) {
    const attrs = knownEnvelope(t);
    if (!attrs) break;
    if (attrs.kind === 'event') {
      const close = t.indexOf('</ah-message>');
      if (close < 0) return null;
      t = t.slice(close + '</ah-message>'.length).replace(/\s+/g, ' ').trim();
      if (!t) return null;
      continue;
    }
    if (attrs.kind === 'message' || attrs.kind === 'mail') {
      const title = attrs.title?.trim();
      return title ? `Message from ${title}` : 'Message from another session';
    }
    return 'Your answer';
  }
  // Words before a known ah envelope stay; the envelope after them goes.
  for (let at = t.indexOf('<ah-message'); at >= 0; at = t.indexOf('<ah-message', at + 11)) {
    if (knownEnvelope(t.slice(at))) {
      t = t.slice(0, at).trim();
      break;
    }
  }
  return stripCutTail(t, raw.length) || null;
}

const DEFAULT_RETENTION = (): BriefingRetention => ({ days: 7, turns: 50 });

type SnapshotTurn = {
  id: number; uid: string; turn: number; createdAt: number; promptExcerpt: string;
  repoRoot: string; title: string | null; harness: string | null; cwd: string | null; lifecycle: string | null;
  nextFiles: number | null; nextInsertions: number | null; nextDeletions: number | null;
  showChanges: number;
};

function displayTurn(row: SnapshotTurn): BriefingTurn | null {
  const prompt = briefingPrompt(row.promptExcerpt);
  if (!prompt) return null;
  return {
    id: Number(row.id), turn: Number(row.turn), createdAt: Number(row.createdAt), promptExcerpt: prompt,
    changes: Number(row.showChanges) === 1
      ? { files: Number(row.nextFiles), insertions: Number(row.nextInsertions ?? 0), deletions: Number(row.nextDeletions ?? 0) }
      : null,
  };
}

/** Both readers use this host's next snapshot and other captures in its folder. */
function readTurns(db: Prisma.TransactionClient, where: Prisma.Sql, order: Prisma.Sql): Promise<SnapshotTurn[]> {
  return db.$queryRaw<SnapshotTurn[]>`
    SELECT p.id, p.uid, p.turn, p.createdAt, p.promptExcerpt, p.repoRoot,
           s.title, s.harness, s.cwd, s.lifecycle,
           n.filesChanged AS nextFiles, n.insertions AS nextInsertions, n.deletions AS nextDeletions,
           CASE WHEN n.id IS NOT NULL
                 AND n.filesChanged > 0
                 AND n.createdAt - p.createdAt <= ${MAX_CHANGE_GAP}
                 AND s.cwd IS NOT NULL AND s.cwd <> ''
                 AND NOT EXISTS (
                   SELECT 1 FROM Session AS s2
                   JOIN Snapshot AS o ON o.uid = s2.uid
                   WHERE s2.cwd = s.cwd AND s2.uid <> p.uid
                     AND (s2.endedAt IS NULL OR s2.endedAt >= p.createdAt)
                     AND o.createdAt >= p.createdAt - ${MAX_CHANGE_GAP} AND o.createdAt <= n.createdAt
                 )
                THEN 1 ELSE 0 END AS showChanges
    FROM Snapshot AS p
    LEFT JOIN Session AS s ON s.uid = p.uid
    LEFT JOIN Snapshot AS n ON n.id = (
      SELECT n2.id FROM Snapshot AS n2
      WHERE n2.uid = p.uid AND n2.turn > p.turn
      ORDER BY n2.turn ASC LIMIT 1
    )
    WHERE p.kind = 'turn' AND ${where}
    ORDER BY ${order}
  `;
}

/** A snapshot as the finished display row that crosses to the hub, or nothing when it has no words to show. */
function finishedRow(row: SnapshotTurn): BriefingRow[] {
  const turn = displayTurn(row);
  if (!turn) return [];
  const promptExcerpt = turn.promptExcerpt.replaceAll('\0', '').trim().slice(0, BRIEFING_EXCERPT_MAX);
  if (!promptExcerpt) return [];
  const project = basename((row.repoRoot || row.cwd || '').replaceAll('\\', '/').replaceAll('\0', '')).slice(0, BRIEFING_PROJECT_MAX);
  return [{ ...turn, uid: row.uid, project: project === '.' || project === '..' ? '' : project, promptExcerpt }];
}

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
    // Each turn's count is the folder's change until the session's next snapshot
    // (sought through Snapshot(uid, turn)), omitted if that next capture is more
    // than 24 h later or if another session in the same Session.cwd captured a
    // snapshot in between (NOT EXISTS on Session_cwd_uid_idx + Snapshot_uid_createdAt_idx).
    // Blank prompts and ah events are omitted from display while still supplying prior diffs.
    const rows = await readTurns(this.db, Prisma.sql`p.createdAt >= ${from} AND p.createdAt < ${to}`, Prisma.sql`p.createdAt DESC, p.id DESC`);
    const sessions = new Map<string, BriefingSession>();
    for (const row of rows) {
      const turn = displayTurn(row);
      if (!turn) continue;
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
      group.turns.push(turn);
    }
    return { from, to, retention: this.retention(), sessions: [...sessions.values()] };
  }

  async page(source: string, { cursor, after }: BriefingPageRequest): Promise<BriefingPage> {
    return this.db.$transaction(async (tx) => {
      // Pruning can delete the newest retained row. The allocated id only moves backwards on a reset.
      const [sequence] = await tx.$queryRaw<Array<{ seq: number }>>`SELECT seq FROM sqlite_sequence WHERE name = 'Snapshot'`;
      const high = Number(sequence?.seq ?? 0);
      const now = Math.floor(Date.now() / 1000);
      if (Math.max(cursor, after) > high) return { source, high, next: high, now, rows: [] };

      // Advances over raw captures, even when there is no prompt to show. Rewind
      // to the last turn at the old cursor in every session before reading new captures.
      const size = BRIEFING_PAGE_SIZE / 2;
      const candidates = await tx.$queryRaw<Array<{ id: number; uid: string }>>`
        SELECT p.id, p.uid FROM Snapshot AS p
        WHERE p.id > ${after} AND (
          p.id > ${cursor} OR (p.kind = 'turn' AND NOT EXISTS (
            SELECT 1 FROM Snapshot AS later
            WHERE later.uid = p.uid AND later.kind = 'turn' AND later.id > p.id AND later.id <= ${cursor}
          ))
        )
        ORDER BY p.id LIMIT ${size + 1}
      `;
      const scanned = candidates.slice(0, size);
      const next = candidates.length > size ? Number(scanned.at(-1)!.id) : high;
      const fresh = [...new Set(scanned.filter((row) => row.id > cursor).map((row) => row.uid))];
      // A capture arriving during a paged or interrupted pull can finish a turn already sent by that pull.
      const prior = after && fresh.length ? await tx.$queryRaw<Array<{ id: number }>>`
        SELECT MAX(id) AS id FROM Snapshot
        WHERE kind = 'turn' AND id <= ${after} AND uid IN (${Prisma.join(fresh)})
        GROUP BY uid
      ` : [];
      const ids = [...prior, ...scanned].map(({ id }) => Number(id));
      const rows = ids.length ? await readTurns(tx, Prisma.sql`p.id IN (${Prisma.join(ids)})`, Prisma.sql`p.id ASC`) : [];
      return { source, high, next, now, rows: rows.flatMap(finishedRow) };
    });
  }

  /**
   * What one capture says, for pushing to the hub as it happens: the captured
   * turn's finished row and the previous turn's, whose change counts this
   * capture has just made known. A capture with no words to show (a turn
   * typed in the terminal, a safety snapshot) contributes no row of its own,
   * but still finishes the turn before it.
   */
  async captured(uid: string, snapshotId: number): Promise<BriefingRow[]> {
    const [previous] = await this.db.$queryRaw<Array<{ id: number }>>`
      SELECT MAX(id) AS id FROM Snapshot
      WHERE uid = ${uid} AND kind = 'turn' AND id < ${snapshotId}
    `;
    const ids = [previous?.id == null ? null : Number(previous.id), snapshotId].filter((id): id is number => id !== null);
    const rows = await readTurns(this.db, Prisma.sql`p.uid = ${uid} AND p.id IN (${Prisma.join(ids)})`, Prisma.sql`p.id ASC`);
    return rows.flatMap(finishedRow);
  }

  async houseDay(from: number, to: number, house: BriefingHouse): Promise<HouseBriefingDay> {
    const asOf = Math.floor(Date.now() / 1000);
    const local = await this.day(from, to);
    const hostIds = house.runners.map((h) => h.id);
    // Read rows and sync progress together. A completed backfill must not make
    // the preceding read of its rows look like a complete but empty day.
    const [mirrored, synced] = hostIds.length
      ? await this.db.$transaction([
          this.db.briefingMirror.findMany({ where: { hostId: { in: hostIds }, createdAt: { gte: from, lt: to } } }),
          this.db.briefingSync.findMany({ where: { hostId: { in: hostIds } } }),
        ])
      : [[], []];
    const lastSync = new Map(synced.map((row) => [row.hostId, row]));
    const hosts: HouseBriefingHost[] = [{
      ...house.local, kind: 'local', online: true, status: 'complete',
      asOf, lastSyncedAt: null, awaySince: null, clockOffset: null,
    }];
    for (const h of house.runners) {
      const sync = lastSync.get(h.id);
      const lastSyncedAt = sync?.lastSyncedAt ?? null;
      const completeAsOf = sync?.completeAsOf ?? null;
      const offset = sync?.clockOffset ?? 0;
      // A day that starts before the retention window can't be called
      // complete for a joined machine: sessions that ended back then have
      // been pruned there and here, even while a running session's rows
      // from that day still show (local rows included).
      const inWindow = from >= asOf - local.retention.days * 86_400;
      const status = h.briefingVersion !== null && h.briefingVersion < 2 ? 'too_old'
        : lastSyncedAt === null ? 'never_synced'
        : !h.online ? 'offline'
        : sync?.complete && completeAsOf !== null && inWindow ? 'complete'
        : 'partial';
      hosts.push({
        id: h.id, name: h.name, kind: 'runner', online: h.online, status,
        asOf: completeAsOf, lastSyncedAt, awaySince: h.online ? null : h.lastSeenAt,
        clockOffset: Math.abs(offset) > CLOCK_NOTICE_SECONDS ? offset : null,
      });
    }

    const turns = local.sessions.flatMap(({ uid, project, turns }) => turns.map((turn) => ({
      uid, project, turn: { ...turn, hostId: house.local.id },
    })));
    for (const row of mirrored) {
      if (!row.promptExcerpt.trim()) continue;
      turns.push({
        uid: row.uid, project: row.project,
        turn: {
          hostId: row.hostId, id: row.snapshotId, turn: row.turn, createdAt: row.createdAt, promptExcerpt: row.promptExcerpt,
          changes: row.filesChanged === null ? null : { files: row.filesChanged, insertions: row.insertions ?? 0, deletions: row.deletions ?? 0 },
        },
      });
    }
    turns.sort((a, b) => b.turn.createdAt - a.turn.createdAt || b.turn.id - a.turn.id || a.turn.hostId.localeCompare(b.turn.hostId));
    const machines = new Map(hosts.map((h) => [h.id, h]));
    const sessions = new Map<string, HouseBriefingSession>();
    for (const { uid, project, turn } of turns) {
      let group = sessions.get(uid);
      if (!group) {
        const record = house.session(uid);
        const current = record && machines.get(record.hostId ?? house.local.id);
        group = {
          uid, project, hostId: current?.id ?? turn.hostId,
          title: record?.title || (record ? 'Untitled session' : 'Session no longer kept'),
          agent: record?.harness || null,
          ended: record?.lifecycle === 'ended',
          available: current?.online === true && (record?.lifecycle === 'live' || record?.lifecycle === 'ended'),
          turns: [],
        };
        sessions.set(uid, group);
      }
      group.turns.push(turn);
    }
    return { from, to, retention: local.retention, sessions: [...sessions.values()], hosts };
  }
}
