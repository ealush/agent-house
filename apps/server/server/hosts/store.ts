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

  /** A new host, with the only copy of its credential. */
  async enroll(o: { name: string; os: string }): Promise<{ host: HostRow; token: string }> {
    const wanted = hostLabel(o.name) || 'host';
    const token = `ahr_${randomBytes(32).toString('base64url')}`;
    const row: HostRow = { id: randomUUID(), kind: 'runner', name: wanted, os: o.os, createdAt: now(), lastSeenAt: null, revokedAt: null, draining: false, generation: 0, info: null };
    await this.db.$transaction(async (tx) => {
      const taken = await names(tx);
      for (let i = 2; taken.has(row.name.toLowerCase()); i++) row.name = `${wanted}-${i}`;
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

  /** Its credential stops working at once. The row stays: its sessions' history names it. */
  async revoke(id: string): Promise<HostRow> {
    const h = this.runner(id);
    // Before anything that can fail. It's still listed until that's written down: a restart would
    // let it in again, so revoking it has to be something you can still do.
    this.hashes.delete(id);
    const at = now();
    await this.db.host.update({ where: { id }, data: { revokedAt: at, tokenHash: null } });
    h.revokedAt = at;
    return h;
  }

  /** It connected: the connection's number, and what it said of itself. Its name here is the hub's to keep. */
  async connected(id: string, info: HostInfo): Promise<number> {
    const h = this.runner(id);
    h.generation++;
    h.info = info;
    h.os = info.os || h.os;
    h.lastSeenAt = now();
    await this.db.host.update({ where: { id }, data: { generation: h.generation, infoJson: JSON.stringify(info), os: h.os, lastSeenAt: h.lastSeenAt } });
    return h.generation;
  }

  async seen(id: string): Promise<void> {
    const h = this.rows.get(id);
    if (!h) return;
    h.lastSeenAt = now();
    await this.db.host.update({ where: { id }, data: { lastSeenAt: h.lastSeenAt } });
  }
}
