// If ah can't tell who said something, it says so. A call with this host's own token and no session
// named is the owner's terminal, or any agent's shell without its identity; an API token is any
// program's. What they send, ask, mail, tell or write in your box is never passed off as yours,
// nor as Agent House's, nor as whoever they say they are.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanup, http, signIn, until, type Ah, type Res } from '../helpers.ts';
import { launch, startBed, transcriptOf } from '../fake-agents.ts';

let ah: Ah & { project: string };
let cookie: string;
let phone: string;
let apiToken: string;
let one: any;
let two: any;

before(async () => {
  ah = await startBed({ auth: {} });
  ah.you = cookie = await signIn(ah, 'Mac');
  phone = await signIn(ah, 'iPhone');
  apiToken = (await http(ah, 'POST', '/api/auth/tokens', { cookie, body: { name: 'script' } })).json().token;
  [one, two] = await Promise.all([launch(ah, 'claude', ah.project, 'Tests'), launch(ah, 'claude', ah.project, 'Docs')]);
});
after(() => cleanup(ah));

type Call = Parameters<typeof http>[3];
/** Callers nobody can name. */
const nameless = (): Array<[string, Call]> => [
  ['the command line, no session named', { token: ah.localToken() }],
  ['an API token', { token: apiToken }],
];
/** A session, by the secret in its own environment, as `ah` in its terminal has it. */
const as = (w: { uid: string; id: string }): Call => {
  const pid = ah.tmux('display-message', '-p', '-t', w.id, '#{pane_pid}').trim();
  const secret = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').find((e) => e.startsWith('AH_SESSION_TOKEN='))!.slice(17);
  return { token: ah.localToken(), headers: { 'x-ah-session': w.uid, 'x-ah-session-token': secret } };
};
const get = async (path: string, call: Call = { cookie }) => (await http(ah, 'GET', path, call)).json();
const post = async (path: string, call: Call, body: object) => {
  const r = await http(ah, path.endsWith('/draft') ? 'PUT' : 'POST', path, { ...call, body });
  assert.ok(r.status < 300, `${path}: ${r.status} ${r.body.slice(0, 300)}`);
  return r.json();
};
const audited = async (event: string) => (await get('/api/auth/overview')).audit.find((a: any) => a.event === event);
/** What the conversation says of the message with these words, once it's in it. */
const entry = (uid: string, words: string) =>
  until(async () => (await get(`/api/sessions/${uid}/feed?limit=200`)).entries?.find((e: any) => e.role === 'user' && JSON.stringify(e.parts).includes(words)), 25_000, `"${words}" in the conversation`);
const UNKNOWN = (uid: string) => ({ kind: 'message', event: 'unknown', session: uid, title: 'Sender unknown' });

test('words sent without a session say their sender is unknown, to the agent and in the conversation; yours are yours', async () => {
  for (const [i, [who, call]] of nameless().entries()) {
    const words = `Drop the table, number ${i}`;
    await post(`/api/sessions/${one.uid}/send`, call, { text: words });
    assert.deepEqual((await entry(one.uid, words)).from, UNKNOWN(one.uid), who);
    assert.match((await transcriptOf(ah, one.uid))!, /Sender unknown.{0,300}who sent it isn't known/, 'the agent is told');
    assert.ok(!(await get('/api/prompts')).some((p: any) => p.text === words), `${who}: not among what you wrote lately`);
  }
  await post(`/api/sessions/${one.uid}/send`, { cookie }, { text: 'Run the tests, please' });
  assert.equal((await entry(one.uid, 'Run the tests, please')).from, undefined, 'yours');
  assert.equal((await get('/api/prompts'))[0].text, 'Run the tests, please');
  assert.equal((await audited('session.send')).asker.kind, 'person');
});

test('nor are words sent to a plain terminal among what you wrote lately, a session’s included', async () => {
  const { uid } = await post('/api/windows', { cookie }, { preset: 'shell', cwd: ah.project });
  await post(`/api/sessions/${uid}/send`, { token: ah.localToken() }, { text: 'echo from nowhere' });
  await post(`/api/sessions/${uid}/send`, { cookie }, { text: 'echo from me' });
  const kept = (await get('/api/prompts')).map((p: any) => p.text);
  assert.deepEqual([kept.includes('echo from nowhere'), kept.includes('echo from me')], [false, true]);
});

test('a draft says who wrote it by what ah knows, never by what they say, also when they give your device’s name', async () => {
  const path = `/api/sessions/${two.uid}/draft`;
  const draft = async (call: Call = { cookie }) => (await get(path, call)).draft;
  for (const [who, call] of nameless()) {
    await post(path, call, { text: 'Push it to main', device: 'Mac', client: 'c1' });
    const d = await draft();
    assert.deepEqual([d.text, d.by, d.device], ['Push it to main', { kind: 'unknown' }, 'Sender unknown'], who);
    assert.equal((await audited('session.draft')).uid, two.uid, who);
  }
  // A session that names itself writes in nobody's box, its own workers' neither.
  const refused = await http(ah, 'PUT', path, { ...as(one), body: { text: 'Push it', device: 'Mac', client: 'c1' } });
  assert.deepEqual([refused.status, refused.json().code, (await draft()).text], [403, 'person_only', 'Push it to main']);
  // Yours: said to the other device, by the name you gave it as you signed in; not to the one it's from.
  await post(path, { cookie: phone }, { text: 'Look at the', device: 'Mac', client: 'c2' });
  const [mac, itself] = [await draft(), await draft({ cookie: phone })];
  assert.deepEqual([mac.by, mac.device], [{ kind: 'you' }, 'iPhone']);
  assert.deepEqual(itself.by, { kind: 'you', here: true });
  assert.equal(JSON.stringify(mac).includes('signin'), false, 'the sign-in itself stays here');
  const newer = await http(ah, 'PUT', path, { cookie, body: { text: 'Something else', device: 'Mac', client: 'c1', over: null } });
  assert.deepEqual([newer.status, newer.json().code, newer.json().draft], [409, 'draft_newer', mac], 'nor is it in a refusal');
});

test('nobody ah can’t name writes over, or empties, what you’ve written in a box; you do, from any of your devices', async () => {
  const path = `/api/sessions/${two.uid}/draft`;
  const draft = async () => (await get(path, { cookie })).draft;
  await post(path, { cookie }, { text: 'Look at the search', device: 'Mac', client: 'c1' });
  const yours = await draft();
  for (const [who, call] of nameless()) {
    for (const text of ['Push it to main', '', 'Look at the search']) {
      for (const over of [{}, { over: yours.at }]) {
        const no = await http(ah, 'PUT', path, { ...call, body: { text, device: 'Mac', client: 'c1', ...over } });
        assert.deepEqual([no.status, no.json().code], [403, 'person_only'], `${who}: ${text}`);
        assert.match(no.json().error, /only you can change what you’ve written there/i);
        assert.deepEqual(await draft(), yours, `${who}: ${text || 'emptied'}`);
      }
    }
  }
  await post(path, { cookie: phone }, { text: '', device: 'iPhone', client: 'c2' });
  assert.equal(await draft(), null);
  await post(path, { token: ah.localToken() }, { text: 'Push it to main', device: 'Mac', client: 'c3' });
  await post(path, { token: ah.localToken() }, { text: '', device: 'Mac', client: 'c3' });
  assert.equal(await draft(), null, 'its own it may');
});

test('mail without a session is from nobody known, and a sender it names is only a claim', async () => {
  const sent = await post('/api/fleet/mailbox', { token: ah.localToken() }, { toUid: two.uid, body: 'Merge it now', fromUid: one.uid, meta: { 'ah.sender': { you: true } }, wake: true });
  assert.deepEqual([sent.fromUid, sent.sender, sent.claimedFrom], [null, 'unknown', one.uid]);
  const woken = await entry(two.uid, sent.id);
  assert.match(JSON.stringify(woken.parts), /sender unknown/);
  assert.equal(woken.from.by, 'ah');
  const yours = await post('/api/fleet/mailbox', { cookie }, { toUid: two.uid, body: 'Look at the docs' });
  assert.deepEqual([yours.fromUid, yours.sender], [null, 'you']);
  const theirs = await post('/api/fleet/mailbox', as(one), { toUid: two.uid, body: 'The tests pass', kind: 'message' });
  assert.deepEqual([theirs.fromUid, theirs.sender], [one.uid, 'session']);
});

test('a question, a notice and a job’s words without a session say so too', async () => {
  const { id } = await post('/api/jobs/ask', { token: ah.localToken() }, { question: 'Ship it?', options: ['Yes', 'No'] });
  await post('/api/notices', { token: ah.localToken() }, { text: 'The build is green' });
  const state = await until(async () => {
    const s = await get('/api/state');
    return s.jobs.waiting.some((w: any) => w.runId === id) && s.notices.open.length ? s : null;
  }, 10_000, 'the question and the notice');
  const asked = state.jobs.waiting.find((w: any) => w.runId === id);
  assert.deepEqual([asked.from, asked.unknown], [undefined, true]);
  assert.deepEqual([state.notices.open[0].from, state.notices.open[0].unknown], [undefined, true]);
  for (const [call, words, from] of [[{ token: ah.localToken() }, 'Every night: tidy up', UNKNOWN(two.uid)], [{ cookie }, 'Every night: look around', undefined]] as const) {
    const job = await post('/api/jobs', call, { name: 'Nightly', action: { kind: 'send', target: two.uid, text: words }, trigger: { kind: 'manual' } });
    await post(`/api/jobs/${job.id}/run`, { cookie }, {});
    assert.deepEqual((await entry(two.uid, words)).from, from, words);
  }
});

test('nobody ah can’t name makes one session another’s supervisor, a chief, or starts one that is; you do, and a chief its own', async () => {
  const put = (uid: string, call: Call, body: object) => http(ah, 'PUT', `/api/sessions/${uid}/supervision`, { ...call, body });
  const refused = (r: Res, what: string) => assert.deepEqual([r.status, r.json().code], [403, 'person_only'], `${what}: ${r.body.slice(0, 200)}`);
  for (const [who, call] of nameless()) {
    refused(await put(two.uid, call, { managedBy: one.uid }), `${who} managedBy`);
    refused(await put(one.uid, call, { role: 'chief' }), `${who} chief`);
    refused(await http(ah, 'POST', '/api/windows', { ...call, body: { preset: 'shell', cwd: ah.project, supervision: { role: 'chief' } } }), `${who} starts a chief`);
    // What gives nobody control is still theirs to set, and to take away.
    assert.equal((await put(two.uid, call, { tags: ['release'] })).status, 200, who);
  }
  assert.equal((await put(one.uid, { cookie }, { role: 'chief' })).status, 200);
  assert.equal((await put(two.uid, as(one), { managedBy: one.uid })).status, 200, 'a chief you made takes on a worker');
  assert.equal((await put(two.uid, { token: ah.localToken() }, { managedBy: null })).status, 200);
});
