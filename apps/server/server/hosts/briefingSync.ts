// Pull one joined host's finished Briefing rows after its first inventory.
// A page and its checkpoint are committed together. The next connection can
// resume a bounded pull while the hub keeps serving the rows it has.
import { Prisma, type PrismaClient } from '../../generated/prisma/client.ts';
import type { SessionRecord } from '../registry.ts';
import { parseBriefingPage, type BriefingPageRequest } from './briefingProtocol.ts';

const MAX_PAGES = 8;

/** Whether a session's turns can come from that host: it runs there, or did before it moved (its captures stay behind). */
export const ranOn = (rec: Pick<SessionRecord, 'hostId' | 'meta'> | undefined, hostId: string): boolean =>
  !!rec && (rec.hostId === hostId || Object.hasOwn((rec.meta['ah.was'] ?? {}) as object, hostId));

type PullDeps = {
  db: PrismaClient;
  ask: (hostId: string, request: BriefingPageRequest) => Promise<{ status: number; body: unknown }>;
  owns: (hostId: string, uid: string) => boolean;
};

export class BriefingBackfill {
  private readonly running = new Map<string, Promise<void>>();
  private readonly d: PullDeps;

  constructor(d: PullDeps) {
    this.d = d;
  }

  pull(hostId: string, current: () => boolean): Promise<void> {
    const before = this.running.get(hostId) ?? Promise.resolve();
    const next = before.catch(() => {}).then(() => this.run(hostId, current));
    this.running.set(hostId, next);
    const done = () => { if (this.running.get(hostId) === next) this.running.delete(hostId); };
    void next.then(done, done);
    return next;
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
        const rows = page.rows.filter((row) => owns(hostId, row.uid));
        if (rows.length) await tx.$executeRaw`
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
