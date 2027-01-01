// Who gets in, decided once (main.ts invariants 2–4), as a pure function of facts the
// front door has already read off the request. The shell (handle, upgrade) gathers the
// facts (the gate's verdict, the caller, the Origin check, the decoded path), asks here,
// and does what the answer says: deny, proxy to a peer, route the API, or serve a file.
// Nothing here reads a request, a socket or a clock, so every rule has a unit test.

/** Routes reachable without signing in: only what's needed to sign in. Everything else is denied. */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
  'GET /api/hello',
  'GET /api/auth/status',
  'POST /api/auth/register/options', // needs a host-issued setup code (or a session) inside
  'POST /api/auth/register/verify',
  'POST /api/auth/login/options',
  'POST /api/auth/login/verify',
  'POST /api/auth/password/login',
  'POST /api/auth/logout',
  // The native app's sign-in: enrollment still needs a host-issued code (or a session) inside.
  'POST /api/auth/native/enroll/options',
  'POST /api/auth/native/enroll/verify',
  'POST /api/auth/native/login/options',
  'POST /api/auth/native/login/verify',
  // A machine joining this House (server/hosts): needs a host-issued pairing code inside.
  'POST /api/auth/host/join',
]);

/** Native sign-in routes: writes before there is a caller, so they can't carry a bearer yet. */
const NATIVE_SIGN_IN = /^(?:\/h\/[\w.-]{1,64})?\/api\/auth\/native\/(?:enroll|login)\/(?:options|verify)$/;

/**
 * Signing out, this path exactly: from the app also when its sign-in was left unused and only its alerts
 * go on (auth.ts `alertsOnly`), so that they can be ended there. The owner's decision of 27 December 2026,
 * for this one route: it ends the sign-in whose secret it carries, and answers everybody the same.
 */
const SIGN_OUT = '/api/auth/logout';

/** A machine joining (server/hosts): a write before it has a credential, from no page at all. Never through a peer. */
const HOST_JOIN = '/api/auth/host/join';

/** `/h/<host>/…` addresses a host by name: this one, or a peer. */
const HOST_PREFIX = /^\/h\/([\w.-]{1,64})(\/.*)$/;

// Kept apart from PUBLIC_ROUTES. These exact targets go only to the agent verifier.
// Pin this list beside the ordinary API routes, even before the rollout gate opens.
export const AGENT_ROUTES = [
  { method: 'POST', path: /^\/api\/agent\/v1\/messages$/, kind: 'agent' },
  { method: 'GET', path: /^\/api\/agent\/v1\/messages\/xm-[\w-]{1,40}$/, kind: 'agent' },
  { method: 'GET', path: /^\/api\/agent\/v1\/inbox$/, kind: 'agent' },
  { method: 'POST', path: /^\/api\/agent\/v1\/register\/challenge$/, kind: 'registration' },
  { method: 'POST', path: /^\/api\/agent\/v1\/register$/, kind: 'registration' },
  { method: 'GET', path: /^\/api\/agent\/v1\/register\/xr-[\w-]{1,40}\/status$/, kind: 'agent' },
  { method: 'GET', path: /^\/api\/agent\/v1\/me$/, kind: 'agent' },
  { method: 'GET', path: /^\/api\/agent\/v1\/targets$/, kind: 'agent' },
] as const;

export type RequestFacts = {
  method: string;
  /** The decoded path, `/h/<host>` prefix and all. */
  path: string;
  /** Sent an Origin header / a Cookie header at all. */
  origin: boolean;
  cookie: boolean;
  /** The Origin is exactly the host and port this request was addressed to (Gate.originOk). */
  sameOrigin: boolean;
  /** The X-AH header, which no cross-site page can send without a preflight ah never answers. */
  csrfHeader: boolean;
  /** Signed in (any kind) / signed in as the native app, with its bearer secret. */
  signedIn: boolean;
  native: boolean;
  /** This host's own name. */
  self: string;
  /** Any signed-agent header isolates the request, even when incomplete or mixed. */
  agent?: boolean;
  mixed?: boolean;
  code?: boolean;
  session?: boolean;
  registrationToken?: boolean;
  externalEnabled?: boolean;
  rawTarget?: string;
  /** Nobody ah can name asks: a CLI/API token or a preview, with no session named and no person signed in. */
  unknownCaller?: boolean;
  /** Legacy claimed senders still accepted. False: an unknown caller writes nothing at all. */
  claimedSenders?: boolean;
  /** This host's own CLI token, no session named: the owner's terminal here. */
  localToken?: boolean;
};

export type Admission =
  | { kind: 'agent' }
  | { kind: 'registration' }
  | { kind: 'deny'; status: 401 | 403 | 404 | 405; reason: string; code?: string }
  | { kind: 'peer'; host: string; path: string }
  /** `path`: without this host's own `/h/<name>` prefix. */
  | { kind: 'api'; path: string }
  | { kind: 'static'; path: string };

/**
 * The native app has no Origin: it isn't a web page. Its writes and terminals skip the
 * same-Origin check only when nothing ambient rides along: no Origin and no cookie, and
 * either a native bearer sign-in, or the native sign-in routes themselves or signing out. A browser always
 * sends Origin on writes and WebSockets, can't attach Authorization or X-AH cross-site
 * without a preflight ah never grants, and never sees a native bearer secret, so the
 * browser's CSRF defenses are unchanged.
 */
function nativeWithoutOrigin(f: Pick<RequestFacts, 'origin' | 'cookie' | 'native' | 'path'>): boolean {
  if (f.origin || f.cookie) return false;
  return f.native || NATIVE_SIGN_IN.test(f.path) || f.path === SIGN_OUT || f.path === HOST_JOIN;
}

const isRead = (method: string) => method === 'GET' || method === 'HEAD';

/** An HTTP request that passed the gate (Host and Serve identity): what happens to it. */
export function admitRequest(f: RequestFacts): Admission {
  if (!f.externalEnabled && (f.path.startsWith('/api/agent/') || f.path.startsWith('/api/external/'))) {
    return { kind: 'deny', status: 404, reason: 'not found' };
  }
  // An isolated verifier, never a sign-in. Only exact request targets, before /h/ handling.
  const exact = f.rawTarget === f.path || (f.path === '/api/agent/v1/inbox' &&
    /^\/api\/agent\/v1\/inbox\?after=\d{1,15}(?:&wait=\d{1,2})?$/.test(f.rawTarget ?? ''));
  const agentRoute = exact && AGENT_ROUTES.find(r => r.method === f.method && r.path.test(f.path));
  if (f.agent) {
    if (f.origin || f.cookie || f.mixed || f.signedIn || f.session || f.code) return { kind: 'deny', status: 401, reason: 'agent credentials not accepted' };
    if (agentRoute && agentRoute.kind === 'agent' && (f.method === 'GET' || f.csrfHeader)) return { kind: 'agent' };
    return { kind: 'deny', status: 403, reason: 'forbidden' };
  }
  // Only a registration code or an existing API/CLI token can request a proof challenge.
  // Both endpoints check the credential again. Neither returns a general credential.
  if (f.code || f.path.startsWith('/api/agent/')) {
    if (agentRoute && agentRoute.kind === 'registration' && f.csrfHeader && !f.origin && !f.cookie && !f.session &&
        (f.code ? !f.signedIn && !f.mixed : f.registrationToken)) return { kind: 'registration' };
    return { kind: 'deny', status: 403, reason: 'forbidden' };
  }
  // Claimed senders off: nobody ah can name writes anything, on any route, a peer's
  // included. Not a list of word-carrying routes to keep in step: the gate is here,
  // before routing, so a route added tomorrow is covered the day it lands. Signing
  // in is the one write an unknown caller still makes; a registered outside agent
  // and a session named (checked against its secret in main.ts) are not unknown.
  if (!isRead(f.method) && f.claimedSenders === false && f.unknownCaller) {
    const h = f.path.match(HOST_PREFIX);
    const here = h && h[1] === f.self ? h[2] : f.path;
    // Signing in stays possible from this machine itself: making a device code and
    // setting the master password are the owner's terminal's, local token only,
    // and each route checks that again. Nothing else an unknown caller writes.
    const hereBootstrap = f.localToken && (here === '/api/auth/code' || here === '/api/auth/password');
    if (!PUBLIC_ROUTES.has(`${f.method} ${here}`) && !hereBootstrap)
      return { kind: 'deny', status: 403, reason: 'outside senders must register and be approved before they can send', code: 'agent_unregistered' };
  }
  // CSRF: every write carries X-AH and comes from ah's own page (or is the native app).
  if (!isRead(f.method) && (!f.csrfHeader || !(f.sameOrigin || nativeWithoutOrigin(f)))) return { kind: 'deny', status: 403, reason: 'forbidden' };
  let path = f.path;
  const h = path.match(HOST_PREFIX);
  if (h && h[1] !== f.self) {
    if (!f.signedIn) return { kind: 'deny', status: 401, reason: 'sign in required' };
    return { kind: 'peer', host: h[1], path: h[2] };
  }
  if (h) {
    path = h[2];
    if (path.startsWith('/h/')) return { kind: 'deny', status: 404, reason: 'not found' };
  }
  if (path.startsWith('/api/')) {
    // Default deny (invariant 4).
    if (!f.signedIn && !PUBLIC_ROUTES.has(`${f.method} ${path}`)) return { kind: 'deny', status: 401, reason: 'sign in required' };
    return { kind: 'api', path };
  }
  if (!isRead(f.method)) return { kind: 'deny', status: 405, reason: 'method not allowed' };
  return { kind: 'static', path };
}

/** `path`: null when the request line's URL doesn't parse. */
export type UpgradeFacts = Omit<RequestFacts, 'method' | 'csrfHeader' | 'path'> & { path: string | null; /** Carries a joined host's credential, which still holds (HostStore.byToken). */ runner: boolean };

export type UpgradeAdmission =
  | { kind: 'reject'; status: '400 Bad Request' | '401 Unauthorized' | '403 Forbidden' | '404 Not Found' }
  /** `host`: a peer to proxy to, or null for this host. */
  | { kind: 'terminal'; host: string | null; windowId: string }
  /** A page's or the app's event streams, all over this one (server/live.ts). */
  | { kind: 'live' }
  /** A joined host's own connection (server/hosts). */
  | { kind: 'runner'; stream: string | null };

/** Where a joined host connects. Its credential opens this and nothing else. */
const RUNNER = /^\/ws\/host(?:\/stream\/([\w-]{8,40}))?$/;

const TERMINAL = /^(?:\/h\/([\w.-]{1,64}))?\/ws\/(@\d+)$/;

/** Where event streams come over one connection: this path exactly, on this host. A peer's come over it too, each asked for as `/h/<host>/…` is. */
const LIVE = '/ws/live';

/** A WebSocket that passed the gate: a terminal here, one on a peer, the event streams, or refused. */
export function admitUpgrade(f: UpgradeFacts): UpgradeAdmission {
  if (f.agent || f.code) return { kind: 'reject', status: '403 Forbidden' };
  // A joined host isn't a page: an Origin or a cookie means a browser, whatever it carries.
  // Being signed in doesn't help, nor does being a host anywhere else.
  const runner = f.path?.match(RUNNER);
  if (runner) {
    if (f.origin || f.cookie) return { kind: 'reject', status: '403 Forbidden' };
    return f.runner ? { kind: 'runner', stream: runner[1] ?? null } : { kind: 'reject', status: '401 Unauthorized' };
  }
  // A WebSocket has no preflight: a browser's needs ah's exact Origin. The native app's
  // carries its bearer sign-in and no Origin or cookie at all.
  const native = !f.origin && !f.cookie && f.native;
  if (!f.sameOrigin && !native) return { kind: 'reject', status: '403 Forbidden' };
  if (f.path === null) return { kind: 'reject', status: '400 Bad Request' };
  if (f.path === LIVE) return f.signedIn ? { kind: 'live' } : { kind: 'reject', status: '401 Unauthorized' };
  const m = f.path.match(TERMINAL);
  if (!m) return { kind: 'reject', status: '404 Not Found' };
  if (!f.signedIn) return { kind: 'reject', status: '401 Unauthorized' };
  // A terminal is typing, so claimed senders off closes it to an unknown caller too:
  // the HTTP write gate would mean little beside an open keyboard.
  if (f.claimedSenders === false && f.unknownCaller) return { kind: 'reject', status: '403 Forbidden' };
  const [, host, windowId] = m;
  return { kind: 'terminal', host: host && host !== f.self ? host : null, windowId };
}
