// The hosts of this House (server/hosts, docs/spec/20-one-house.md): listing them, pairing a
// new one, renaming, draining, testing and revoking. Yours to do, never an agent's. A host
// joins with its code at /api/auth/host/join (api/auth.ts), the one public step.
import type { Auth } from '../auth.ts';
import type { Elsewhere } from '../hosts/elsewhere.ts';
import type { Commits } from '../hosts/commits.ts';
import { driftOf, summaryOf } from '../hosts/drift.ts';
import type { HostLinks } from '../hosts/hub.ts';
import type { HostPreset } from '../hosts/offers.ts';
import type { Places } from '../hosts/places.ts';
import type { HostStore } from '../hosts/store.ts';
import { actorUid, HttpError, readJson, send, str } from '../http.ts';
import type { IncomingMessage } from 'node:http';
import { personOrHere } from './auth.ts';
import { route, type Audit, type Route } from './router.ts';

export type HostsRouteDeps = {
  audit: Audit;
  auth: Auth;
  hosts: HostStore;
  hostLinks: HostLinks;
  elsewhere: Elsewhere;
  places: Places;
  /** Whether this ah is itself a host of another House. */
  joinedElsewhere: boolean;
  /** Which commit of ah comes first. */
  commits: Commits;
  /** What this ah runs and can start, as a joined host says it of itself. */
  ours: () => Promise<{ commit: string | null; features: Record<string, number>; presets: HostPreset[] }>;
};

function yours(req: IncomingMessage) {
  if (actorUid(req)) throw new HttpError(403, 'only you may manage hosts, not a session', 'upward_control_denied');
}

export function hostsRoutes({ audit, auth, hosts, hostLinks, elsewhere, places, joinedElsewhere, commits, ours }: HostsRouteDeps): Route[] {
  const full = (id: string) => {
    const h = hosts.get(id)!;
    return { ...hostLinks.view(h), createdAt: h.createdAt, version: h.info?.version ?? null, features: h.info?.features ?? {}, agents: h.info?.agents ?? [], roots: h.info?.roots ?? [] };
  };
  return [
    route('GET', /^\/api\/hosts$/, async ({ res }) => {
      const all = hosts.list();
      const here = all.some((h) => h.kind === 'runner') ? await ours() : null;
      const version = here?.commit?.slice(0, 8) ?? null;
      const rows = await Promise.all(all.map(async (h) => {
        const row = full(h.id);
        if (!here || h.kind !== 'runner') return row;
        const commit = h.info?.commit ?? h.info?.version;
        const attention = h.info ? driftOf({ ...h.info, name: h.name }, { ...here, version }, await commits.order(commit, here.commit)) : [];
        return { ...row, attention };
      }));
      const joined = rows.flatMap((r) => ('attention' in r ? [{ name: r.name, online: r.online, problem: r.problem, unknown: !hosts.get(r.id)?.info, attention: r.attention }] : []));
      return send(res, 200, { hosts: rows, summary: summaryOf(joined) });
    }),
    // Where you last started a session on this project, and its folder on each host.
    route('GET', /^\/api\/hosts\/last$/, async ({ res, url }) => send(res, 200, await places.of((url.searchParams.get('cwd') ?? '').slice(0, 1024), hosts.list().find((h) => h.kind === 'local')!.id, (id) => !!hosts.get(id) && !hosts.get(id)!.revokedAt))),
    // A joined host's folders, for the new-session form; this one's own are at /api/dir and the rest.
    route('GET', /^\/api\/hosts\/([\w-]{1,40})\/(projects|dir|list|complete)$/, async ({ req, res, url, m }) => {
      yours(req);
      const h = hosts.runner(m[1]);
      if (hostLinks.online(h.id) && hostLinks.protocol(h.id) < 2) throw new HttpError(501, `${h.name} runs an older ah that can't list its folders: type the path`, 'unsupported_on_host');
      const out = await hostLinks.call(h.id, 'look', { what: m[2], query: url.searchParams.toString() });
      return send(res, out.status, out.body);
    }),
    route('POST', /^\/api\/hosts\/pair$/, ({ req, res, caller }) => {
      yours(req);
      personOrHere(req, 'let a computer join');
      if (joinedElsewhere) throw new HttpError(409, 'this machine is a host of another House: pair with its hub', 'host_not_hub');
      const code = auth.issueHostCode(caller.kind === 'session' ? `device ${caller.session.label}` : 'host CLI');
      audit(req, 'host.pair');
      return send(res, 200, { code, ttlMinutes: 10 });
    }),
    route('PATCH', /^\/api\/hosts\/([\w-]{1,40})$/, async ({ req, res, m }) => {
      yours(req);
      hosts.runner(m[1]);
      const body = await readJson(req);
      if (body.draining !== undefined && typeof body.draining !== 'boolean') throw new HttpError(400, 'draining must be a boolean');
      if (body.name !== undefined) await hosts.rename(m[1], str(body.name, 'name', 64));
      if (body.draining !== undefined) await hosts.setDraining(m[1], body.draining);
      audit(req, 'host.change', { host: m[1], ...(body.name !== undefined ? { name: hosts.get(m[1])?.name } : {}), ...(body.draining !== undefined ? { draining: body.draining } : {}) });
      hostLinks.changed();
      return send(res, 200, full(m[1]));
    }),
    // Is it there, and how long does it take to say so?
    route('POST', /^\/api\/hosts\/([\w-]{1,40})\/test$/, async ({ req, res, m }) => {
      yours(req);
      const h = hosts.get(m[1]);
      if (!h || h.revokedAt) throw new HttpError(404, 'no such host', 'host_not_found');
      const t0 = performance.now();
      if (h.kind === 'runner') await hostLinks.call(h.id, 'ping', {}, 5000);
      audit(req, 'host.test', { host: h.id });
      return send(res, 200, { ok: true, ms: Math.round(performance.now() - t0) });
    }),
    route('DELETE', /^\/api\/hosts\/([\w-]{1,40})$/, async ({ req, res, m }) => {
      yours(req);
      const revoked = hosts.revoke(m[1]);
      // Now, not once it's written down: that can be slow, or fail.
      hostLinks.drop(m[1]);
      const h = await revoked;
      elsewhere.letGo(h.id);
      audit(req, 'host.revoke', { host: h.id, name: h.name });
      hostLinks.changed();
      // Its credential is gone; what runs there wasn't, and can't be, stopped from here.
      return send(res, 200, { ok: true, processesStopped: false });
    }),
  ];
}
