// Alerts to devices: Web Push subscriptions for browsers, APNs and Live Activities for
// the native app (registering them needs a native sign-in).
import { HttpError, readJson, send, str } from '../http.ts';
import type { Apns } from '../apns.ts';
import type { PushRelay } from '../pushRelay.ts';
import { hostName } from '../host.ts';
import type { Auth, Caller } from '../auth.ts';
import type { Core } from '../core.ts';
import { route, type Audit, type Route } from './router.ts';

export type PushRouteDeps = {
  apns: Apns;
  audit: Audit;
  auth: Auth;
  core: Core;
  relay: PushRelay;
};

/** The sign-in or token a browser's alerts belong to; none with auth off. */
const signInOf = (caller: Caller): string | null => (caller.kind === 'session' ? caller.session.id : caller.kind === 'token' ? caller.token.id : null);

export function pushRoutes({ apns, audit, auth, core, relay }: PushRouteDeps): Route[] {
  return [
    route('GET', /^\/api\/push\/key$/, ({ res }) => send(res, 200, { key: core.push.publicKey })),
    route('POST', /^\/api\/push\/subscribe$/, async ({ req, res, caller }) => {
      const body = await readJson(req);
      const events = body.events as { waiting?: unknown; done?: unknown } | undefined;
      try {
        // A renewal (sw.js, or the page finding its subscription forgotten): what it replaces keeps its settings.
        if (typeof body.replaces === 'string' && !events) core.push.renew(str(body.replaces, 'replaces', 2048), body.subscription as never, String(body.label ?? ''), signInOf(caller));
        else core.push.subscribe(body.subscription as never, { waiting: events?.waiting !== false, done: events?.done === true }, String(body.label ?? ''), body.preview === 'private' ? 'private' : 'full', signInOf(caller));
      } catch (err) {
        throw new HttpError(400, (err as Error).message);
      }
      audit(req, 'push.subscribe', { label: String(body.label ?? '').slice(0, 60) });
      return send(res, 200, { ok: true });
    }),
    route('POST', /^\/api\/push\/unsubscribe$/, async ({ req, res }) => {
      core.push.unsubscribe(str((await readJson(req)).endpoint, 'endpoint', 2048));
      audit(req, 'push.unsubscribe');
      return send(res, 200, { ok: true });
    }),
    // Native app push (server/apns.ts): one registration per native sign-in.
    route('GET', /^\/api\/push\/apns$/, ({ res, caller }) => send(res, 200, apns.status(caller.kind === 'session' ? caller.session.id : null))),
    route('PUT', /^\/api\/push\/apns$/, async ({ req, res, caller }) => {
      if (caller.kind !== 'session' || !auth.isNative(caller)) throw new HttpError(403, 'only the native app registers for APNs');
      const body = await readJson(req);
      const events = body.events as { waiting?: unknown; done?: unknown } | undefined;
      apns.register({
        token: str(body.token, 'token', 200),
        environment: str(body.environment, 'environment', 20) as never,
        events: { waiting: events?.waiting !== false, done: events?.done === true },
        preview: body.preview === 'private' ? 'private' : 'full',
        sessionId: caller.session.id,
        deviceId: caller.session.keyId ?? '',
        label: caller.session.label,
      });
      audit(req, 'push.apns.register', { device: caller.session.keyId });
      return send(res, 200, apns.status(caller.session.id));
    }),
    // A Live Activity the app started for a session it sent to: the host keeps it current.
    route('PUT', /^\/api\/push\/apns\/activity$/, async ({ req, res, caller }) => {
      if (caller.kind !== 'session' || !auth.isNative(caller)) throw new HttpError(403, 'only the native app registers Live Activities');
      const body = await readJson(req);
      apns.registerActivity({ uid: str(body.uid, 'uid', 200), token: str(body.token, 'token', 200), environment: str(body.environment, 'environment', 20) as never, sessionId: caller.session.id, rotated: body.rotated === true });
      return send(res, 200, { ok: true, activities: apns.activityCount(caller.session.id) });
    }),
    route('DELETE', /^\/api\/push\/apns\/activity\/([^/]+)$/, ({ res, m, caller }) => {
      if (caller.kind === 'session') apns.unregisterActivity(caller.session.id, decodeURIComponent(m[1]));
      return send(res, 200, { ok: true });
    }),
    route('DELETE', /^\/api\/push\/apns$/, ({ req, res, caller }) => {
      if (caller.kind === 'session') apns.unregister(caller.session.id);
      audit(req, 'push.apns.unregister');
      return send(res, 200, { ok: true });
    }),
    // The same through a relay (server/pushRelay.ts), for a host without an Apple key of its own.
    route('GET', /^\/api\/push\/relay$/, ({ res, caller }) => send(res, 200, relay.status(caller.kind === 'session' && auth.isNative(caller) ? caller.session.id : null))),
    route('PUT', /^\/api\/push\/relay$/, async ({ req, res, caller }) => {
      if (caller.kind !== 'session' || !auth.isNative(caller)) throw new HttpError(403, 'only the native app turns on its alerts');
      const body = await readJson(req);
      const events = body.events as { waiting?: unknown; done?: unknown } | undefined;
      relay.register({
        ticket: str(body.ticket, 'ticket', 1000),
        secret: str(body.secret, 'secret', 60),
        events: { waiting: events?.waiting !== false, done: events?.done === true },
        preview: body.preview === 'private' ? 'private' : 'full',
        sessionId: caller.session.id,
        label: caller.session.label,
      });
      audit(req, 'push.relay.register', { device: caller.session.keyId });
      return send(res, 200, relay.status(caller.session.id));
    }),
    route('POST', /^\/api\/push\/relay\/test$/, async ({ req, res, caller }) => {
      if (caller.kind !== 'session' || !auth.isNative(caller)) throw new HttpError(403, 'only the native app tests its alerts');
      const outcome = await relay.test(caller.session.id, hostName());
      audit(req, 'push.relay.test', { device: caller.session.keyId, outcome });
      return send(res, 200, { outcome });
    }),
    route('DELETE', /^\/api\/push\/relay$/, ({ req, res, caller }) => {
      if (caller.kind === 'session') relay.forgetSession(caller.session.id);
      audit(req, 'push.relay.unregister');
      return send(res, 200, { ok: true });
    }),
    route('POST', /^\/api\/push\/status$/, async ({ req, res, caller }) => {
      const endpoint = str((await readJson(req)).endpoint, 'endpoint', 2048);
      // The page asks as it opens.
      if (caller.kind !== 'token') core.push.seen(endpoint, signInOf(caller));
      const failed = core.push.failed(endpoint);
      return send(res, 200, { events: core.push.settings(endpoint), preview: core.push.preview(endpoint), ...(failed ? { failed } : {}) });
    }),
    // For the browser that asks, which alone knows its endpoint; a command line or script has no screen for it.
    route('POST', /^\/api\/push\/test$/, async ({ req, res, caller }) => {
      if (caller.kind === 'token') throw new HttpError(403, 'only a browser tests its own alerts');
      const sent = await core.push.test(str((await readJson(req)).endpoint, 'endpoint', 2048));
      if (sent === null) throw new HttpError(404, 'alerts are off for this browser', 'push_off');
      audit(req, 'push.test', { sent });
      return send(res, 200, { sent });
    }),
  ];
}
