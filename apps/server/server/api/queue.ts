// A session's queued follow-ups: listing, removing, reordering, and sending one now.
import { devlog } from '../devlog.ts';
import { actorUid, byPerson, callerTag, HttpError, ownerAsks, readJson, send } from '../http.ts';
import { markYours } from '../yours.ts';
import type { Core } from '../core.ts';
import { route, type Audit, type Route } from './router.ts';
import { failure } from '../errors.ts';

export type QueueRouteDeps = {
  audit: Audit;
  core: Core;
};

export function queueRoutes({ audit, core }: QueueRouteDeps): Route[] {
  return [
    // `?unsent=1`: what the agent never took first (`unsent: true`). Asked for, so a client that
    // places rows by their index in this list (move) never counts rows it doesn't know.
    route('GET', /^\/api\/sessions\/([\w-]{1,40})\/queue$/, ({ res, m, url }) => send(res, 200, core.queue(m[1], url.searchParams.get('unsent') === '1'))),
    // By the id its sender gave it, never by its words: a page that lost the answer asks before it says "not sent".
    route('GET', /^\/api\/sessions\/([\w-]{1,40})\/sent\/([\w-]{1,40})$/, ({ res, m }) => send(res, 200, { state: core.messageNamed(m[1], m[2]) })),
    route('DELETE', /^\/api\/sessions\/([\w-]{1,40})\/queue(?:\/([\w-]{1,40}))?$/, async ({ req, res, m }) => {
      core.assertControl(actorUid(req), m[1], 'queue');
      const removed = await core.clearQueue(m[1], m[2], callerTag(req));
      audit(req, m[2] ? 'queue.remove' : 'queue.clear', { uid: m[1], ...(m[2] ? { item: m[2] } : {}) });
      return send(res, 200, { ok: true, removed });
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/queue\/([\w-]{1,40})\/restore$/, async ({ req, res, m }) => {
      core.assertControl(actorUid(req), m[1], 'queue');
      const item = await core.restoreQueued(m[1], m[2], callerTag(req), ownerAsks(req));
      audit(req, 'queue.restore', { uid: m[1], item: m[2] });
      return send(res, 200, item);
    }),
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/queue\/([\w-]{1,40})\/move$/, async ({ req, res, m }) => {
      core.assertControl(actorUid(req), m[1], 'queue');
      const to = (await readJson(req)).to;
      if (!Number.isInteger(to) || (to as number) < 0 || (to as number) > 1000) throw new HttpError(400, 'invalid position');
      const order = await core.moveQueued(m[1], m[2], to as number);
      audit(req, 'queue.move', { uid: m[1], item: m[2], to });
      return send(res, 200, order);
    }),
    // Urgent follow-up: deliver one queued message now, stopping the live turn.
    route('POST', /^\/api\/sessions\/([\w-]{1,40})\/queue\/([\w-]{1,40})\/send-now$/, async ({ req, res, m, caller }) => {
      core.assertControl(actorUid(req), m[1], 'queue');
      let out;
      try {
        out = await core.sendNow(m[1], m[2], ownerAsks(req));
      } catch (err) {
        // Kept like the ones that go through: why Send Now didn't ("did not stop", the agent gone).
        audit(req, 'session.send-now.failed', { uid: m[1], item: m[2], ...failure(err) });
        throw err;
      }
      if (byPerson(req, caller)) markYours(core.registry, m[1]);
      audit(req, 'session.send-now', { uid: m[1], window: out.windowId });
      devlog.event('queue', { action: 'send-now', uid: m[1], item: m[2], window: out.windowId });
      return send(res, 200, out);
    }),
  ];
}
