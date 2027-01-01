import { test } from 'node:test';
import assert from 'node:assert/strict';
import { admitRequest, admitUpgrade, PUBLIC_ROUTES, type RequestFacts, type UpgradeFacts } from './admission.ts';

// A same-origin browser page, signed in, writing with X-AH: the ordinary case.
const page: RequestFacts = { method: 'POST', path: '/api/sessions/u1/send', origin: true, cookie: true, sameOrigin: true, csrfHeader: true, signedIn: true, native: false, self: 'box' };
// The native app: a bearer sign-in, no Origin, no cookie.
const app: RequestFacts = { ...page, origin: false, cookie: false, sameOrigin: false, native: true };
const anon: RequestFacts = { ...page, cookie: false, signedIn: false };

const forbidden = { kind: 'deny', status: 403, reason: 'forbidden' };
const signIn = { kind: 'deny', status: 401, reason: 'sign in required' };

test('a write from ah’s own page, signed in, reaches the API', () => {
  assert.deepEqual(admitRequest(page), { kind: 'api', path: '/api/sessions/u1/send' });
});

test('CSRF: a write needs X-AH and ah’s own Origin', () => {
  assert.deepEqual(admitRequest({ ...page, csrfHeader: false }), forbidden);
  assert.deepEqual(admitRequest({ ...page, sameOrigin: false }), forbidden, 'another site’s page');
  assert.deepEqual(admitRequest({ ...page, origin: false, sameOrigin: false }), forbidden, 'no Origin and a cookie: not the native app');
  for (const method of ['PUT', 'PATCH', 'DELETE']) assert.deepEqual(admitRequest({ ...page, method, csrfHeader: false }), forbidden, method);
  // Reads carry no CSRF requirement.
  assert.deepEqual(admitRequest({ ...page, method: 'GET', csrfHeader: false, sameOrigin: false }).kind, 'api');
  assert.deepEqual(admitRequest({ ...page, method: 'HEAD', csrfHeader: false, sameOrigin: false }).kind, 'api');
});

test('the native app writes without an Origin only when nothing ambient rides along', () => {
  assert.equal(admitRequest(app).kind, 'api');
  assert.deepEqual(admitRequest({ ...app, csrfHeader: false }), forbidden, 'X-AH is still required');
  assert.deepEqual(admitRequest({ ...app, cookie: true }), forbidden, 'a cookie means a browser');
  assert.deepEqual(admitRequest({ ...app, origin: true }), forbidden, 'an Origin that isn’t ah’s');
  assert.deepEqual(admitRequest({ ...app, native: false }), forbidden, 'a token or browser session without Origin');
});

test('the native sign-in routes write before there is a caller', () => {
  for (const path of ['/api/auth/native/enroll/options', '/api/auth/native/enroll/verify', '/api/auth/native/login/options', '/api/auth/native/login/verify', '/h/box/api/auth/native/login/verify']) {
    assert.equal(admitRequest({ ...anon, path, origin: false, sameOrigin: false, native: false }).kind, 'api', path);
  }
  // Any other write without Origin, signed out: refused before routing.
  assert.deepEqual(admitRequest({ ...anon, path: '/api/auth/password/login', origin: false, sameOrigin: false }), forbidden);
  assert.deepEqual(admitRequest({ ...anon, path: '/api/auth/native/login/verify/x', origin: false, sameOrigin: false }), forbidden);
});

test('default deny: signed out, only the sign-in routes are reachable', () => {
  for (const r of PUBLIC_ROUTES) {
    const [method, path] = r.split(' ');
    assert.equal(admitRequest({ ...anon, method, path }).kind, 'api', r);
  }
  assert.deepEqual(admitRequest({ ...anon, method: 'GET', path: '/api/state' }), signIn);
  assert.deepEqual(admitRequest({ ...anon, path: '/api/hello' }), signIn, 'public as GET only');
  assert.deepEqual(admitRequest({ ...anon, method: 'GET', path: '/api/hello/' }), signIn, 'exact paths: a trailing slash is not public');
  assert.deepEqual(admitRequest({ ...anon, method: 'GET', path: '/api/auth/status?x' }), signIn);
  assert.deepEqual(admitRequest({ ...anon, path: '/api/auth/password' }), signIn, 'setting the password is not sign-in');
});

test('/h/<host>: this host is served here, a peer is proxied for a caller only', () => {
  assert.deepEqual(admitRequest({ ...page, path: '/h/box/api/sessions/u1/send' }), { kind: 'api', path: '/api/sessions/u1/send' });
  assert.deepEqual(admitRequest({ ...page, path: '/h/other/api/state' }), { kind: 'peer', host: 'other', path: '/api/state' });
  assert.deepEqual(admitRequest({ ...anon, method: 'GET', path: '/h/other/api/hello' }), signIn, 'a peer’s public routes aren’t ours to open');
  assert.deepEqual(admitRequest({ ...page, path: '/h/box/h/other/api/state' }), { kind: 'deny', status: 404, reason: 'not found' }, 'no chained hops');
  assert.deepEqual(admitRequest({ ...page, method: 'GET', path: '/h/box/assets/app.js' }), { kind: 'static', path: '/assets/app.js' });
  // CSRF applies before any proxying.
  assert.deepEqual(admitRequest({ ...page, path: '/h/other/api/state', sameOrigin: false }), forbidden);
});

test('everything else is a read-only static file', () => {
  assert.deepEqual(admitRequest({ ...anon, method: 'GET', path: '/' }), { kind: 'static', path: '/' });
  assert.deepEqual(admitRequest({ ...page, path: '/' }), { kind: 'deny', status: 405, reason: 'method not allowed' });
  assert.deepEqual(admitRequest({ ...anon, method: 'GET', path: '/apix' }).kind, 'static');
});

const ws: UpgradeFacts = { path: '/ws/@3', origin: true, cookie: true, sameOrigin: true, signedIn: true, native: false, self: 'box', runner: false };

test('a terminal WebSocket needs ah’s exact Origin, or the native app with nothing ambient', () => {
  assert.deepEqual(admitUpgrade(ws), { kind: 'terminal', host: null, windowId: '@3' });
  assert.deepEqual(admitUpgrade({ ...ws, sameOrigin: false }), { kind: 'reject', status: '403 Forbidden' });
  const nativeWs = { ...ws, origin: false, cookie: false, sameOrigin: false, native: true };
  assert.equal(admitUpgrade(nativeWs).kind, 'terminal');
  assert.deepEqual(admitUpgrade({ ...nativeWs, cookie: true }), { kind: 'reject', status: '403 Forbidden' });
  assert.deepEqual(admitUpgrade({ ...nativeWs, native: false }), { kind: 'reject', status: '403 Forbidden' });
});

test('a terminal WebSocket: the path, then the sign-in', () => {
  assert.deepEqual(admitUpgrade({ ...ws, path: null }), { kind: 'reject', status: '400 Bad Request' });
  assert.deepEqual(admitUpgrade({ ...ws, path: '/ws/3' }), { kind: 'reject', status: '404 Not Found' });
  assert.deepEqual(admitUpgrade({ ...ws, path: '/ws/@3/x' }), { kind: 'reject', status: '404 Not Found' });
  assert.deepEqual(admitUpgrade({ ...ws, signedIn: false }), { kind: 'reject', status: '401 Unauthorized' });
  // The Origin is checked before the path: a foreign page learns nothing about routes.
  assert.deepEqual(admitUpgrade({ ...ws, sameOrigin: false, path: '/nope' }), { kind: 'reject', status: '403 Forbidden' });
  assert.deepEqual(admitUpgrade({ ...ws, path: '/h/box/ws/@3' }), { kind: 'terminal', host: null, windowId: '@3' });
  assert.deepEqual(admitUpgrade({ ...ws, path: '/h/other/ws/@3' }), { kind: 'terminal', host: 'other', windowId: '@3' });
});

test('the event streams’ WebSocket: one exact path, with a terminal’s checks in a terminal’s order', () => {
  const live: UpgradeFacts = { ...ws, path: '/ws/live' };
  const refused = (status: string) => ({ kind: 'reject', status });
  assert.deepEqual(admitUpgrade(live), { kind: 'live' });
  // Origin first, whoever asks; then the sign-in.
  assert.deepEqual(admitUpgrade({ ...live, sameOrigin: false }), refused('403 Forbidden'), 'another site, or our name on another port');
  assert.deepEqual(admitUpgrade({ ...live, sameOrigin: false, signedIn: false }), refused('403 Forbidden'));
  assert.deepEqual(admitUpgrade({ ...live, signedIn: false }), refused('401 Unauthorized'));
  // The native app: its bearer, and nothing ambient.
  const app = { ...live, origin: false, cookie: false, sameOrigin: false, native: true };
  assert.deepEqual(admitUpgrade(app), { kind: 'live' });
  assert.deepEqual(admitUpgrade({ ...app, cookie: true }), refused('403 Forbidden'));
  assert.deepEqual(admitUpgrade({ ...app, origin: true }), refused('403 Forbidden'));
  assert.deepEqual(admitUpgrade({ ...app, native: false }), refused('403 Forbidden'), 'a token without an Origin');
  // A joined host's credential is no sign-in.
  assert.deepEqual(admitUpgrade({ ...live, origin: false, cookie: false, sameOrigin: false, signedIn: false, runner: true }), refused('403 Forbidden'));
  assert.deepEqual(admitUpgrade({ ...live, signedIn: false, runner: true }), refused('401 Unauthorized'));
  // This path and no other; never through a host's name, this one's or a peer's.
  for (const path of ['/ws/live/', '/ws/live/x', '/ws/Live', '/ws/lives', '/ws//live', '/ws/live ', '/ws/live\n', '//ws/live', '/h/box/ws/live', '/h/other/ws/live']) assert.deepEqual(admitUpgrade({ ...live, path }), refused('404 Not Found'), JSON.stringify(path));
  // It is no HTTP route: a GET there is a file that doesn't exist.
  assert.equal(admitRequest({ ...page, method: 'GET', path: '/ws/live' }).kind, 'static');
});

test('a joined host opens its own connection with its credential, and nothing else', () => {
  const host: UpgradeFacts = { path: '/ws/host', origin: false, cookie: false, sameOrigin: false, signedIn: false, native: false, self: 'box', runner: true };
  assert.deepEqual(admitUpgrade(host), { kind: 'runner', stream: null });
  assert.deepEqual(admitUpgrade({ ...host, path: '/ws/host/stream/0a1b2c3d-4e5f' }), { kind: 'runner', stream: '0a1b2c3d-4e5f' });
  assert.equal(admitUpgrade({ ...host, path: '/ws/host/stream/../x' }).kind, 'reject');
  assert.deepEqual(admitUpgrade({ ...host, runner: false }), { kind: 'reject', status: '401 Unauthorized' }, 'no credential, or a revoked one');
  // Anything a browser adds refuses it, and a person's sign-in isn't a host's.
  assert.deepEqual(admitUpgrade({ ...host, origin: true, sameOrigin: true }), { kind: 'reject', status: '403 Forbidden' });
  assert.deepEqual(admitUpgrade({ ...host, cookie: true }), { kind: 'reject', status: '403 Forbidden' });
  assert.deepEqual(admitUpgrade({ ...host, runner: false, signedIn: true, native: true }), { kind: 'reject', status: '401 Unauthorized' });
  // Its credential is no sign-in: no terminal, no peer's, no API.
  assert.equal(admitUpgrade({ ...host, path: '/ws/@3' }).kind, 'reject');
  assert.equal(admitUpgrade({ ...host, path: '/h/other/ws/host' }).kind, 'reject');
  assert.deepEqual(admitRequest({ ...anon, method: 'GET', path: '/api/state', origin: false, sameOrigin: false }), signIn);
});

test('joining is a write from no page: X-AH, and never with a cookie or through a peer', () => {
  const join: RequestFacts = { ...anon, path: '/api/auth/host/join', origin: false, sameOrigin: false };
  assert.equal(admitRequest(join).kind, 'api');
  assert.deepEqual(admitRequest({ ...join, csrfHeader: false }), forbidden);
  assert.deepEqual(admitRequest({ ...join, cookie: true }), forbidden);
  assert.deepEqual(admitRequest({ ...join, origin: true }), forbidden);
  assert.notEqual(admitRequest({ ...join, path: '/h/other/api/auth/host/join' }).kind, 'peer');
});

test('signing out comes from the app without an Origin also when its sign-in no longer holds: that path, and no other', () => {
  const idle: RequestFacts = { ...app, signedIn: false, native: false };
  assert.deepEqual(admitRequest({ ...idle, path: '/api/auth/logout' }), { kind: 'api', path: '/api/auth/logout' });
  const refused = { kind: 'deny', status: 403, reason: 'forbidden' };
  // Not from a page of another site, not with a cookie along, not without X-AH.
  for (const f of [{ origin: true }, { cookie: true }, { csrfHeader: false }]) assert.deepEqual(admitRequest({ ...idle, path: '/api/auth/logout', ...f }), refused, JSON.stringify(f));
  for (const path of ['/api/auth/logout/', '/api/auth/logout2', '/api/auth/logout/x', '/api/auth/Logout', '/api/auth/signout-all', '/api/auth/status', '/api/auth/login/options', '/api/push/relay', '/h/box/api/auth/logout', '/h/other/api/auth/logout'])
    assert.deepEqual(admitRequest({ ...idle, path }), refused, path);
});

test('claimed senders off: an unknown caller writes nothing, reads and signing in still work', () => {
  const unknown: RequestFacts = { ...page, cookie: false, unknownCaller: true, claimedSenders: false, externalEnabled: true };
  for (const path of ['/api/sessions/u1/send', '/api/windows', '/api/auth/tokens', '/api/external/codes', '/h/other/api/sessions/u1/send', '/h/box/api/windows', '/api/fleet/mailbox', '/api/jobs/ask', '/api/notes/x'])
    assert.deepEqual(admitRequest({ ...unknown, path }),
      { kind: 'deny', status: 403, reason: 'outside senders must register and be approved before they can send', code: 'agent_unregistered' }, path);
  for (const method of ['PUT', 'PATCH', 'DELETE'])
    assert.equal(admitRequest({ ...unknown, method, path: '/api/sessions/u1/space' }).kind, 'deny', method);
  // Reads are not writes, signing in is the one write left, and claimed senders
  // open (or a caller ah can name) changes nothing.
  assert.equal(admitRequest({ ...unknown, method: 'GET', path: '/api/state' }).kind, 'api');
  assert.equal(admitRequest({ ...unknown, path: '/api/auth/password/login' }).kind, 'api');
  assert.equal(admitRequest({ ...unknown, path: '/h/box/api/auth/password/login' }).kind, 'api');
  // The owner's terminal here can still get a device in and set the master
  // password (local token only; each route checks again), and nothing else.
  for (const path of ['/api/auth/code', '/api/auth/password'])
    assert.equal(admitRequest({ ...unknown, localToken: true, path }).kind, 'api', path);
  for (const path of ['/api/auth/tokens', '/api/windows'])
    assert.equal(admitRequest({ ...unknown, localToken: true, path }).kind, 'deny', path);
  assert.equal(admitRequest({ ...unknown, claimedSenders: true }).kind, 'api');
  assert.equal(admitRequest({ ...unknown, unknownCaller: false }).kind, 'api');
  // A terminal is typing: closed to the same caller, open to a person.
  assert.deepEqual(admitUpgrade({ ...ws, unknownCaller: true, claimedSenders: false }), { kind: 'reject', status: '403 Forbidden' });
  assert.equal(admitUpgrade({ ...ws, unknownCaller: true, claimedSenders: true }).kind, 'terminal');
  assert.equal(admitUpgrade({ ...ws, unknownCaller: false, claimedSenders: false }).kind, 'terminal');
});
