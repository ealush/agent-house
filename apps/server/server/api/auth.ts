// Identity & access over HTTP, under /api/auth: signing in (passkeys, the master
// password, the native app's device keys), and managing who's signed in. Thin: every
// rule is in auth.ts. Only the sign-in routes are public (admission.ts PUBLIC_ROUTES).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { clearCookies, type Auth, type Caller } from '../auth.ts';
import type { HostLinks } from '../hosts/hub.ts';
import type { HostStore } from '../hosts/store.ts';
import { askerOf, assertOwner, HttpError, ownerAsks, readJson, send, str } from '../http.ts';
import { PERSON_ONLY } from '../supervision.ts';
import { yoursOnly } from '../hosts/decision.ts';
import { publicRoute, route, type Route } from './router.ts';

export type AuthRouteDeps = {
  auth: Auth;
  /** Where another device opens ah (Security → Add a device), or null off the tailnet. */
  address: () => Promise<string | null>;
  /** The machines that joined this House (server/hosts). */
  hosts: HostStore;
  hostLinks: HostLinks;
  joinedElsewhere: boolean;
};

const label = (b: Record<string, unknown>) => String(b.label ?? '').replace(/[^\w .·()-]/g, '').slice(0, 60);

/**
 * What lets someone in: a person's, or the owner's at this machine (`ah auth code`), which is how you
 * get in when no device is signed in. Never a session that names itself, an API token or a preview.
 */
export function personOrHere(req: IncomingMessage, what: string): void {
  if (!ownerAsks(req) && askerOf(req).kind !== 'terminal') throw new HttpError(403, yoursOnly(what), PERSON_ONLY);
}

function signedIn(res: ServerResponse, cookie: { cookie: string } | null) {
  if (cookie) res.setHeader('set-cookie', cookie.cookie);
  return send(res, 200, { ok: true });
}

export function authRoutes({ auth, address, hosts, hostLinks, joinedElsewhere }: AuthRouteDeps): Route[] {
  /** Who adds a passkey or a device without a code: you, signed in, and nobody who only comes with your cookie. */
  const asked = (req: IncomingMessage, caller: Caller | null) => (askerOf(req).kind === 'person' ? caller : null);
  return [
    publicRoute('GET', /^\/api\/auth\/status$/, ({ res, caller }) => send(res, 200, { enabled: auth.enabled, enrolled: auth.enrolled, authenticated: !!caller, password: auth.hasPassword })),
    publicRoute('POST', /^\/api\/auth\/register\/options$/, async ({ req, res, caller }) => {
      const body = await readJson(req);
      return send(res, 200, await auth.registrationOptions(req, asked(req, caller), typeof body.code === 'string' ? body.code : undefined));
    }),
    publicRoute('POST', /^\/api\/auth\/register\/verify$/, async ({ req, res }) => {
      const body = await readJson(req);
      return signedIn(res, await auth.verifyRegistration(req, str(body.challengeId, 'challenge', 40), body.response as never, label(body)));
    }),
    publicRoute('POST', /^\/api\/auth\/login\/options$/, async ({ req, res }) => send(res, 200, await auth.authenticationOptions(req))),
    publicRoute('POST', /^\/api\/auth\/login\/verify$/, async ({ req, res }) => {
      const body = await readJson(req);
      return signedIn(res, await auth.verifyAuthentication(req, str(body.challengeId, 'challenge', 40), body.response as never, label(body)));
    }),
    publicRoute('POST', /^\/api\/auth\/password\/login$/, async ({ req, res }) => {
      const body = await readJson(req);
      return signedIn(res, await auth.passwordLogin(req, str(body.password, 'password', 512), label(body)));
    }),
    publicRoute('POST', /^\/api\/auth\/native\/enroll\/options$/, async ({ req, res, caller }) => {
      const body = await readJson(req);
      return send(res, 200, auth.nativeEnrollOptions(req, asked(req, caller), typeof body.code === 'string' ? body.code : undefined));
    }),
    publicRoute('POST', /^\/api\/auth\/native\/enroll\/verify$/, async ({ req, res }) => {
      const body = await readJson(req);
      return send(res, 200, auth.nativeEnrollVerify(req, str(body.challengeId, 'challenge', 40), str(body.publicKey, 'publicKey', 100), str(body.signature, 'signature', 200), label(body)));
    }),
    publicRoute('POST', /^\/api\/auth\/native\/login\/options$/, ({ req, res }) => send(res, 200, auth.nativeLoginOptions(req))),
    publicRoute('POST', /^\/api\/auth\/native\/login\/verify$/, async ({ req, res }) => {
      const body = await readJson(req);
      return send(res, 200, auth.nativeLoginVerify(req, str(body.challengeId, 'challenge', 40), str(body.deviceId, 'deviceId', 20), str(body.signature, 'signature', 200), label(body)));
    }),
    // A machine joining this House trades its pairing code for a credential of its own, said once.
    publicRoute('POST', /^\/api\/auth\/host\/join$/, async ({ req, res }) => {
      const body = await readJson(req);
      if (joinedElsewhere) throw new HttpError(409, 'this machine is itself a host of another House', 'host_not_hub');
      const name = str(body.name, 'name', 64);
      const os = str(body.os ?? '', 'os', 40);
      auth.spendHostCode(req, str(body.code, 'code', 40));
      const was = body.was && typeof body.was === 'object' ? (body.was as Record<string, unknown>) : null;
      const { host, token } = await hosts.enroll({ name, os, was: was && { hostId: str(was.hostId, 'was.hostId', 40), token: str(was.token, 'was.token', 80) } });
      // Joined again: a connection let in by the credential that was just replaced ends here.
      hostLinks.drop(host.id);
      auth.audit('host.joined', { host: host.id, name: host.name, os, ...(host.generation ? { again: true } : {}) });
      return send(res, 201, { hostId: host.id, name: host.name, token });
    }),
    publicRoute('POST', /^\/api\/auth\/logout$/, ({ req, res, caller }) => {
      if (caller?.kind === 'session') auth.endSession(caller.session.id, 'signed out');
      res.setHeader('set-cookie', clearCookies());
      send(res, 200, { ok: true });
      // Answered first: neither the answer nor its time says whether there was one. Ended in the same turn, before anything else is.
      if (!caller) auth.signOutAlerts(req);
    }),

    // Management: a person's, signed in. What lists, makes or ends a sign-in, a device, a passkey or a
    // token is never a session's or a token's to use: with a sign-in of its own it would be you.
    route('POST', /^\/api\/auth\/cache-key$/, ({ res, caller }) => {
      const key = auth.cacheKey(caller);
      if (!key) throw new HttpError(404, 'no cache for this caller');
      res.setHeader('cache-control', 'no-store');
      return send(res, 200, { key });
    }),
    route('GET', /^\/api\/auth\/overview$/, async ({ req, res, caller }) => {
      assertOwner(req, 'see who is signed in');
      return send(res, 200, { ...auth.overview(caller), audit: auth.recentAudit(50), address: await address() });
    }),
    route('POST', /^\/api\/auth\/code$/, ({ req, res, caller }) => {
      personOrHere(req, 'let a new device in');
      return send(res, 200, { code: auth.issueCode(caller.kind === 'session' ? `device ${caller.session.label}` : 'host CLI'), ttlMinutes: 10 });
    }),
    route('DELETE', /^\/api\/auth\/sessions\/(\w{1,20})$/, ({ req, res, m }) => {
      assertOwner(req, 'end a sign-in');
      auth.endSession(m[1], 'revoked');
      return send(res, 200, { ok: true });
    }),
    route('POST', /^\/api\/auth\/signout-all$/, ({ req, res, caller }) => {
      assertOwner(req, 'sign devices out');
      auth.signOutEverywhere(caller.kind === 'session' ? caller.session.id : undefined);
      return send(res, 200, { ok: true });
    }),
    route('DELETE', /^\/api\/auth\/passkeys\/([\w-]{1,512})$/, ({ req, res, url, m }) => {
      assertOwner(req, 'remove a passkey');
      // `unsure=1`: also those that may be another passkey's with the same name (`madeWith` lists more than one).
      const ended = auth.removePasskey(m[1], url.searchParams.get('unsure') === '1');
      return send(res, 200, { ok: true, ended });
    }),
    route('POST', /^\/api\/auth\/native\/preview-session$/, ({ req, res, caller }) => {
      assertOwner(req, 'open a preview in the app');
      return send(res, 200, auth.nativePreviewSession(caller));
    }),
    route('DELETE', /^\/api\/auth\/devices\/(\w{1,20})$/, ({ req, res, m }) => {
      assertOwner(req, 'remove a device');
      auth.removeDevice(m[1]);
      return send(res, 200, { ok: true });
    }),
    route('POST', /^\/api\/auth\/tokens$/, async ({ req, res }) => {
      assertOwner(req, 'make an API token');
      return send(res, 200, { token: auth.createToken(str((await readJson(req)).name, 'name', 60)) });
    }),
    route('DELETE', /^\/api\/auth\/tokens\/(\w{1,20})$/, ({ req, res, m }) => {
      assertOwner(req, 'end an API token');
      auth.removeToken(m[1]);
      return send(res, 200, { ok: true });
    }),
    // The master password can only be set from the host itself: by you there, as a code is made there.
    route('POST', /^\/api\/auth\/password$/, async ({ req, res, caller }) => {
      if (!(caller.kind === 'token' && caller.token.id === 'local')) throw new HttpError(403, 'set the master password on the host: node bin/ah.js auth password');
      if (askerOf(req).kind !== 'terminal') throw new HttpError(403, 'only you set the master password, in a terminal of your own on the host: node bin/ah.js auth password', PERSON_ONLY);
      const body = await readJson(req);
      await auth.setPassword(body.password === null ? null : str(body.password, 'password', 512));
      return send(res, 200, { ok: true });
    }),
  ];
}
