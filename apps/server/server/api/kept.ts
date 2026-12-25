// The unfinished work of sessions that moved, kept for 30 days on the machine each left
// (server/migrate/kept.ts): yours to list, look into and remove, on any machine of the House, and
// never an agent's. Its files are named here and nowhere else: not in the audit, nor in an error.
import type { IncomingMessage } from 'node:http';
import type { End } from '../hosts/move.ts';
import type { HostStore } from '../hosts/store.ts';
import { actorUid, HttpError, send } from '../http.ts';
import type { KeptSaid } from '../migrate/kept.ts';
import { route, type Audit, type Route } from './router.ts';

export type KeptRouteDeps = {
  audit: Audit;
  hosts: HostStore;
  endOf: (hostId: string) => End;
  /** What the session that moved is called, if it's still known. */
  titleOf: (uid: string) => string | null;
};

function yours(req: IncomingMessage) {
  if (actorUid(req)) throw new HttpError(403, 'only you may look at the work kept of sessions that moved, or remove it', 'owner_only');
}

export function keptRoutes({ audit, hosts, endOf, titleOf }: KeptRouteDeps): Route[] {
  const none = () => new HttpError(404, 'nothing by that id is kept there', 'not_found');
  return [
    route('GET', /^\/api\/kept$/, async ({ req, res }) => {
      yours(req);
      const unread: string[] = [];
      const all = await Promise.all(hosts.list().filter((h) => !h.revokedAt).map(async (h) => {
        // One that's off, or from before this, is said to be unread: not to have nothing.
        const kept = await (async () => endOf(h.id).kept!())().catch((): KeptSaid[] => (unread.push(h.name), []));
        return kept.map((k) => ({ ...k, hostId: h.id, host: h.name, title: titleOf(k.uid) }));
      }));
      return send(res, 200, { kept: all.flat().sort((a, b) => b.at - a.at), unread: unread.sort() });
    }),
    route('GET', /^\/api\/kept\/([\w-]{1,40})\/([\w-]{1,40})$/, async ({ req, res, m }) => {
      yours(req);
      const k = await endOf(m[1]).keptOne!(m[2]);
      if (!k) throw none();
      return send(res, 200, { ...k, hostId: m[1], host: hosts.get(m[1])!.name, title: titleOf(k.uid) });
    }),
    route('DELETE', /^\/api\/kept\/([\w-]{1,40})\/([\w-]{1,40})$/, async ({ req, res, m }) => {
      yours(req);
      if (!(await endOf(m[1]).dropKept!(m[2]))) throw none();
      audit(req, 'kept.remove', { host: m[1], id: m[2] });
      return send(res, 200, { ok: true });
    }),
  ];
}
