import type { ExternalLedger } from './ledger.ts';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.ts';
import { claimedName, claimedIcon, senderNameKey } from '../names.ts';
import { claimedType } from '../avatars.ts';
import { DomainError } from '../errors.ts';
import { agentBytes, digest, registrationBytes, verifies, type AgentRequest, type Registration } from './signing.ts';

type Target = { uid: string; title: string; agent: string; spaceId: string; canMessage: boolean };
type Deps = {
  db: PrismaClient;
  enabled: () => boolean;
  host: () => string | null;
  now: () => number;
  sessions: () => Iterable<readonly [string, string | null | undefined]>;
  spaces: () => Promise<string[]>;
  spaceRows?: () => Promise<{ id: string; name: string }[]>;
  claimedSenders?: () => boolean;
  /** When the legacy claimed-sender default flips off, or null where the owner set it either way. */
  claimedFlipAt?: () => number | null;
  targets: () => Promise<Target[]>;
};

/**
 * Legacy claimed senders (a name said, never checked) are open by default only until
 * this day: 1 March 2027, UTC. `AH_CLAIMED_SENDERS=0` closes them now, `=1` keeps
 * them open past it. The date is the migration window registration was built for,
 * and the approval card says it while it stands (list() below).
 */
export const CLAIMED_SENDERS_FLIP_AT = 1803859200;

export function claimedSendersOpen(value: string | undefined, now: number): boolean {
  if (value === '0') return false;
  if (value === '1') return true;
  return now < CLAIMED_SENDERS_FLIP_AT;
}

/** Join requests one source may leave waiting, and how long one waits. */
export const PENDING_PER_SOURCE = 2;
export const PENDING_TOTAL = 5;
export const REQUEST_TTL = 4 * 3600;
/** The grant row that lets an agent into every Space, including ones made later. It is
 * never a real Space id (those are `sp-…`, and '' is no Space), and clients say it as
 * `allSpaces`, never as this sentinel. */
export const ALL_SPACES = '*';
type Tx = Prisma.TransactionClient;
type Challenge = { expires: number; host: string; source: string; hash: string | null };

const refused = () => new DomainError(401, 'agent credentials not accepted', 'agent_unauthorized');
const stale = () => new DomainError(409, 'that registration has changed', 'external_changed');
const reserved = () => new DomainError(409, 'that name belongs to an outside agent. Sign with its registered key.', 'name_registered');
const invalid = () => new DomainError(400, 'invalid registration', 'invalid_registration');
const secret = () => randomBytes(32).toString('base64url');
const spaceIds = (ids: unknown): string[] => {
  if (!Array.isArray(ids) || ids.length > 256 || ids.some(id => typeof id !== 'string' || id.length > 80) || new Set(ids).size !== ids.length) throw invalid();
  return ids;
};

export class ExternalRegistry {
  private readonly d: Deps;
  private spaceEpoch = 0;
  private readonly challenges = new Map<string, Challenge>();
  private readonly seen = new Map<string, number>();
  private readonly reads = new Map<string, number[]>();
  private readonly writes = new Map<string, number[]>();
  constructor(deps: Deps) { this.d = deps; }

  enabled() { return this.d.enabled(); }

  private host() {
    const host = this.d.host();
    if (!host || !this.enabled()) throw refused();
    return host;
  }

  private audit(tx: Tx, actorId: string, event: string, agentId?: string, spaceId?: string, actorKind = 'device', revision?: number) {
    return tx.externalAudit.create({ data: { id: randomUUID(), at: this.d.now(), actorId, actorKind, event, agentId, spaceId, decision: event, revision } });
  }

  async allowClaim(name?: string) {
    if (this.d.claimedSenders && !this.d.claimedSenders())
      throw new DomainError(403, 'outside senders must register and be approved before they can send', 'agent_unregistered');
    if (name && await this.d.db.externalAgent.findFirst({ where: { nameKey: senderNameKey(name) }, select: { id: true } })) throw reserved();
  }

  async code(device: string) {
    this.host();
    const code = 'xac_' + secret();
    const expiresAt = this.d.now() + 600;
    await this.d.db.$transaction(async tx => {
      await tx.externalCode.deleteMany({ where: { expiresAt: { lte: this.d.now() } } });
      await tx.externalCode.create({ data: { hash: digest(code), expiresAt } });
      await this.audit(tx, device, 'code');
    });
    return { code, expiresAt };
  }

  // The invitation is consumed only when a proved request commits. The short-lived
  // challenge belongs to the credential that asked and dies on the first proof attempt.
  async challenge(token: string | null, code?: string) {
    const hostId = this.host();
    const now = this.d.now();
    if (!!token === (code !== undefined)) throw refused();
    const hash = code ? digest(code) : null;
    if (!token && (!hash || !await this.d.db.externalCode.count({ where: { hash, expiresAt: { gt: now } } }))) throw refused();
    for (const [id, ch] of this.challenges) if (ch.expires <= now) this.challenges.delete(id);
    if (this.challenges.size >= 128) throw new DomainError(429, 'too many challenges', 'agent_limit');
    const challenge = secret();
    this.challenges.set(challenge, { host: hostId, source: token ? 'token:' + digest(token) : 'code', hash, expires: now + 120 });
    return { hostId, challenge };
  }

  private name(name: unknown) {
    const clean = claimedName(name, this.d.sessions());
    if (!senderNameKey(clean) || clean !== name) throw invalid();
    return clean;
  }

  async request(body: Record<string, unknown>, token: string | null, code?: string) {
    const host = this.host();
    const { challenge, publicKey, signature, about = '', type = '', icon = '' } = body;
    if (typeof challenge !== 'string' || typeof publicKey !== 'string' || typeof signature !== 'string') throw refused();
    const ch = this.challenges.get(challenge);
    this.challenges.delete(challenge);
    if (!ch || ch.host !== host || ch.expires <= this.d.now() || ch.source !== (token ? 'token:' + digest(token) : 'code') ||
        ch.hash !== (code ? digest(code) : null) || !!token === (code !== undefined)) throw refused();
    if (typeof about !== 'string' || about.length > 1000 || typeof type !== 'string' || typeof icon !== 'string') throw invalid();
    const p: Registration = { publicKey, name: this.name(body.name), type: type ? claimedType(type) : '',
      icon: icon ? claimedIcon(icon) : '', about, spaceIds: spaceIds(body.spaceIds) };
    if (!verifies(publicKey, signature, registrationBytes(host, challenge, p))) throw refused();
    const fingerprint = digest(Buffer.from(publicKey, 'base64url'));
    return this.d.db.$transaction(async tx => {
      const now = this.d.now();
      if (ch.expires <= now) throw refused();
      if (ch.hash && !(await tx.externalCode.deleteMany({ where: { hash: ch.hash, expiresAt: { gt: now } } })).count) throw refused();
      await this.expire(tx);
      // One token must not fill Needs you and lock every other join out: a source
      // leaves at most PENDING_PER_SOURCE waiting, the host PENDING_TOTAL, and a
      // request waits hours, not a day, before it lapses on its own.
      const sourceKey = ch.source === 'code' ? 'code:' + ch.hash : ch.source;
      if (await tx.externalRequest.count({ where: { state: 'pending', sourceKey } }) >= PENDING_PER_SOURCE)
        throw new DomainError(429, 'requests from this source are already waiting', 'agent_limit');
      if (await tx.externalRequest.count({ where: { state: 'pending' } }) >= PENDING_TOTAL) throw new DomainError(429, 'five requests are already waiting', 'agent_limit');
      if (await tx.externalRequest.findFirst({ where: { publicKey, state: { not: 'expired' } } }) ||
          await tx.externalKey.findUnique({ where: { publicKey } })) throw stale();
      const holders = await tx.externalAgent.findMany({ where: { nameKey: senderNameKey(p.name) } });
      if (holders.some(a => a.state !== 'revoked' || a.name !== p.name)) throw reserved();
      // A revoked name asked for again is a new agent, never the old one back: a
      // fresh id, so the old key's threads, inbox and history stay the old agent's
      // and the new key inherits none of them. The card says it was revoked.
      const ids = { id: 'xr-' + randomUUID(), agentId: 'xa-' + randomUUID(), keyId: 'xk-' + randomUUID() };
      await tx.externalRequest.create({ data: { ...ids, name: p.name, avatarType: p.type || null, icon: p.icon || null, about: about || null,
        publicKey, fingerprint, askedSpaceIdsJson: JSON.stringify(p.spaceIds), source: ch.source === 'code' ? 'a one-time code' : 'a local token',
        sourceKey, wasRevoked: holders.length > 0, state: 'pending', expiresAt: now + REQUEST_TTL, createdAt: now } });
      await this.audit(tx, ch.source === 'code' ? 'code' : 'token', 'request', ids.agentId, undefined, 'registration');
      return ids;
    });
  }

  private async expire(tx: Tx) {
    await tx.externalRequest.updateMany({ where: { state: 'pending', expiresAt: { lte: this.d.now() } }, data: { state: 'expired' } });
  }

  async list() {
    this.host();
    return this.d.db.$transaction(async tx => {
      const requests = await tx.externalRequest.findMany({ where: { state: 'pending', expiresAt: { gt: this.d.now() } }, omit: { publicKey: true, sourceKey: true } });
      const agents = await tx.externalAgent.findMany();
      const grants = await tx.externalGrant.findMany({ where: { revokedAt: null } });
      const keys = await tx.externalKey.findMany({ orderBy: [{ createdAt: 'asc' }, { revokedAt: 'desc' }] });
      const fingerprints = new Map(keys.map(k => [k.agentId, digest(Buffer.from(k.publicKey, 'base64url'))]));
      const spaces = this.d.spaceRows ? await this.d.spaceRows() : (await this.d.spaces()).map(id => ({ id, name: id }));
      return {
        pending: requests.map(({ askedSpaceIdsJson, ...r }) => ({ ...r, spaceIds: JSON.parse(askedSpaceIdsJson),
          permissions: ['message sessions in the Spaces you choose', 'receive replies'] })),
        agents: agents.map(a => { const mine = grants.filter(g => g.agentId === a.id).map(g => g.spaceId);
          return { ...a, fingerprint: fingerprints.get(a.id), spaceIds: mine.filter(id => id !== ALL_SPACES), allSpaces: mine.includes(ALL_SPACES) }; }),
        spaces,
        // The legacy door's state, for the card and the agent page to say plainly:
        // open or closed here, and the day the default flips where nobody set it.
        claimed: { open: this.d.claimedSenders ? this.d.claimedSenders() : true, flipAt: this.d.claimedFlipAt ? this.d.claimedFlipAt() : null },
      };
    });
  }

  private async validate(input: unknown) {
    const epoch = this.spaceEpoch;
    // Approving/editing says { spaceIds, allSpaces }; a bare list is the older shape.
    // Anything else, an unknown key, or a non-boolean allSpaces is refused whole: a
    // grant this wide is never taken from a shape nobody meant.
    let ids: unknown = input;
    let allSpaces = false;
    if (!Array.isArray(input)) {
      if (!input || typeof input !== 'object') throw invalid();
      const body = input as Record<string, unknown>;
      if (Object.keys(body).some(k => !['spaceIds', 'allSpaces'].includes(k))) throw invalid();
      if (body.allSpaces !== undefined && typeof body.allSpaces !== 'boolean') throw invalid();
      ids = body.spaceIds ?? [];
      allSpaces = body.allSpaces === true;
    }
    const chosen = spaceIds(ids);
    if (chosen.includes(ALL_SPACES)) throw invalid();
    const current = await this.d.spaces();
    if (chosen.some(id => id !== '' && current.filter(s => s === id).length !== 1)) throw invalid();
    // All Spaces stands alone: the individual ticks it covers are not kept as rows,
    // so taking it back in Settings really takes every Space back.
    return { requested: allSpaces ? [ALL_SPACES] : chosen, spaceIds: allSpaces ? [] : chosen, allSpaces, epoch };
  }

  private async setGrants(tx: Tx, agentId: string, device: string, ids: string[]) {
    const now = this.d.now();
    const old = await tx.externalGrant.findMany({ where: { agentId, revokedAt: null } });
    for (const row of old) if (!ids.includes(row.spaceId)) await this.endGrant(tx, row, device);
    for (const spaceId of ids) {
      if (old.some(g => g.spaceId === spaceId)) continue;
      const grant = { grantedBy: device, grantedAt: now, revokedAt: null };
      const revision = 1 + (await tx.externalGrant.count({ where: { agentId, spaceId } }));
      const row = await tx.externalGrant.create({
        data: { ...grant, id: 'xg-' + randomUUID(), agentId, spaceId, revision },
      });
      await this.audit(tx, device, 'grant', agentId, spaceId, 'device', row.revision);
    }
  }

  private async endGrant(tx: Tx, { id, agentId, spaceId }: { id: string; agentId: string; spaceId: string }, device?: string) {
    const row = await tx.externalGrant.update({ where: { id },
      data: { revokedAt: this.d.now() } });
    await tx.externalMessage.updateMany({ where: { grantId: id, state: 'queued' }, data: { state: 'refused', reason: 'grant_ended' } });
    await this.audit(tx, device ?? 'spaces', 'ungrant', agentId, spaceId, device ? 'device' : 'host', row.revision);
  }

  async forgetSpace(spaceId: string) {
    if (spaceId === ALL_SPACES) return;
    this.spaceEpoch++;
    await this.d.db.$transaction(async tx => {
      for (const row of await tx.externalGrant.findMany({ where: { spaceId, revokedAt: null } })) await this.endGrant(tx, row);
    });
  }

  async decide(id: string, device: string, grant: unknown) {
    this.host();
    const ids = grant === null ? null : await this.validate(grant);
    return this.d.db.$transaction(async tx => {
      const now = this.d.now();
      const r = await tx.externalRequest.findUnique({ where: { id } });
      if (!r || r.state !== 'pending' || r.expiresAt <= now) throw stale();
      const state = ids ? 'approved' : 'denied';
      if (ids) {
        if (ids.epoch !== this.spaceEpoch) throw stale();
        const nameKey = senderNameKey(this.name(r.name));
        const holders = await tx.externalAgent.findMany({ where: { nameKey } });
        if (holders.some(a => a.id === r.agentId || a.state !== 'revoked' || a.name !== r.name)) throw reserved();
        const profile = { avatarType: r.avatarType, icon: r.icon, about: r.about,
          state: 'active', approvedByDevice: device, approvedAt: now, revokedAt: null };
        await tx.externalAgent.create({ data: { ...profile, id: r.agentId, name: r.name, nameKey, createdAt: now } });
        await tx.externalKey.create({ data: { id: r.keyId, agentId: r.agentId, alg: 'ed25519', publicKey: r.publicKey, createdAt: now } });
        await this.setGrants(tx, r.agentId, device, ids.requested);
      }
      await tx.externalRequest.update({ where: { id }, data: { state, decidedBy: device, decidedAt: now } });
      await this.audit(tx, device, state, r.agentId);
      return { agentId: r.agentId, state };
    });
  }

  async grants(agentId: string, device: string, grant: unknown) {
    this.host();
    const ids = await this.validate(grant);
    return this.d.db.$transaction(async tx => {
      const a = await tx.externalAgent.findUnique({ where: { id: agentId } });
      if (!a || a.state === 'revoked' || ids.epoch !== this.spaceEpoch) throw stale();
      await this.setGrants(tx, agentId, device, ids.requested);
      return { spaceIds: ids.spaceIds, allSpaces: ids.allSpaces };
    });
  }

  async change(agentId: string, device: string, action: string) {
    this.host();
    const state = action === 'pause' ? 'paused' : action === 'resume' ? 'active' : action === 'revoke' ? 'revoked' : null;
    if (!state) throw invalid();
    return this.d.db.$transaction(async tx => {
      const a = await tx.externalAgent.findUnique({ where: { id: agentId } });
      if (!a || a.state === 'revoked' || a.state === state) throw stale();
      const revokedAt = state === 'revoked' ? this.d.now() : null;
      await tx.externalAgent.update({ where: { id: agentId }, data: { state, revokedAt } });
      if (state !== 'active') await tx.externalMessage.updateMany({ where: { agentId, state: 'queued' }, data: { state: 'refused', reason: state } });
      if (state === 'revoked') {
        await tx.externalKey.updateMany({ where: { agentId, revokedAt: null }, data: { revokedAt } });
        await this.setGrants(tx, agentId, device, []);
      }
      await this.audit(tx, device, action, agentId);
      return { state };
    });
  }

  async dispatch(r: AgentRequest, body: Buffer, ledger: ExternalLedger, signal?: AbortSignal) {
    const write = r.method === 'POST' && r.path === '/api/agent/v1/messages';
    const receipt = /^\/api\/agent\/v1\/messages\/(xm-[\w-]{1,40})$/.exec(r.path);
    const poll = /^\/api\/agent\/v1\/inbox(?:\?after=(\d{1,15})(?:&wait=(\d{1,2}))?)?$/.exec(r.path);
    if (!write && !receipt && !poll) return this.read(r, body);
    if (!write && (r.method !== 'GET' || body.length)) throw refused();
    await this.verify(r, body, null, write);
    if (write) return ledger.sendExternal(r, body);
    if (receipt) return ledger.status(r, receipt[1]);
    return ledger.inbox(r, Number(poll?.[1] ?? 0), Number(poll?.[2] ?? 0), signal);
  }

  private async verify(r: AgentRequest, body: Buffer, status: RegExpExecArray | null, write: boolean) {
    const host = this.host();
    const { agentId, keyId, requestId, at } = r;
    if (!/^xa-[\w-]{1,40}$/.test(agentId) || !/^xk-[\w-]{1,40}$/.test(keyId) || !/^[\w-]{1,80}$/.test(requestId) ||
        !Number.isSafeInteger(at)) throw refused();
    const registration = status ? await this.d.db.externalRequest.findFirst({ where: { id: status[1], agentId, keyId } }) : null;
    const key = status ? null : await this.d.db.externalKey.findFirst({ where: { id: keyId, agentId, revokedAt: null, alg: 'ed25519' } });
    const publicKey = registration?.publicKey ?? key?.publicKey;
    if (!publicKey || !verifies(publicKey, r.signature, agentBytes(host, r, body))) throw refused();
    const now = this.d.now();
    if (Math.abs(now - at) > 300) throw new DomainError(401, 'check the clock', 'agent_clock', { serverTime: now });
    // POST retries use the client ID in the ledger (bounded there), so no nonce
    // here: an exact replay answers the first receipt and queues nothing twice.
    // Attempts still count, replays and refused targets included, or a signed
    // agent could hammer the ledger at whatever rate it liked.
    if (write) {
      const recent = (this.writes.get(agentId) ?? []).filter(t => t > now - 60);
      if (recent.length >= 60) throw new DomainError(429, 'try again later', 'agent_limit');
      this.writes.set(agentId, [...recent, now]);
      return null;
    }
    const nonce = agentId + '/' + requestId;
    for (const [id, until] of this.seen) if (until < now) this.seen.delete(id);
    if (this.seen.has(nonce)) throw refused();
    const recent = (this.reads.get(agentId) ?? []).filter(t => t > now - 60);
    if (recent.length >= 20 || this.seen.size >= 10000) throw new DomainError(429, 'try again later', 'agent_limit');
    this.reads.set(agentId, [...recent, now]);
    this.seen.set(nonce, at + 300);
    return registration;
  }

  async read(r: AgentRequest, body: Buffer) {
    const { agentId, keyId } = r;
    const status = /^\/api\/agent\/v1\/register\/(xr-[\w-]{1,40})\/status$/.exec(r.path);
    if (body.length || r.method !== 'GET' || (!status && !['/api/agent/v1/me', '/api/agent/v1/targets'].includes(r.path))) throw refused();
    const registration = await this.verify(r, body, status, false);
    const now = this.d.now();
    if (registration) {
      if (registration.state === 'approved' && !await this.d.db.externalKey.count({ where: { id: keyId, agentId, revokedAt: null } })) throw refused();
      return { state: registration.state === 'pending' && registration.expiresAt <= now ? 'expired' : registration.state };
    }
    const targets = r.path === '/api/agent/v1/targets' ? await this.d.targets() : null;
    return this.d.db.$transaction(async tx => {
      const a = await tx.externalAgent.findUnique({ where: { id: agentId } });
      if (a?.state !== 'active' || !await tx.externalKey.count({ where: { id: keyId, agentId, revokedAt: null } })) throw refused();
      const grants = await tx.externalGrant.findMany({ where: { agentId, revokedAt: null } });
      const allowed = new Set(grants.map(g => g.spaceId));
      const allSpaces = allowed.has(ALL_SPACES);
      await tx.externalAgent.update({ where: { id: agentId }, data: { lastSeenAt: now } });
      if (!targets) return { agentId, keyId, name: a.name, type: a.avatarType, icon: a.icon, spaceIds: [...allowed].filter(id => id !== ALL_SPACES), allSpaces };
      return { targets: targets.filter(t => allSpaces || allowed.has(t.spaceId)).map(({ uid, title, agent, canMessage }) => ({ uid, title, agent, canMessage })) };
    });
  }
}
