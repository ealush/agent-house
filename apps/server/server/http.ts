// Small request/response helpers shared by the routes.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { brotliCompress, createGzip, gzip, constants } from 'node:zlib';
import { pickEncoding } from './compress.ts';
import { DomainError } from './errors.ts';
import { signedIn, type Caller } from './auth.ts';
import { decision, yoursOnly } from './hosts/decision.ts';
import { PERSON_ONLY } from './supervision.ts';
import { saysOf, type Says } from './envelope.ts';

/** The HTTP layer's own refusals (a malformed body, a missing route): a DomainError like any other. */
export class HttpError extends DomainError {}

/** How long a small (JSON) body may take to arrive. Uploads have their own idle limit (server/uploads.ts). */
const BODY_MS = 30_000;

/**
 * JSON over 1 KB goes compressed to a client that takes it: the state alone is
 * ~40 KB (9 KB in gzip), and phones fetch it over Tailscale on every return to
 * the page. Brotli at a low quality: fast, and still smaller than gzip.
 */
export function send(res: ServerResponse, status: number, body: unknown) {
  const json = JSON.stringify(body);
  const encoding = json && json.length >= 1024 ? pickEncoding(res.req?.headers['accept-encoding']) : null;
  const plain = () => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(json);
  };
  if (!encoding) return plain();
  const done = (err: Error | null, out: Buffer) => {
    if (res.headersSent || res.destroyed) return;
    if (err) return plain();
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-encoding': encoding, vary: 'accept-encoding' });
    res.end(out);
  };
  if (encoding === 'br') brotliCompress(json, { params: { [constants.BROTLI_PARAM_QUALITY]: 4, [constants.BROTLI_PARAM_SIZE_HINT]: json.length } }, done);
  else gzip(json, done);
}

/** `ms`: how long the whole body may take (a recording on a phone's connection needs more). */
export async function readBody(req: IncomingMessage, limit: number, ms = BODY_MS): Promise<Buffer> {
  let size = 0;
  const chunks: Buffer[] = [];
  // The server has no whole-request timeout (a long upload must not be cut), so a
  // small body that stops arriving is dropped here.
  const timer = setTimeout(() => req.destroy(new HttpError(408, 'request body timed out')), ms);
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) throw new HttpError(413, 'body too large');
      chunks.push(chunk);
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'request body ended early');
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(chunks);
}

/**
 * The longest message for an agent (a send, its draft, a fork's prompt), in characters:
 * a pasted spec fits. Under the feed's 256K for a turn (`feed/parts.ts`), so it comes back
 * whole, in an event line under the app's 1 MiB.
 */
export const MESSAGE_MAX = 128 * 1024;
/** A body carrying one: six bytes a character at most (a control character, escaped `\u0001`), plus the JSON around it. */
export const MESSAGE_BODY = 6 * MESSAGE_MAX + 4 * 1024;

export async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  const body = await readBody(req, limit);
  try {
    const v = JSON.parse(body.toString() || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw new HttpError(400, 'invalid json');
  }
}

export function str(v: unknown, field: string, max = 200): string {
  if (typeof v !== 'string') throw new HttpError(400, `invalid ${field}`);
  if (v.length > max) throw new HttpError(400, `${field} too long: ${v.length.toLocaleString('en-US')} characters, at most ${max.toLocaleString('en-US')}`, 'too_long');
  return v;
}

export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * One server-sent event. A client that stopped reading (a phone asleep behind
 * tailscale serve, a stalled proxy) would otherwise buffer every patch and feed
 * append in memory without limit: past 8 MB unread, drop it; it reconnects and
 * gets a fresh snapshot.
 */
export function sse(res: ServerResponse, chunk: string) {
  // Ended and not yet gone (a page that reads slowly): one more event would be an error nobody hears.
  if (res.destroyed || res.writableEnded) return;
  if (res.writableLength > 8 * 1024 * 1024) return void res.destroy();
  res.write(chunk);
}

/** Past this much unread (a phone asleep behind tailscale serve, a stalled proxy), a stream is dropped. */
const UNREAD_MAX = 8 * 1024 * 1024;

export type EventStream = { send: (chunk: string) => void; end: () => void };

/**
 * A server-sent event stream, gzipped for a client that takes it: the state's first frame is
 * ~40 KB and a transcript's snapshot hundreds, resent on every return of a phone that dropped the
 * connection. The compressor is flushed after each event, so every one goes out whole as it
 * happens (and Tailscale Serve passes event streams on unbuffered). Its window carries over from
 * event to event, which is what makes small patches small. Past UNREAD_MAX, as sse().
 *
 * Never brotli, though it's smaller: libcurl's decoder (URLSession on Linux) leaves the end of a
 * flushed, highly compressed brotli event in the decoder until more input comes, so a long
 * transcript's snapshot (megabytes of screenshots' text in one line) never arrived whole there.
 * Every client that streams takes gzip: browsers, URLSession on Apple platforms and Linux.
 */
export function eventStream(req: IncomingMessage, res: ServerResponse): EventStream {
  const gzip = pickEncoding(req.headers['accept-encoding'], ['gzip']) === 'gzip';
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    ...(gzip ? { 'content-encoding': 'gzip', vary: 'accept-encoding' } : {}),
  });
  if (!gzip) return { send: (chunk) => sse(res, chunk), end: () => res.end() };
  // A fast level and the default window: one of these lives per open stream.
  const z = createGzip({ level: 6, memLevel: 8 });
  z.on('error', () => res.destroy());
  z.pipe(res);
  res.on('close', () => z.destroy());
  return {
    send(chunk) {
      if (res.destroyed || z.destroyed) return;
      if (res.writableLength + z.writableLength + z.readableLength > UNREAD_MAX) return void res.destroy();
      z.write(chunk);
      z.flush(constants.Z_SYNC_FLUSH);
    },
    end: () => z.end(),
  };
}

export const PING_MS = Number(process.env.AH_PING_MS) || 15_000;

/**
 * Says every so often that a stream is alive, in words a page can hear (a comment never reaches
 * EventSource's listeners) and how often, so one that stops saying it is known for dead
 * (web/streamWatch.ts). Clients that don't know the event ignore it.
 */
export function pinging(stream: EventStream): () => void {
  const t = setInterval(() => stream.send(`event: ping\ndata: {"every":${PING_MS}}\n\n`), PING_MS);
  return () => clearInterval(t);
}

/** It names a session (`X-AH-Session`), but not in a way that can be read: garbled, empty or said twice. */
export const unreadableActor = (req: { headers: Record<string, string | string[] | undefined> }): boolean => req.headers['x-ah-session'] !== undefined && actorUid(req) === null;

/** Extracts the acting session uid from `X-AH-Session` when a CLI/session calls the daemon. */
export function actorUid(req: { headers: Record<string, string | string[] | undefined> }): string | null {
  const raw = req.headers['x-ah-session'];
  const s = typeof raw === 'string' ? raw.trim() : '';
  return /^[\w-]{1,40}$/.test(s) ? s : null;
}

/**
 * Whether a person signed in on a device of theirs (a passkey, a password, the app) asks this.
 * Not a session that says it's one, and not this host's CLI token, an API token or sign-in turned
 * off: any session here can ask that way without saying so. Nor the app's preview of a session's
 * dev server, whose cookie is the person's but whose page is the agent's. On a joined host its hub says.
 */
export function byPerson(req: { headers: Record<string, string | string[] | undefined> }, caller: Caller | null): boolean {
  if (req.headers['x-ah-session'] !== undefined) return false;
  const hub = decision.getStore();
  return hub ? hub.person === true : signedIn(caller) !== null;
}

/** Who asks, as well as ah can tell: what may be decided by it, and what the audit log says. */
export type Asker =
  /** Signed in on a device of theirs: a browser, or the app. */
  | { kind: 'person'; device: string | null }
  /** The app's preview web view: a session's dev server draws the page, so what it asks is anyone's. */
  | { kind: 'preview'; device: string }
  /** Sign-in is turned off: nobody can say who they are, and what a person decides is decided by whoever asks. */
  | { kind: 'open' }
  | { kind: 'session'; uid: string }
  /** This host's own token and no session named: the owner's terminal, or any program of theirs. An agent's shell without its identity looks the same. */
  | { kind: 'terminal' }
  | { kind: 'token'; name: string }
  | { kind: 'unknown' };

const callers = new WeakMap<object, Caller | null>();
/** Kept for the request's life, for whoever asks who it's from (`askerOf`). */
export const calledBy = (req: object, caller: Caller | null) => void callers.set(req, caller);

/** Requests that name a session this ah has no record of (`stranger`). */
const strangers = new WeakSet<object>();
/** A session named that ah doesn't know: nobody known, though what it may reach is still checked as a session's. */
export const stranger = (req: object) => void strangers.add(req);
/** The session that asks, when it's one ah knows: whose name goes on what it says. */
export const sessionAsking = (req: Parameters<typeof actorUid>[0] & object): string | null => (strangers.has(req) ? null : actorUid(req));

export function askerOf(req: { headers: Record<string, string | string[] | undefined> }): Asker {
  const uid = actorUid(req);
  if (uid) return strangers.has(req) ? { kind: 'unknown' } : { kind: 'session', uid };
  if (req.headers['x-ah-session'] !== undefined) return { kind: 'unknown' };
  const hub = decision.getStore();
  if (hub) return hub.person ? { kind: 'person', device: hub.device ?? null } : hub.open ? { kind: 'open' } : { kind: 'unknown' };
  const caller = callers.get(req);
  if (!caller) return { kind: 'unknown' };
  if (caller.kind === 'open') return { kind: 'open' };
  if (caller.kind === 'session') return { kind: signedIn(caller) ? 'person' : 'preview', device: caller.session.label };
  return caller.token.id === 'local' ? { kind: 'terminal' } : { kind: 'token', name: caller.token.name };
}

/** Whether what only the owner may decide is decided by this: a person signed in, or anyone where sign-in is off. */
export const ownerAsks = (req: Parameters<typeof askerOf>[0]): boolean => ['person', 'open'].includes(askerOf(req).kind);

/** Whether ah can't say who asks: no session named, and no person signed in where sign-in is on. */
export const nobodyKnown = (req: Parameters<typeof askerOf>[0]): boolean => !['person', 'open', 'session'].includes(askerOf(req).kind);

/** Who asks, as it's kept in a row (envelope.ts `saysOf` reads it). `local`: this host's own token and no session named. */
export function callerTag(req: Parameters<typeof askerOf>[0]): string {
  const asker = askerOf(req);
  switch (asker.kind) {
    case 'session': return `session:${asker.uid}`;
    case 'person': return `device:${asker.device ?? ''}`;
    case 'preview': return `preview:${asker.device}`;
    case 'token': return `token:${asker.name}`;
    case 'terminal': return 'local';
    default: return asker.kind;
  }
}

/** Whose words a request carries, for what sends them (`Core.send`): the owner's, the session's that asks, or nobody ah can name's. */
export const saysWho = (req: Parameters<typeof askerOf>[0]): Says => saysOf(callerTag(req));

export function assertOwner(req: Parameters<typeof askerOf>[0], what: string): void {
  if (!ownerAsks(req)) throw new HttpError(403, yoursOnly(what), PERSON_ONLY);
}

/**
 * `ownerAsks`, for an answer that has to be somebody's: a hub whose sign-in is off can't say whose it is, so where people do
 * sign in it's nobody's, and one it says is a person's names their device. With sign-in off here too, whoever asks decides.
 */
export const ownerKnown = (req: Parameters<typeof askerOf>[0]): boolean => {
  const hub = decision.getStore();
  return ownerAsks(req) && (!hub || callers.get(req)?.kind === 'open' || (hub.person === true && !!hub.device));
};

/** `assertOwner`, by `ownerKnown`. Read on the hub: "here" is there. */
export function assertOwnerKnown(req: Parameters<typeof askerOf>[0], what: string): void {
  if (ownerKnown(req)) return;
  throw new HttpError(403, askerOf(req).kind === 'open' ? 'sign-in is off here, so that machine can’t tell it’s you: turn it on and sign in here, or agree on that machine itself' : yoursOnly(what), PERSON_ONLY);
}

/** That person's device, by its name in Settings → Security: what's kept of who said yes. Null when it's no person, or an older hub doesn't say which. */
export function personDevice(req: { headers: Record<string, string | string[] | undefined> }, caller: Caller | null): string | null {
  if (!byPerson(req, caller)) return null;
  const hub = decision.getStore();
  return hub ? (hub.device ?? null) : (signedIn(caller)?.label ?? null);
}

/** Extracts the per-session launch secret from `X-AH-Session-Token` (when present). */
export function actorToken(req: { headers: Record<string, string | string[] | undefined> }): string | null {
  const raw = req.headers['x-ah-session-token'];
  const s = typeof raw === 'string' ? raw.trim() : '';
  return /^[A-Za-z0-9_-]{16,128}$/.test(s) ? s : null;
}
