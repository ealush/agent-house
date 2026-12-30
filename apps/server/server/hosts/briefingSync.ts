// Keep one joined host's finished Briefing rows at the hub: pulled in bounded
// pages after its first inventory on a connection, and pushed a capture at a
// time as turns happen there, so the last turns before it sleeps are already
// here. A page and its checkpoint are committed together; a push moves only
// when the host was last heard from, never the pull's cursor or completeness.
// Pull and push for a host run one at a time, in the order they arrived, so a
// page read before a capture cannot land after that capture's push and undo it.
// A push dropped for a session the hub hasn't been told of yet, past the queue
// bound, on a failed write, or from a changed source marks the host: one pull
// after its next inventory heals it, at most one waiting and one a minute, so
// a machine connected for days is made good without reconnecting. A malformed,
// revoked or replaced push marks nothing, and an unknown session gets one
// attempt a connection, so a forged uid can't make a pull loop.
import { Prisma, type PrismaClient } from '../../generated/prisma/client.ts';
import type { BriefingRetention } from '../briefing.ts';
import type { SessionRecord } from '../registry.ts';
import { parseBriefingPage, parseBriefingPush, type BriefingPageRequest, type BriefingRow } from './briefingProtocol.ts';

const MAX_PAGES = 8;
/** Captures waiting behind a host's pull: past this, pushes are dropped and the next pull heals them. */
const MAX_QUEUED_PUSHES = 128;
/** Heal pulls for dropped pushes: not more often than this, a host. */
const HEAL_EVERY_MS = 60_000;

/** Whether a session's turns can come from that host: it runs there, or did before it moved (its captures stay behind). */
export const ranOn = (rec: Pick<SessionRecord, 'hostId' | 'meta'> | undefined, hostId: string): boolean =>
  !!rec && (rec.hostId === hostId || Object.hasOwn((rec.meta['ah.was'] ?? {}) as object, hostId));

type PullDeps = {
  db: PrismaClient;
  ask: (hostId: string, request: BriefingPageRequest) => Promise<{ status: number; body: unknown }>;
  owns: (hostId: string, uid: string) => boolean;
  /** Milliseconds; the heal rate limit's clock, for tests. */
  now?: () => number;
};

/** Upsert finished rows under the socket's host, never a host a row names. */
async function keep(tx: Prisma.TransactionClient, hostId: string, rows: BriefingRow[]): Promise<void> {
  if (!rows.length) return;
  await tx.$executeRaw`
    INSERT INTO "BriefingMirror" ("hostId", "uid", "turn", "snapshotId", "createdAt", "promptExcerpt", "project", "filesChanged", "insertions", "deletions")
    VALUES ${Prisma.join(rows.map((r) => Prisma.sql`(
      ${hostId}, ${r.uid}, ${r.turn}, ${r.id}, ${r.createdAt}, ${r.promptExcerpt}, ${r.project},
      ${r.changes?.files ?? null}, ${r.changes?.insertions ?? null}, ${r.changes?.deletions ?? null}
    )`))}
    ON CONFLICT ("hostId", "uid", "turn") DO UPDATE SET
      "snapshotId" = excluded."snapshotId", "createdAt" = excluded."createdAt", "promptExcerpt" = excluded."promptExcerpt",
      "project" = excluded."project", "filesChanged" = excluded."filesChanged",
      "insertions" = excluded."insertions", "deletions" = excluded."deletions"
  `;
}

export class BriefingBackfill {
  private readonly running = new Map<string, Promise<void>>();
  private readonly queuedPushes = new Map<string, number>();
  private readonly healWaiting = new Set<string>();
  private readonly healLast = new Map<string, number>();
  private readonly unknownTried = new Map<string, { connection: unknown; uids: Set<string> }>();
  private readonly d: PullDeps;

  constructor(d: PullDeps) {
    this.d = d;
  }

  /** One host's sync work at a time, in arrival order; a failure doesn't stop the next. */
  private enqueue(hostId: string, run: () => Promise<void>): Promise<void> {
    const before = this.running.get(hostId) ?? Promise.resolve();
    const next = before.catch(() => {}).then(run);
    this.running.set(hostId, next);
    const done = () => { if (this.running.get(hostId) === next) this.running.delete(hostId); };
    void next.then(done, done);
    return next;
  }

  pull(hostId: string, current: () => boolean): Promise<void> {
    return this.enqueue(hostId, () => this.run(hostId, current));
  }

  private markHeal(hostId: string): void {
    this.healWaiting.add(hostId);
  }

  /**
   * The host said what it runs: if a dropped push marked it and the minute
   * has passed, one pull now (behind whatever is already queued for it).
   * Null when there is nothing to heal yet; the mark waits for a later
   * inventory rather than being spent early.
   */
  inventory(hostId: string, current: () => boolean, connection?: unknown): Promise<void> | null {
    const tried = this.unknownTried.get(hostId);
    if (tried && tried.connection !== connection) this.unknownTried.delete(hostId);
    if (!this.healWaiting.has(hostId) || !current()) return null;
    const now = (this.d.now ?? Date.now)();
    if (now - (this.healLast.get(hostId) ?? -Infinity) < HEAL_EVERY_MS) return null;
    this.healWaiting.delete(hostId);
    this.healLast.set(hostId, now);
    return this.pull(hostId, current);
  }

  /**
   * A capture pushed from a joined host. `hostId` is the socket's, supplied by
   * the hub; anything the frame says about a host is ignored. Malformed rows,
   * rows for sessions the hub doesn't list on that host, a frame from a
   * replaced database (the next pull rescans it) and a revoked host are all
   * dropped without claiming a sync.
   */
  push(hostId: string, frame: unknown, current: () => boolean, connection?: unknown): Promise<void> {
    if ((this.queuedPushes.get(hostId) ?? 0) >= MAX_QUEUED_PUSHES) {
      if (current()) this.markHeal(hostId);
      return Promise.resolve();
    }
    this.queuedPushes.set(hostId, (this.queuedPushes.get(hostId) ?? 0) + 1);
    return this.enqueue(hostId, async () => {
      try {
        await this.runPush(hostId, frame, current, connection);
      } finally {
        const left = (this.queuedPushes.get(hostId) ?? 1) - 1;
        if (left) this.queuedPushes.set(hostId, left); else this.queuedPushes.delete(hostId);
      }
    });
  }

  private async runPush(hostId: string, frame: unknown, current: () => boolean, connection?: unknown): Promise<void> {
    if (!current()) return;
    const pushed = parseBriefingPush(frame);
    if (!pushed) return;
    const rows = pushed.rows.filter((row) => this.d.owns(hostId, row.uid));
    if (rows.length < pushed.rows.length) {
      // A session the hub hasn't been told of yet (its first turn raced the
      // inventory), or a forged uid: one heal attempt a uid and connection.
      const uid = pushed.rows[0].uid;
      let tried = this.unknownTried.get(hostId);
      if (!tried || tried.connection !== connection) this.unknownTried.set(hostId, (tried = { connection, uids: new Set() }));
      if (!tried.uids.has(uid)) {
        tried.uids.add(uid);
        this.markHeal(hostId);
      }
    }
    if (!rows.length) return;
    const heardAt = Math.floor(Date.now() / 1000);
    let outcome: 'kept' | 'revoked' | 'source';
    try {
      outcome = await this.d.db.$transaction(async (tx) => {
        const host = await tx.host.findUnique({ where: { id: hostId }, select: { revokedAt: true } });
        if (!host || host.revokedAt) return 'revoked' as const;
        const sync = await tx.briefingSync.findUnique({ where: { hostId } });
        if (sync?.source && sync.source !== pushed.source) return 'source' as const;
        await keep(tx, hostId, rows);
        // Last heard from, and its clock against this one's. The pull's
        // cursor, checkpoint and completeness are left exactly as they were.
        await tx.briefingSync.upsert({
          where: { hostId },
          create: { hostId, source: pushed.source, lastSyncedAt: heardAt, clockOffset: pushed.now - heardAt },
          update: { source: sync?.source ?? pushed.source, lastSyncedAt: heardAt, clockOffset: pushed.now - heardAt },
        });
        return 'kept' as const;
      });
    } catch (err) {
      // A failed write is healed by a pull; a replaced connection's is not.
      if (current()) this.markHeal(hostId);
      throw err;
    }
    if (outcome === 'source') this.markHeal(hostId);
  }

  /**
   * The mirror is kept by the hub's own retention, for every host alike, and
   * 0 means here what it means for local snapshots (turnSnapshots.prune):
   * rows live for the session's life plus that many days after it ends (a
   * session the hub no longer lists, that long past its last row), so days 0
   * takes an ended session's rows at once and a running one's not at all;
   * and a session keeps that many newest turns a host, so turns 0 keeps none.
   * A joined host pruning its own snapshots does not shorten this.
   */
  async prune(retention: BriefingRetention, now = Math.floor(Date.now() / 1000)): Promise<void> {
    const days = Math.max(0, Math.floor(retention.days) || 0);
    const turns = Math.max(0, Math.floor(retention.turns) || 0);
    const cutoff = now - days * 86_400;
    await this.d.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        DELETE FROM "BriefingMirror" WHERE "uid" IN (
          SELECT "uid" FROM "Session" WHERE "endedAt" IS NOT NULL AND "endedAt" < ${cutoff}
        ) OR "uid" NOT IN (SELECT "uid" FROM "Session") AND "uid" IN (
          SELECT "uid" FROM "BriefingMirror" GROUP BY "uid" HAVING MAX("createdAt") < ${cutoff}
        )
      `;
      await tx.$executeRaw`
        DELETE FROM "BriefingMirror" WHERE rowid IN (
          SELECT rowid FROM (
            SELECT rowid, ROW_NUMBER() OVER (
              PARTITION BY "hostId", "uid" ORDER BY "turn" DESC, "snapshotId" DESC
            ) AS kept FROM "BriefingMirror"
          ) WHERE kept > ${turns}
        )
      `;
    });
  }

  private async run(hostId: string, current: () => boolean): Promise<void> {
    if (!current()) return;
    const { db, ask, owns } = this.d;
    const where = { hostId };
    let { source, cursor, after } = await db.briefingSync.upsert({
      where, create: { hostId }, update: { complete: false },
    });
    for (let i = 0; i < MAX_PAGES && current(); i++) {
      const askedAt = Date.now() / 1000;
      const reply = await ask(hostId, { cursor, after });
      if (!current() || reply.status !== 200) return;
      const page = parseBriefingPage(reply.body);
      if (!page) return;

      if ((source !== null && page.source !== source) || page.high < Math.max(cursor, after)) {
        // Preserve the old display rows while starting the scan from the new source.
        ({ source, cursor, after } = await db.briefingSync.update({
          where, data: { source: page.source, cursor: 0, after: 0, completeAsOf: null },
        }));
        continue;
      }
      if (page.next < after || (page.next === after && page.next < page.high)) return;

      const heardAt = Date.now() / 1000;
      const complete = page.clean && page.next === page.high;
      ({ source, cursor, after } = await db.$transaction(async (tx) => {
        await keep(tx, hostId, page.rows.filter((row) => owns(hostId, row.uid)));
        return tx.briefingSync.update({ where, data: {
          source: page.source, complete,
          ...(page.clean ? { after: complete ? 0 : page.next } : {}),
          ...(complete ? { cursor: page.high, completeAsOf: Math.floor(askedAt) } : {}),
          lastSyncedAt: Math.floor(heardAt),
          clockOffset: page.now - Math.floor((askedAt + heardAt) / 2),
        } });
      }));
      if (complete || !page.clean) return;
    }
  }
}
