// Notices (docs/spec/03-attention.md): what an agent wants you to know, and your dismissing it.
import { actorUid, HttpError, ownerAsks, readJson, send, sessionAsking } from '../http.ts';
import type { NoticesStore } from '../notices/store.ts';
import { route, type Audit, type Route } from './router.ts';

export type NoticesRouteDeps = { audit: Audit; notices: NoticesStore; external: import('../external/service.ts').ExternalRegistry };

export function noticesRoutes({ audit, notices, external }: NoticesRouteDeps): Route[] {
  return [
    route('GET', /^\/api\/notices$/, ({ res }) => send(res, 200, notices.state())),
    route('POST', /^\/api\/notices$/, async ({ req, res }) => {
      const body = await readJson(req, 64 * 1024);
      const from = sessionAsking(req);
      if (!from && !ownerAsks(req)) await external.allowClaim();
      const { notice, existed } = await notices.add({ text: body.text, level: body.level, fromUid: from });
      if (!existed) audit(req, 'notice.add', { id: notice.id, level: notice.level, from });
      send(res, existed ? 200 : 201, { id: notice.id, level: notice.level, existed });
    }),
    route('POST', /^\/api\/notices\/dismiss$/, async ({ req, res }) => {
      // Yours to dismiss: an agent that could would take back what you haven't read.
      const from = actorUid(req);
      if (from) throw new HttpError(403, `session ${from} cannot dismiss the user's notices`, 'self_control_denied');
      const out = await notices.dismiss((await readJson(req, 64 * 1024)).ids);
      audit(req, 'notice.dismiss', out);
      send(res, 200, out);
    }),
  ];
}
