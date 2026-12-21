// What a session on a joined host may ask of its hub (docs/spec/20-one-house.md, HSE-4). It
// runs `ah` and its MCP tools against its own machine's ah, as any session does; that ah checks
// the session's secret, and passes on the requests listed here with the session's uid. The hub
// takes the uid only from the host that session runs on, then answers as it would one of its
// own sessions: the same routes, the same supervision. Nothing else crosses, and what isn't
// allowed or can't be asked is an error, never done as you instead.
import type { IncomingMessage } from 'node:http';
import type { SessionRecord } from '../registry.ts';
import { HostError } from './store.ts';

export type Ask = { uid: string; method: string; path: string; body: string | null };

const ID = '[\\w:.%-]{1,200}';
const SESSION = '/api/sessions/[\\w:.-]{1,80}';

/** Asked over the connection itself: small both ways. */
const CALLS: ReadonlyArray<[string, RegExp]> = [
  ['GET', /^\/api\/hosts$/],
  ['GET', new RegExp(`^/api/spaces(?:/${ID}/(?:context|preferences|memory|brief))?$`)],
  ['PUT', new RegExp(`^/api/spaces/${ID}/memory/${ID}$`)],
  ['DELETE', new RegExp(`^/api/spaces/${ID}/memory/${ID}$`)],
  ['POST', new RegExp(`^/api/spaces/${ID}/knowledge/promote$`)],
  // The file itself is fetched by the hub, which is told what it's `offer`ed as (main.ts).
  ['POST', new RegExp(`^/api/spaces/${ID}/artifacts$`)],
  ['GET', new RegExp(`^/api/notes(?:/${ID})?$`)],
  ['PUT', new RegExp(`^/api/notes/${ID}$`)],
  ['GET', new RegExp(`^/api/fleet/(?:tasks|mailbox)(?:/${ID})?$`)],
  ['POST', new RegExp(`^/api/fleet/(?:tasks|mailbox)(?:/${ID}/ack)?$`)],
  ['PATCH', new RegExp(`^/api/fleet/tasks/${ID}$`)],
  ['DELETE', new RegExp(`^/api/fleet/(?:tasks|mailbox)/${ID}$`)],
  ['GET', new RegExp(`^/api/jobs(?:/runs)?(?:/${ID})?$`)],
  ['POST', new RegExp(`^/api/jobs(?:/${ID}/(?:cancel|pause|resume|run))?$`)],
  ['PATCH', new RegExp(`^/api/jobs/${ID}$`)],
  ['POST', new RegExp(`^/api/jobs/(?:ask|runs/${ID}/withdraw)$`)],
  ['GET', /^\/api\/notices$/],
  ['POST', /^\/api\/notices$/],
  ['POST', /^\/api\/windows$/],
  ['GET', new RegExp(`^${SESSION}/(?:queue|commands|branches|pull)$`)],
  ['POST', new RegExp(`^${SESSION}/(?:send|answer|choose|gate|questions|interrupt|switch|mode|settings|resume|terminate|forward|pin|move)$`)],
  ['POST', new RegExp(`^${SESSION}/queue/[\\w-]{1,40}/(?:move|send-now)$`)],
  ['DELETE', new RegExp(`^${SESSION}/queue(?:/[\\w-]{1,40})?$`)],
  ['PUT', new RegExp(`^${SESSION}/(?:name|space|supervision)$`)],
];

/** Answered over a socket of its own: long-lived, or as large as a state or a conversation is. */
const STREAMS: ReadonlyArray<[string, RegExp]> = [
  ['GET', /^\/api\/(?:state|events)$/],
  ['GET', new RegExp(`^${SESSION}/(?:feed|capture|changes|subagents)$`)],
  ['GET', new RegExp(`^/api/portable/conversations/${ID}$`)],
];

/** How a request of a session's crosses to the hub, or null: it doesn't. `path` without its query. */
export function crosses(method: string, path: string): 'call' | 'stream' | null {
  // A path that says ".." once decoded names something other than what it matched as.
  if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)|%2f/i.test(path)) return null;
  const is = ([m, re]: [string, RegExp]) => m === method && re.test(path);
  return CALLS.some(is) ? 'call' : STREAMS.some(is) ? 'stream' : null;
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** A host's frame as an ask, checked; null when it isn't one. */
export function parseAsk(f: Record<string, unknown>): Ask | null {
  const { uid, method, path, body } = f;
  if (typeof uid !== 'string' || !/^[\w-]{1,40}$/.test(uid)) return null;
  if (typeof method !== 'string' || !METHODS.has(method)) return null;
  if (typeof path !== 'string' || !path.startsWith('/api/') || path.length > 4096 || /[\s#\\]/.test(path)) return null;
  if (!(body === null || typeof body === 'string')) return null;
  return { uid, method, path, body };
}

/** The asks this process is answering for a host: their session was vouched for by it, and needs no secret here. */
export const vouched = new WeakSet<IncomingMessage>();

export type HubSide = {
  get: (ref: string) => SessionRecord | undefined;
  /** This ah's own address, and what marks a request as one of these (main.ts). */
  local: () => { origin: string; headers: Record<string, string> };
};

const refused = (message: string) => new HostError(403, message, 'unsupported_on_host');

/**
 * A shell is a command line. A session types into one on its own machine only: one that took
 * over a joined host must not reach the others through it.
 */
function shellElsewhere(d: HubSide, hostId: string, ask: Ask, path: string): void {
  if (ask.method === 'GET') return;
  const about = path.match(/^\/api\/sessions\/([\w:.-]{1,80})\//)?.[1];
  const rec = about ? d.get(about) : undefined;
  const elsewhere = (id: unknown) => id !== hostId;
  if (rec && rec.harness === 'shell' && elsewhere(rec.hostId)) throw refused("a session can't use a shell on another machine");
  if (path !== '/api/windows' && path !== '/api/jobs' && !path.startsWith('/api/jobs/')) return;
  let body: Record<string, any> = {};
  try {
    body = JSON.parse(ask.body ?? '{}') ?? {};
  } catch {}
  // Scheduled work starts sessions on the hub; a scheduled message can name a shell there.
  const starts = [body, body.action, body.action?.then].filter((x) => x && typeof x === 'object');
  for (const s of starts) {
    if (s.preset === 'shell' && (path !== '/api/windows' || elsewhere(s.placement?.hostId ?? hostId))) throw refused("a session can't start a shell on another machine");
    const target = typeof s.target === 'string' ? d.get(s.target) : undefined;
    if (target?.harness === 'shell' && elsewhere(target.hostId)) throw refused("a session can't use a shell on another machine");
  }
}

/** Answers one, as the session that asked. A DomainError when it may not be asked. */
export async function answerAsk(d: HubSide, hostId: string, ask: Ask, signal?: AbortSignal): Promise<Response> {
  const path = ask.path.split('?')[0];
  if (!crosses(ask.method, path)) throw new HostError(501, "a session on another host can't do that yet", 'unsupported_on_host');
  const rec = d.get(ask.uid);
  if (!rec || rec.id !== ask.uid || rec.hostId !== hostId || (rec.lifecycle !== 'live' && rec.lifecycle !== 'starting')) throw new HostError(403, 'unknown session', 'invalid_session_token');
  // A host can say it runs anything. Only one this House started there asks it for something.
  if (rec.meta['ah.stranger'] === true) throw new HostError(403, 'this session wasn’t started from this House, so it can’t use it', 'invalid_session_token');
  shellElsewhere(d, hostId, ask, path);
  const { origin, headers } = d.local();
  return fetch(origin + ask.path, {
    method: ask.method,
    headers: { ...headers, 'x-ah-session': ask.uid, 'x-ah': '1', origin, 'accept-encoding': 'identity', ...(ask.body === null ? {} : { 'content-type': 'application/json' }) },
    body: ask.method === 'GET' ? undefined : (ask.body ?? undefined),
    redirect: 'manual',
    signal,
  });
}
