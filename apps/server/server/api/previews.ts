// A session's dev server shown in ah (preview.ts): which ports it listens on, and
// publishing one behind ah's own sign-in.
import { HttpError, readJson, send } from '../http.ts';
import type { Listener } from '../procs.ts';
import type { Core } from '../core.ts';
import type { Elsewhere } from '../hosts/elsewhere.ts';
import type { Previews } from '../preview.ts';
import { route, type Audit, type Route } from './router.ts';

export type PreviewsRouteDeps = {
  audit: Audit;
  core: Core;
  previews: Previews;
  /** ah's own port and its preview range: never offered as a session's dev server. */
  isPreviewPort: (port: number) => boolean;
  /** What its processes listen on, on this machine; null when it isn't running here. */
  listensOn: (uid: string) => Promise<Listener[] | null>;
  elsewhere: Pick<Elsewhere, 'ports'>;
};

export function previewsRoutes({ audit, core, previews, isPreviewPort, listensOn, elsewhere }: PreviewsRouteDeps): Route[] {
  /** On another host: its ports are there, and reached through its connection. */
  const away = (uid: string) => {
    const rec = core.registry.get(uid);
    return !!rec && !core.registry.isLocal(rec);
  };
  return [
    // Browser preview: one per session, of a port its dev server listens on.
    route('GET', /^\/api\/sessions\/([\w-]{1,40})\/preview$/, async ({ res, m }) => {
      if (away(m[1])) return send(res, 200, { preview: previews.get(m[1]), ...(await elsewhere.ports(m[1])) });
      const own = await listensOn(m[1]);
      return send(res, 200, { preview: previews.get(m[1]), ports: (own ?? []).map((l) => l.port), live: !!own });
    }),
    route('PUT', /^\/api\/sessions\/([\w-]{1,40})\/preview$/, async ({ req, res, m }) => {
      const target = (await readJson(req)).target;
      if (!Number.isInteger(target) || (target as number) < 1 || (target as number) > 65535 || (!away(m[1]) && isPreviewPort(target as number))) throw new HttpError(400, 'invalid port');
      if (!(away(m[1]) ? (await elsewhere.ports(m[1])).live : await core.sessionPids(m[1]))) throw new HttpError(404, 'session not running');
      const preview = await previews.start(m[1], target as number);
      core.registry.setMeta(m[1], 'ah.preview', { target });
      audit(req, 'preview.start', { uid: m[1], target, port: preview.port });
      return send(res, 200, { preview });
    }),
    route('DELETE', /^\/api\/sessions\/([\w-]{1,40})\/preview$/, async ({ req, res, m }) => {
      await previews.stop(m[1]);
      core.registry.setMeta(m[1], 'ah.preview', undefined);
      audit(req, 'preview.stop', { uid: m[1] });
      return send(res, 200, { ok: true });
    }),
  ];
}
