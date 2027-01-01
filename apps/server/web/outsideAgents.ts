// Registered outside agents, as the owner API says them: the shapes, how an answer is
// read, what approving sends, and the Inbox's one ask. Nothing here is fetched until a
// name is opened or the Inbox asks (outsideAgent.tsx), so none of it rides in the page's
// first load beyond these few words.
import { request } from './api.ts';

/** One Space an agent may be let into, as the approval card ticks it. */
export type OutsideSpace = { id: string; name: string };

/** A registration asking to be let in: who it says it is, and what it asked for. */
export type OutsideRequest = {
  id: string;
  name: string;
  avatarType?: string;
  icon?: string;
  about?: string;
  fingerprint?: string;
  source?: string;
  /** The Spaces it asked for, by id: marked on the card, never pre-ticked. */
  askedSpaceIds: string[];
  permissions: string[];
  expiresAt?: number;
};

/** An agent the owner already decided on. */
export type OutsideAgent = {
  id: string;
  name: string;
  avatarType?: string;
  icon?: string;
  about?: string;
  state: 'active' | 'paused' | 'revoked' | string;
  fingerprint?: string;
  lastSeenAt?: number;
  /** The Spaces it's let into, by id ('' is no Space). */
  spaceIds: string[];
};

export type OutsideAgents = { pending: OutsideRequest[]; agents: OutsideAgent[]; spaces: OutsideSpace[] };

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
// The host says epoch seconds; the card draws a Date, so milliseconds here.
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? (v < 1e12 ? v * 1000 : v)
    : typeof v === 'string' && Number.isFinite(Date.parse(v)) ? Date.parse(v) : undefined;
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const rows = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];

/**
 * GET /api/external/agents, read defensively: a row missing its id or name is no row at all rather than a
 * card nobody can decide on. Grants may come as ids or as rows naming their Space.
 */
export function readOutsideAgents(body: unknown): OutsideAgents {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const pending = rows(b.pending ?? b.requests)
    .filter((r) => str(r.id) && str(r.name))
    .map((r) => ({
      id: r.id as string,
      name: r.name as string,
      avatarType: str(r.avatarType ?? r.type),
      icon: str(r.icon),
      about: str(r.about),
      fingerprint: str(r.fingerprint),
      source: str(r.source),
      askedSpaceIds: strs(r.askedSpaceIds ?? r.spaceIds),
      permissions: strs(r.permissions ?? r.requestedPermissions),
      expiresAt: num(r.expiresAt),
    }));
  const agents = rows(b.agents ?? b.approved)
    .filter((r) => str(r.id) && str(r.name))
    .map((r) => ({
      id: r.id as string,
      name: r.name as string,
      avatarType: str(r.avatarType ?? r.type),
      icon: str(r.icon),
      about: str(r.about),
      state: str(r.state) ?? 'active',
      fingerprint: str(r.fingerprint),
      lastSeenAt: num(r.lastSeenAt),
      spaceIds: strs(r.spaceIds ?? rows(r.grants).map((g) => g.spaceId)),
    }));
  const spaces = rows(b.spaces)
    .filter((r) => str(r.id) && str(r.name))
    .map((r) => ({ id: r.id as string, name: r.name as string }));
  return { pending, agents, spaces };
}

/** The host's picture for an approved type, the same catalog a claimed sender's stands from. */
export const outsideAvatar = (type: string | undefined, base = ''): string | null =>
  type && /^[\w-]+$/.test(type) ? `${base}/api/avatars/v1/${type}-idle.png` : null;

/** Approving sends exactly the Spaces ticked, and no others: none ticked is a plain yes. */
export const approveBody = (spaceIds: Iterable<string>): { spaceIds: string[] } => ({ spaceIds: [...new Set(spaceIds)] });

/** The registrations waiting on you, or null where none waits: what the Inbox asks once. */
export const pendingOutside = async (base: string): Promise<OutsideAgents | null> => {
  const data = readOutsideAgents(await request<unknown>('GET', `${base}/api/external/agents`));
  return data.pending.length ? data : null;
};

export const approvePath = (id: string): string => `/api/external/requests/${encodeURIComponent(id)}/approve`;
export const denyPath = (id: string): string => `/api/external/requests/${encodeURIComponent(id)}/deny`;
