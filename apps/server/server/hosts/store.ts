// The hosts of this House, kept by the hub: this machine, and each one that joined it
// (docs/spec/20-one-house.md, HSE-1 and HSE-2). In memory for the front door, which decides a
// socket synchronously; every change is in the database before it's answered.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '../../generated/prisma/client.ts';
import { DomainError } from '../errors.ts';
import { hostLabel, type HostInfo } from './protocol.ts';

export class HostError extends DomainError {}

export type HostRow = {
  id: string;
  kind: 'local' | 'runner';
  name: string;
  os: string;
  createdAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
  draining: boolean;
  /** How many times it has connected: frames of an earlier connection are ignored. */
  generation: number;
  /** What it said of itself last, kept for while it's away. */
  info: HostInfo | null;
};

const now = () => Math.floor(Date.now() / 1000);
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** A credential says what it is, so one in the wrong place is recognized. */
const TOKEN = /^ahr_[\w-]{40,60}$/;

/**
 * The names taken now, by hosts other than `but`. Read in the transaction that writes one: two
 * machines can join at once, and `--on <name>` must mean one of them.
 */
async function names(tx: Pick<PrismaClient, 'host'>, but?: string): Promise<Set<string>> {
  return new Set((await tx.host.findMany({ where: { revokedAt: null } })).filter((h) => h.id !== but).map((h) => h.name.toLowerCase()));
}

export class HostStore {
  private db: PrismaClient;
  private rows = new Map<string, HostRow>();
  private hashes = new Map<string, string>();

  constructor(db: PrismaClient) {
    this.db = db;
  }

  async load(): Promise<void> {
    for (const r of await this.db.host.findMany({ orderBy: { createdAt: 'asc' } })) {
      let info: HostInfo | null = null;
      try {
        info = r.infoJson ? (JSON.parse(r.infoJson) as HostInfo) : null;
      } catch {}
      this.rows.set(r.id, { id: r.id, kind: r.kind === 'runner' ? 'runner' : 'local', name: r.name, os: r.kind === 'runner' ? r.os : process.platform, createdAt: r.createdAt, lastSeenAt: r.lastSeenAt, revokedAt: r.revokedAt, draining: r.draining, generation: r.generation, info });
      if (r.tokenHash && !r.revokedAt) this.hashes.set(r.id, r.tokenHash);
    }
  }

  /** The hosts of this House now, this one first. A revoked one isn't among them (`get` still knows it). */
  list(): HostRow[] {
    return [...this.rows.values()].filter((h) => !h.revokedAt).sort((a, b) => Number(b.kind === 'local') - Number(a.kind === 'local') || a.name.localeCompare(b.name));
  }

  get(id: string): HostRow | undefined {
    return this.rows.get(id);
  }

  /** A host as people name it: its id, or its name. */
  find(ref: string): HostRow | undefined {
    return this.list().find((h) => h.id === ref) ?? this.list().find((h) => h.name.toLowerCase() === ref.toLowerCase());
  }

  /** Whether the credential a host has now still holds, asked later: not once it's revoked, or joined again with another. */
  holding(id: string): () => boolean {
    const now = this.hashes.get(id);
    return () => now !== undefined && this.hashes.get(id) === now;
  }

  /** Whose credential this is, if it still holds. */
  byToken(secret: string | undefined): HostRow | null {
    if (!secret || !TOKEN.test(secret)) return null;
    const hash = Buffer.from(sha256(secret));
    for (const [id, kept] of this.hashes) if (timingSafeEqual(Buffer.from(kept), hash)) return this.rows.get(id) ?? null;
    return null;
  }

  private turn: Promise<unknown> = Promise.resolve();

  /** Letting a host in again and revoking it, one at a time: the later one is what holds, here and as written. */
  private inTurn<T>(f: () => Promise<T>): Promise<T> {
    const next = this.turn.then(f);
    this.turn = next.catch(() => {});
    return next;
  }

  /** The host that had this credential, revoked or not: proof of which machine it is, never a way in. */
  private async formerly(was: { hostId: string; token: string } | null): Promise<HostRow | null> {
    if (!was || !TOKEN.test(was.token) || this.rows.get(was.hostId)?.kind !== 'runner') return null;
    const kept = (await this.db.host.findUnique({ where: { id: was.hostId }, select: { tokenHash: true } }))?.tokenHash;
    return kept && timingSafeEqual(Buffer.from(kept), Buffer.from(sha256(was.token))) ? this.rows.get(was.hostId)! : null;
  }

  /**
   * A host joins, and gets the only copy of its credential. One that was here before, and has
   * the credential it had then (`was`), is the same host: what still runs there is its own.
   */
  async enroll(o: { name: string; os: string; was?: { hostId: string; token: string } | null }): Promise<{ host: HostRow; token: string }> {
    const before = await this.formerly(o.was ?? null);
    const wanted = hostLabel(o.name) || 'host';
    /** The name it gets: the one it asks for, or the first free one after it. */
    const free = async (tx: Pick<PrismaClient, 'host'>) => {
      const taken = await names(tx, before?.id);
      let name = wanted;
      for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${wanted}-${i}`;
      return name;
    };
    const token = `ahr_${randomBytes(32).toString('base64url')}`;
    if (before) return this.inTurn(async () => {
      const name = await this.db.$transaction(async (tx) => {
        const name = await free(tx);
        await tx.host.update({ where: { id: before.id }, data: { name, os: o.os, tokenHash: sha256(token), revokedAt: null, draining: false } });
        return name;
      });
      Object.assign(before, { name, os: o.os, revokedAt: null, draining: false });
      this.hashes.set(before.id, sha256(token));
      return { host: before, token };
    });
    const row: HostRow = { id: randomUUID(), kind: 'runner', name: wanted, os: o.os, createdAt: now(), lastSeenAt: null, revokedAt: null, draining: false, generation: 0, info: null };
    await this.db.$transaction(async (tx) => {
      row.name = await free(tx);
      await tx.host.create({ data: { id: row.id, kind: row.kind, name: row.name, os: row.os, createdAt: row.createdAt, tokenHash: sha256(token) } });
    });
    this.rows.set(row.id, row);
    this.hashes.set(row.id, sha256(token));
    return { host: row, token };
  }

  /** A machine that joined, or why it isn't one. */
  runner(id: string): HostRow {
    const h = this.rows.get(id);
    if (!h || h.revokedAt) throw new HostError(404, 'no such host', 'host_not_found');
    if (h.kind !== 'runner') throw new HostError(400, 'this is the hub itself', 'host_is_hub');
    return h;
  }

  async rename(id: string, name: string): Promise<HostRow> {
    const h = this.runner(id);
    const next = hostLabel(name);
    if (!next) throw new HostError(400, 'name required');
    await this.db.$transaction(async (tx) => {
      if ((await names(tx, id)).has(next.toLowerCase())) throw new HostError(409, `another host is called ${next}`, 'host_name_taken');
      await tx.host.update({ where: { id }, data: { name: next } });
    });
    h.name = next;
    return h;
  }

  async setDraining(id: string, draining: boolean): Promise<HostRow> {
    const h = this.runner(id);
    await this.db.host.update({ where: { id }, data: { draining } });
    h.draining = draining;
    return h;
  }

  /**
   * Its credential stops working at once (only `hashes` lets one in). The row stays: its sessions'
   * history names it, and the credential's hash tells the same machine if you let it join again.
   * Its Briefing rows and sync record go with it, in the same write: revoking is the owner
   * saying that machine is out of the House, and its prompt words go too. Away or draining
   * keeps them; joining again backfills from its retention window.
   */
  async revoke(id: string): Promise<HostRow> {
    const h = this.runner(id);
    // Before anything that can fail. It's still listed until that's written down: a restart would
    // let it in again, so revoking it has to be something you can still do.
    this.hashes.delete(id);
    await this.inTurn(async () => {
      const at = now();
      this.hashes.delete(id);
      await this.db.$transaction(async (tx) => {
        await tx.host.update({ where: { id }, data: { revokedAt: at } });
        await tx.briefingMirror.deleteMany({ where: { hostId: id } });
        await tx.briefingSync.deleteMany({ where: { hostId: id } });
      });
      h.revokedAt = at;
    });
    return h;
  }

  /** It connected: the connection's number, and what it said of itself. Its name here is the hub's to keep. */
  async connected(id: string, info: HostInfo): Promise<number> {
    const h = this.runner(id);
    // Its own, not whatever it is once this is written: another may connect meanwhile.
    const generation = ++h.generation;
    h.info = info;
    h.os = info.os || h.os;
    h.lastSeenAt = now();
    await this.db.host.update({ where: { id }, data: { generation, infoJson: JSON.stringify(info), os: h.os, lastSeenAt: h.lastSeenAt } });
    return generation;
  }

  /**
   * What it says of itself now, on that connection. False when that's what it had said, or when a
   * newer connection has said what it is since: this one's word is older than that.
   */
  async described(id: string, generation: number, info: HostInfo): Promise<boolean> {
    const h = this.runner(id);
    if (h.generation !== generation) return false;
    const infoJson = JSON.stringify(info);
    if (infoJson === JSON.stringify(h.info)) return false;
    h.info = info;
    await this.db.host.update({ where: { id }, data: { infoJson } });
    return true;
  }

  async seen(id: string): Promise<void> {
    const h = this.rows.get(id);
    if (!h) return;
    h.lastSeenAt = now();
    await this.db.host.update({ where: { id }, data: { lastSeenAt: h.lastSeenAt } });
  }
}
