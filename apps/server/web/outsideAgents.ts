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
  /** This name was an agent here before, and was revoked: approving starts a new agent. */
  wasRevoked?: boolean;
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
  /** Let into every Space, including ones made later. */
  allSpaces: boolean;
};

/** The legacy claimed-sender door: open or closed here, and when its default flips. */
export type ClaimedState = { open: boolean; flipAt?: number };

export type OutsideAgents = { pending: OutsideRequest[]; agents: OutsideAgent[]; spaces: OutsideSpace[]; claimed?: ClaimedState };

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
      wasRevoked: r.wasRevoked === true,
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
      spaceIds: strs(r.spaceIds ?? rows(r.grants).map((g) => g.spaceId)).filter((id) => id !== '*'),
      allSpaces: r.allSpaces === true || strs(r.spaceIds).includes('*'),
    }));
  const spaces = rows(b.spaces)
    .filter((r) => str(r.id) && str(r.name))
    .map((r) => ({ id: r.id as string, name: r.name as string }));
  const c = (b.claimed && typeof b.claimed === 'object' ? b.claimed : null) as Record<string, unknown> | null;
  const claimed = c && typeof c.open === 'boolean' ? { open: c.open, flipAt: num(c.flipAt) } : undefined;
  return { pending, agents, spaces, claimed };
}

/** The legacy door in words, for the card and the agent page. Null where the host doesn't say. */
export const claimedWords = (claimed: ClaimedState | undefined): string | null => {
  if (!claimed) return null;
  if (!claimed.open) return 'Claimed senders are closed on this host: a sender nobody can name writes nothing here. Registered agents, your sessions and you still can.';
  const until = claimed.flipAt ? ` until ${new Date(claimed.flipAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}` : '';
  return `Claimed senders are still open on this host${until}: a name said with the host token is taken at its word. Registering replaces that with a key you approve.`;
};

/** The host's picture for an approved type, the same catalog a claimed sender's stands from. */
export const outsideAvatar = (type: string | undefined, base = ''): string | null =>
  type && /^[\w-]+$/.test(type) ? `${base}/api/avatars/v1/${type}-idle.png` : null;

/** Approving sends exactly the Spaces ticked, and no others: none ticked is a plain yes.
 * All spaces (including future) is its own word, never a Space id a client invents. */
export const approveBody = (spaceIds: Iterable<string>, allSpaces = false): { spaceIds: string[]; allSpaces: boolean } => ({
  spaceIds: allSpaces ? [] : [...new Set(spaceIds)],
  allSpaces,
});

/** Where an agent is let in, in words: all/future first, else the Space names it holds. */
export const letInto = (agent: Pick<OutsideAgent, 'spaceIds' | 'allSpaces'>, spaces: OutsideSpace[]): string => {
  if (agent.allSpaces) return 'All spaces (including future)';
  const names = agent.spaceIds.filter(Boolean).map((id) => spaces.find((s) => s.id === id)?.name ?? id);
  return names.join(', ') || 'no Space';
};

export const grantsPath = (id: string): string => `/api/external/agents/${encodeURIComponent(id)}/grants`;
export const changePath = (id: string, action: 'pause' | 'resume' | 'revoke'): string =>
  `/api/external/agents/${encodeURIComponent(id)}/${action}`;
export const codePath = '/api/external/codes';

/** The registrations waiting on you, or null where none waits: what the Inbox asks once. */
export const pendingOutside = async (base: string): Promise<OutsideAgents | null> => {
  const data = readOutsideAgents(await request<unknown>('GET', `${base}/api/external/agents`));
  return data.pending.length ? data : null;
};

export const approvePath = (id: string): string => `/api/external/requests/${encodeURIComponent(id)}/approve`;
export const denyPath = (id: string): string => `/api/external/requests/${encodeURIComponent(id)}/deny`;
