import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ExternalLedger } from '../external/ledger.ts';
import type { ExternalRegistry } from '../external/service.ts';
import { signedIn, type Caller } from '../auth.ts';
import { askerOf, HttpError, readBody, readJson, send } from '../http.ts';
import { route, type Audit, type Ctx, type Route } from './router.ts';

export type ExternalDeps = { external: ExternalRegistry; audit: Audit; ledger: ExternalLedger };

export function externalRoutes({ external, audit, ledger }: ExternalDeps): Route[] {
  function owner({ req, caller }: Ctx) {
    const who = askerOf(req);
    if (!external.enabled()) throw new HttpError(404, 'not found');
    if (!signedIn(caller) || who.kind !== 'person' || !who.device?.trim() ||
        req.headers['x-ah-session-token'] !== undefined) throw new HttpError(403, 'sign in on this host to manage outside agents', 'person_only');
    return who.device;
  }
  function session({ req }: Ctx) {
    const who = askerOf(req);
    if (!external.enabled()) throw new HttpError(404, 'not found');
    if (who.kind !== 'session') throw new HttpError(403, 'only the session an outside agent wrote to may answer it', 'session_only');
    return who.uid;
  }
  return [
    route('GET', /^\/api\/external\/session\/threads$/, async c => {
      send(c.res, 200, { threads: await ledger.threadsForTarget(session(c)) });
    }),
    route('POST', /^\/api\/external\/threads\/([\w-]{1,40})\/session-reply$/, async c => {
      const uid = session(c);
      const result = await ledger.sessionReply(c.m[1], uid, await readJson(c.req, 131072));
      audit(c.req, 'external.session-reply', { id: result.id, threadId: result.threadId });
      send(c.res, 200, result);
    }),
    route('GET', /^\/api\/external\/agents\/([\w-]{1,40})\/thread$/, async c => {
      owner(c);
      const q = c.url.searchParams;
      const messages = await ledger.thread(c.m[1], q.get('targetUid'), Number(q.get('before') ?? Number.MAX_SAFE_INTEGER));
      send(c.res, 200, { messages });
    }),
    route('POST', /^\/api\/external\/threads\/([\w-]{1,40})\/reply$/, async c => {
      const device = owner(c);
      const result = await ledger.reply(c.m[1], device, await readJson(c.req, 131072));
      audit(c.req, 'external.reply', { id: result.id, threadId: result.threadId });
      send(c.res, 200, result);
    }),
    route('GET', /^\/api\/external\/agents$/, async c => {
      owner(c);
      send(c.res, 200, await external.list());
    }),
    route('POST', /^\/api\/external\/codes$/, async c => {
      const result = await external.code(owner(c));
      audit(c.req, 'external.code');
      send(c.res, 200, result);
    }),
    route('POST', /^\/api\/external\/requests\/([\w-]{1,40})\/(approve|deny)$/, async c => {
      const device = owner(c);
      const [, id, action] = c.m;
      const body = await readJson(c.req);
      if (action === 'approve' && !Array.isArray(body.spaceIds) && body.allSpaces !== true) throw new HttpError(400, 'choose the Spaces to grant');
      const result = await external.decide(id, device, action === 'approve' ? body : null);
      audit(c.req, `external.${action}`, { id, agentId: result.agentId });
      send(c.res, 200, result);
    }),
    route('PUT', /^\/api\/external\/agents\/([\w-]{1,40})\/grants$/, async c => {
      const device = owner(c);
      const agentId = c.m[1];
      const result = await external.grants(agentId, device, await readJson(c.req));
      audit(c.req, 'external.grants', { agentId });
      send(c.res, 200, result);
    }),
    route('POST', /^\/api\/external\/agents\/([\w-]{1,40})\/(pause|resume|revoke)$/, async c => {
      const device = owner(c);
      const [, agentId, action] = c.m;
      const result = await external.change(agentId, device, action);
      audit(c.req, `external.${action}`, { agentId });
      send(c.res, 200, result);
    }),
  ];
}

// Separate from ordinary route dispatch. Nothing here can become a Caller.
const agentHeaders = ['x-ah-agent', 'x-ah-key', 'x-ah-time', 'x-ah-request-id', 'x-ah-signature'];
export function agentFacts(req: IncomingMessage) {
  const h = req.headers;
  const agent = agentHeaders.some(name => h[name] !== undefined);
  const code = h['x-ah-registration-code'] !== undefined;
  const session = h['x-ah-session'] !== undefined || h['x-ah-session-token'] !== undefined;
  return { agent, code, session, mixed: session || h.authorization !== undefined || (agent && code) };
}

function header(req: IncomingMessage, name: string) {
  const value = req.headers[name];
  if (typeof value !== 'string' || !value || value.includes(',')) throw new HttpError(401, 'agent credentials not accepted', 'agent_unauthorized');
  return value;
}

export async function agentApi(req: IncomingMessage, res: ServerResponse, external: ExternalRegistry, ledger: ExternalLedger) {
  const time = header(req, 'x-ah-time');
  if (!/^\d{1,12}$/.test(time)) throw new HttpError(401, 'agent credentials not accepted', 'agent_unauthorized');
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  const result = await external.dispatch({
    agentId: header(req, 'x-ah-agent'), keyId: header(req, 'x-ah-key'), requestId: header(req, 'x-ah-request-id'),
    method: req.method!, path: req.url!, at: Number(time), signature: header(req, 'x-ah-signature'),
  }, await readBody(req, req.method === 'POST' ? 131072 : 0), ledger, abort.signal);
  send(res, 200, result);
}

export async function registerApi(req: IncomingMessage, res: ServerResponse, caller: Caller | null, { external, audit }: ExternalDeps) {
  const token = caller?.kind === 'token' ? caller.token.id : null;
  const code = token ? undefined : header(req, 'x-ah-registration-code');
  if (req.url === '/api/agent/v1/register/challenge') return send(res, 200, await external.challenge(token, code));
  if (req.url !== '/api/agent/v1/register') throw new HttpError(403, 'forbidden');
  const result = await external.request(await readJson(req, 16384), token, code);
  audit(req, 'external.request', { id: result.id, agentId: result.agentId });
  send(res, 202, result);
}
