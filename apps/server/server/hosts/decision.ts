// On a joined host: that the request being answered comes from its hub, which has already
// decided who may (supervision is the hub's; the asking session isn't known here). Set around
// the request by main.ts, read by Core.assertControl. The guardrails on answering a prompt
// (server/agentgate.ts) still run here, against the prompt on this host's screen.
import { AsyncLocalStorage } from 'node:async_hooks';
import { hostName } from '../host.ts';
import { houseRole, onlyYou, type HouseRole } from '../supervision.ts';
import type { Decided } from './operations.ts';

export const decision = new AsyncLocalStorage<Decided>();

/**
 * Why it's refused, and where it's done: here, by this machine's name (seen through another's page, as a
 * linked peer's is, that page's sign-in isn't one here); on a joined host, wherever you're signed in to the House.
 */
export const yoursOnly = (what: string): string => onlyYou(what, decision.getStore() ? null : hostName());

/** The session a request makes, when it's from this host's hub: named there, with what the hub says it is. */
export function namedByHub(body: Record<string, unknown>): { uid?: string; house?: HouseRole } {
  if (!decision.getStore() || typeof body.uid !== 'string' || !/^[\w-]{1,40}$/.test(body.uid)) return {};
  const house = houseRole(body.house);
  return { uid: body.uid, ...(house ? { house } : {}) };
}
