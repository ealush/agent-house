// The state of everything (sessions, history, presets, …): once, as a stream of patches
// (server-sent events), and what this server can do (capabilities).
import { API_VERSION } from '../core.ts';
import { features } from '../features.ts';
import { hostName } from '../host.ts';
import { byPerson, eventStream, pinging, send } from '../http.ts';
import type { Auth } from '../auth.ts';
import type { Config } from '../config.ts';
import type { Core } from '../core.ts';
import { route, type Route } from './router.ts';

export type StateRouteDeps = {
  auth: Auth;
  config: Config;
  core: Core;
};

export function stateRoutes({ auth, config, core }: StateRouteDeps): Route[] {
  return [
    route('GET', /^\/api\/state$/, async ({ req, res, caller }) => send(res, 200, byPerson(req, caller) ? await core.publishedForPerson() : await core.published())),
    // What this host supports, with each feature's limits (server/features.ts).
    route('GET', /^\/api\/capabilities$/, ({ res }) => {
      return send(res, 200, {
        api: API_VERSION,
        host: hostName(),
        features: features(),
        uploads: { maxBytes: config.uploads.maxBytes, maxTotalBytes: config.uploads.maxTotalBytes, idleMs: config.uploads.idleMs },
        checkouts: config.checkouts,
      });
    }),
    route('GET', /^\/api\/events$/, ({ req, res, url, caller }) => {
      // Server-sent state pushes: one stream per client instead of polling.
      const stream = eventStream(req, res);
      // The whole state first, then patches (only the fields that changed; web/api.ts merges them).
      let sent = false;
      // ?delta=1: windows as per-window deltas (web/api.ts); an older page gets the whole list.
      const deltas = url.searchParams.get('delta') === '1';
      const unsubscribe = (byPerson(req, caller) ? core.subscribePerson : core.subscribe).call(core, (json, patch, slim) => {
        if (sent && patch) stream.send(`event: patch\ndata: ${deltas && slim ? slim : patch}\n\n`);
        else stream.send(`event: state\ndata: ${json}\n\n`);
        sent = true;
      });
      const quiet = pinging(stream);
      const untrack = auth.track(caller, { close: () => stream.end() });
      req.on('close', () => {
        quiet();
        unsubscribe();
        untrack();
      });
      return;
    }),
  ];
}
