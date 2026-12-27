// A tmux window by its id (`@3`): its screen as text, its name, ending it. Sessions reach
// these through their uid (`/api/sessions/:uid/capture|name|terminate`, rewritten in
// main.ts to the window the session has now).
import type { Core } from '../core.ts';
import type { AttachedTerminals } from '../attachedTerminal.ts';
import { actorUid, callerTag, HttpError, ownerAsks, readJson, send } from '../http.ts';
import { endedBy, endOnPurpose } from '../ending.ts';
import { sessionName } from '../names.ts';
import * as t from '../tmux.ts';
import { route, type Audit, type Route } from './router.ts';

export type WindowsRouteDeps = {
  audit: Audit;
  core: Core;
  terminals: AttachedTerminals;
};

async function existing(id: string): Promise<string> {
  if (!(await t.windowExists(id))) throw new HttpError(404, 'window not found');
  return id;
}

export function windowsRoutes({ audit, core, terminals }: WindowsRouteDeps): Route[] {
  return [
    route('GET', /^\/api\/windows\/(@\d+)\/capture$/, async ({ res, url, m }) => {
      const id = await existing(m[1]);
      const screenOnly = url.searchParams.get('screen') === '1';
      const lines = screenOnly ? 0 : Math.min(10000, Math.max(1, Number(url.searchParams.get('lines')) || 2000));
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(await t.capturePane(id, lines));
    }),
    route('PATCH', /^\/api\/windows\/(@\d+)$/, async ({ req, res, m }) => {
      const id = await existing(m[1]);
      const target = (await core.current()).windows.find((w) => w.id === id);
      if (target) core.assertControl(actorUid(req), target.uid, 'rename');
      const name = sessionName((await readJson(req)).name, 'name', ownerAsks(req));
      if (!name) throw new HttpError(400, 'name required');
      await t.renameWindow(id, name);
      audit(req, 'session.rename', { window: id });
      core.tick().catch(() => {});
      return send(res, 200, { ok: true });
    }),
    route('DELETE', /^\/api\/windows\/(@\d+)$/, async ({ req, res, m }) => {
      const id = m[1];
      const gone = async () => !(await t.windowExists(id));
      // Ended by another End a moment ago: that's what was asked for.
      const over = (await gone()) ? core.registry.all().find((r) => r.tmux?.windowId === id && endedBy(r)) : null;
      if (over === undefined) throw new HttpError(404, 'window not found');
      if (over) {
        core.assertControl(actorUid(req), over.id, 'terminate');
        return send(res, 200, { ok: true });
      }
      // Ended on purpose, by whoever asked: no crash, whatever it was doing (server/ending.ts). The House
      // stopping it here for a move says so: that can come to nothing.
      const { move } = await readJson(req).catch(() => ({ move: false }));
      const ending = (await core.current()).windows.find((w) => w.id === id);
      if (ending) core.assertControl(actorUid(req), ending.uid, 'terminate');
      if (!ending) await t.killWindow(id);
      else
        await endOnPurpose(core.registry, ending.uid, move === true ? 'move' : ownerAsks(req) ? 'you' : callerTag(req), async () => {
          await terminals.close(ending.uid);
          await t.killWindow(id);
        }, gone);
      audit(req, 'session.kill', { window: id });
      core.tick().catch(() => {});
      return send(res, 200, { ok: true });
    }),
  ];
}
