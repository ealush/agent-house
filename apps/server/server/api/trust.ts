// The folders you've trusted for agents on this machine (Settings → Security, `ah trust`): the list,
// and taking one back. There's no route to add one: only your answer to an agent's question does
// (server/trusted.ts). The CLI may take back, since that only makes agents ask again.
import { HttpError, readJson, send, str } from '../http.ts';
import type { Trusted } from '../trusted.ts';
import { route, type Audit, type Route } from './router.ts';

export type TrustRouteDeps = { trusted: Trusted; audit: Audit; /** What this machine is called. */ hostTitle: () => string };

export function trustRoutes({ trusted, audit, hostTitle }: TrustRouteDeps): Route[] {
  return [
    route('GET', /^\/api\/trust$/, ({ res }) => send(res, 200, { host: hostTitle(), trusted: trusted.list() })),
    route('DELETE', /^\/api\/trust$/, async ({ req, res }) => {
      const body = await readJson(req);
      const path = str(body.path, 'path', 4096);
      if (!path.startsWith('/')) throw new HttpError(400, 'path must be a whole path', 'invalid_path');
      if (body.kind !== undefined && body.kind !== 'project' && body.kind !== 'space') throw new HttpError(400, 'kind is project or space');
      const forgotten = await trusted.forget(path, body.kind);
      audit(req, 'trust.forget', { path, kinds: forgotten.map((f) => f.kind) });
      return send(res, 200, { forgotten });
    }),
  ];
}
