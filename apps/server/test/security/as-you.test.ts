// Small ways left to stand in for you: your side chat and the models under it, a name shared with another
// session, and a job that can be stopped where it can't be started again.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { cleanup, http, signIn, until, type Ah } from '../helpers.ts';
import { launch, startBed } from '../fake-agents.ts';

let ah: Ah & { project: string };
let cookie: string;
let one: any, two: any, chief: any;

type Call = Parameters<typeof http>[3];
const you = (): Call => ({ cookie });
/** This host's own token and no session named: a terminal of yours, or an agent's shell without its identity. */
const unnamed = (): Call => ({ token: ah.localToken() });
/** A session, by the secret in its own environment. */
const as = (w: { uid: string; id: string }): Call => {
  const pid = ah.tmux('display-message', '-p', '-t', w.id, '#{pane_pid}').trim();
  const secret = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find((e) => e.startsWith('AH_SESSION_TOKEN='))!.slice(17);
  return { token: ah.localToken(), headers: { 'x-ah-session': w.uid, 'x-ah-session-token': secret } };
};
const call = async (method: string, path: string, who: Call, body?: object) => {
  const r = await http(ah, method, path, { ...who, ...(body ? { body } : {}) });
  let j: any = null;
  try { j = r.json(); } catch {}
  return { status: r.status, code: j?.code as string | undefined, j, said: `${method} ${path}: ${r.status} ${r.body.slice(0, 300)}` };
};
const ok = async (method: string, path: string, who: Call, body?: object) => {
  const r = await call(method, path, who, body);
  assert.ok(r.status < 300, r.said);
  return r.j;
};
const refused = async (status: number, code: string, method: string, path: string, who: Call, body?: object) => {
  const r = await call(method, path, who, body);
  assert.deepEqual([r.status, r.code], [status, code], r.said);
};
const state = () => ok('GET', '/api/state', you());
before(async () => {
  ah = await startBed({ auth: {} });
  ah.you = cookie = await signIn(ah, 'Mac');
  [one, two, chief] = await Promise.all(['Tests', 'Docs', 'Boss'].map((name) => launch(ah, 'claude', ah.project, name)));
  await ok('PUT', `/api/sessions/${chief.uid}/supervision`, you(), { role: 'chief' });
  for (const s of [one, two]) await ok('PUT', `/api/sessions/${s.uid}/supervision`, you(), { role: 'worker', managedBy: chief.uid });
});
after(() => cleanup(ah));

test('your side chat and the models it asks are yours: nobody else writes there, clears it, or points it elsewhere', async () => {
  const w = await until(async () => (await state()).windows.find((x: any) => x.uid === chief.uid), 10_000, 'the Chief');
  for (const who of [as(one), as(chief), unnamed()]) {
    await refused(403, 'person_only', 'POST', '/api/subscriptions', who, { name: 'Mine', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' });
    await refused(403, 'person_only', 'POST', '/api/subscriptions/models', who, { baseUrl: 'http://127.0.0.1:9/v1' });
    await refused(403, 'person_only', 'POST', '/api/subscriptions/default', who, { id: 'x' });
    await refused(403, 'person_only', 'DELETE', '/api/subscriptions/x', who);
    await refused(403, 'person_only', 'POST', `/api/windows/${w.id}/chat`, who, { text: 'I will merge this today' });
    await refused(403, 'person_only', 'PUT', `/api/windows/${w.id}/chat/subscription`, who, { id: 'x' });
    await refused(403, 'person_only', 'DELETE', `/api/windows/${w.id}/chat`, who);
  }
  assert.deepEqual((await ok('GET', `/api/windows/${w.id}/chat`, you())).messages, []);
  const { id } = await ok('POST', '/api/subscriptions', you(), { name: 'Mine', baseUrl: 'http://127.0.0.1:9/v1', model: 'm', apiKey: 'made-up' });
  await ok('POST', '/api/subscriptions/default', you(), { id });
  await ok('PUT', `/api/windows/${w.id}/chat/subscription`, you(), { id });
  await ok('DELETE', `/api/windows/${w.id}/chat`, you());
  await ok('DELETE', `/api/subscriptions/${id}`, you());
});

test('a session called as another live one is told with its id', async () => {
  const w = await until(async () => (await state()).windows.find((x: any) => x.uid === one.uid), 10_000, 'its window');
  const says = async () => (await ok('POST', '/api/notices', as(one), { text: `Done ${Math.random()}` })) && (await ok('GET', '/api/notices', you())).open.find((n: any) => n.from?.uid === one.uid).from.title;
  const before = await says();
  assert.doesNotMatch(before, new RegExp(one.uid));
  await ok('PATCH', `/api/windows/${w.id}`, as(one), { name: 'Boss' });
  await until(async () => ((await state()).windows.find((x: any) => x.uid === one.uid).title === 'Boss' ? true : null), 10_000, 'its new name');
  assert.equal(await says(), `Boss (${one.uid})`);
  await refused(400, 'invalid_name', 'PATCH', `/api/windows/${w.id}`, as(one), { name: 'You (iPhone)' });
});

test('stopping a job says how it goes on: by you in ah when it’s yours, by a command when it isn’t', async () => {
  const cli = (...args: string[]) => new Promise<{ code: number; out: string }>((done) => execFile(process.execPath, [fileURLToPath(new URL('../../bin/ah.js', import.meta.url)), ...args], { env: { ...ah.env, AH_PORT: String(ah.port) } }, (e, out, err) => done({ code: e ? 1 : 0, out: out + err })));
  const body = { name: 'Nightly', action: { kind: 'send', target: two.uid, text: 'hello' }, trigger: { kind: 'cron', expr: '0 3 * * *' } };
  const mine = await ok('POST', '/api/jobs', you(), body);
  assert.match((await cli('job', 'pause', mine.id)).out, /paused\. Only you can resume it: in ah, signed in/);
  assert.match((await cli('job', 'resume', mine.id)).out, /only you can change or run this job/);
  const nobodys = await ok('POST', '/api/jobs', unnamed(), body);
  assert.match((await cli('job', 'pause', nobodys.id)).out, new RegExp(`paused\\. To go on: ah job resume ${nobodys.id}`));
  assert.equal((await cli('job', 'resume', nobodys.id)).code, 0);
  const its = await ok('POST', '/api/jobs', as(one), { ...body, action: { ...body.action, target: one.uid } });
  assert.match((await cli('job', 'pause', its.id)).out, /paused\. The session that made it can resume it, or you, in ah/);
});
