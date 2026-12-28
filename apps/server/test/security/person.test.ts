// Only a signed-in person decides what's the owner's to decide. A call with this host's own token and
// no session named is the owner's terminal, or any agent's shell without its identity: ah can't tell
// which, so nothing that's theirs is decided by it, nor by an API token, nor by a session.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PRESETS } from '../../server/config.ts';
import { cleanup, http, signIn, startAh, tellsOf, until, type Ah, type Res } from '../helpers.ts';
import { fakePresets } from '../fake-agents.ts';
import { identityOf, startHouse } from '../hosts-bed.ts';

const path = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const screen = (name: string) => path(`../../server/fixtures/permission/claude-2.1.358-${name}.txt`);

let ah: Ah;
let cookie: string;
/** The app's sign-in: its device key, enrolled as the app does it. */
let app: string;
let apiToken: string;
/** Where the stand-in agents write the keys they get. */
let logs: string;

async function enrollApp(): Promise<string> {
  const { code } = (await http(ah, 'POST', '/api/auth/code', { cookie, body: {} })).json();
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]).toString('base64url');
  const { challengeId, challenge, host } = (await http(ah, 'POST', '/api/auth/native/enroll/options', { origin: null, body: { code } })).json();
  const message = Buffer.from(['ah-native-enroll-v1', challenge, host, point, 'iPhone'].join('\n'), 'utf8');
  const signature = sign('sha256', message, { key: privateKey, dsaEncoding: 'der' }).toString('base64url');
  const r = await http(ah, 'POST', '/api/auth/native/enroll/verify', { origin: null, body: { challengeId, publicKey: point, label: 'iPhone', signature } });
  assert.equal(r.status, 200, r.body);
  return r.json().token;
}

const claude = (program: string, log: string, ...screens: string[]) => ({
  id: 'claude',
  name: 'Claude',
  command: ['exec', process.execPath, program, log, ...screens].join(' '),
  match: '^claude$',
  approveKeys: ['Enter'],
  denyKeys: ['Escape'],
  modes: [{ id: 'default', name: 'Ask' }, { id: 'yolo', name: 'YOLO', args: ['--yolo'], dangerous: true }],
});
/** Agents' own folder questions, as they drew them. */
const TRUST = [['claude', 'trust-claude-1'], ['codex', 'trust-codex-1-git'], ['gemini', 'trust-agy-1'], ['grok', 'trust-grok-1']] as const;
before(async () => {
  // A program of its own name: what runs in a window says which agent it is.
  logs = mkdtempSync(join(tmpdir(), 'ah-asker-'));
  const asker = join(logs, 'asker.js');
  const drawn = join(logs, 'claude.js');
  copyFileSync(path('../fixtures/drawn-dialog.js'), drawn);
  const forced = join(logs, 'forced.txt');
  writeFileSync(forced, readFileSync(screen('command-80x24'), 'utf8').replaceAll('mkdir -p build/x && cp README.md build/x/', 'git push --force origin main'));
  // The same, taller than its window: what stands over its question is gone, its line too.
  const cut = join(logs, 'cut.txt');
  const rows = readFileSync(forced, 'utf8').split('\n');
  writeFileSync(cut, [' │ && git push --force origin main', ...rows.slice(rows.findIndex((l) => /Do you want to proceed/.test(l)) - 1)].join('\n'));
  copyFileSync(path('../fixtures/picker.js'), asker);
  for (const [agent] of TRUST) copyFileSync(path('../fixtures/drawn-dialog.js'), join(logs, `trusts-${agent}.js`));
  ah = await startAh({
    idleAfter: 4,
    presets: [
      { ...claude(drawn, join(logs, 'keys.log'), screen('command-80x24'), cut, forced), feed: 'claude' },
      { id: 'asker', name: 'Asker', command: `${process.execPath} ${asker} question ${logs}/asks.log`, match: '^asker$', questions: 'claude' },
      ...TRUST.map(([agent, shot]) => ({ id: `trusts-${agent}`, name: agent, command: `exec ${process.execPath} ${join(logs, `trusts-${agent}.js`)} ${logs}/trusts-${agent}.log ${path(`../../server/fixtures/gates/${shot}.txt`)}`, match: `^trusts-${agent}$`, trust: DEFAULT_PRESETS.find((p) => p.id === agent)!.trust })),
    ],
  });
  cookie = await signIn(ah);
  app = await enrollApp();
  apiToken = (await http(ah, 'POST', '/api/auth/tokens', { cookie, body: { name: 'script' } })).json().token;
});
after(() => cleanup(ah));

type Call = Parameters<typeof http>[3];
/** Everyone who isn't a person signed in, and who the security log says they are. */
const others = (): Array<[string, Call, object]> => [
  ['the command line, no session named', { token: ah.localToken() }, { kind: 'terminal' }],
  ['an API token', { token: apiToken }, { kind: 'token', name: 'script' }],
];
const people = (): Array<[string, Call, object]> => [
  ['a signed-in browser', { cookie }, { kind: 'person', device: 'test device' }],
  ['the app', { token: app, origin: null }, { kind: 'person', device: 'iPhone' }],
];
const refused = (r: Res, code: string, what: string) => {
  assert.deepEqual([r.status, r.json().code], [403, code], `${what}: ${r.body.slice(0, 300)}`);
  assert.match(r.json().error, /^only you can .*in your browser or the app/, what);
  assert.match(r.json().error, /signed in to \S+:|signed in:/);
  assert.doesNotMatch(r.json().error, /\n/);
};
const audited = async (event: string) => (await http(ah, 'GET', '/api/auth/overview', { cookie })).json().audit.find((a: any) => a.event === event);

/** A key is there for its agent once ah has answered. The stand-in reads it, and writes it down, in its own time. */
const arrived = (log: string, what: string) => until(() => existsSync(log) && /KEY:/.test(readFileSync(log, 'utf8')), 10_000, what);

async function launch(preset: string): Promise<{ uid: string; id: string; w: () => Promise<any>; keys: () => string; hook: (p: object) => void; next: () => void }> {
  const made = await http(ah, 'POST', '/api/windows', { cookie, body: { preset, cwd: `${ah.dir}/files` } });
  assert.equal(made.status, 201, made.body);
  const { id, uid } = made.json();
  if (preset === 'claude') ah.tmux('resize-window', '-t', id, '-x', '80', '-y', '45'); // As wide as its screens: the line over a request goes from edge to edge.
  const w = async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((x: any) => x.uid === uid);
  await until(async () => (await w())?.agent === preset, 15_000, `${preset} up`).catch(async (err) => assert.fail(`${err.message}: ${JSON.stringify(await w())?.slice(0, 600)} ${ah.tmux('capture-pane', '-p', '-t', id)}`));
  const [socket, pid, pane, panePid] = ah.tmux('display-message', '-p', '-t', id, '#{socket_path} #{pid} #{pane_id} #{pane_pid}').trim().split(' ');
  const hook = (payload: object) => {
    const r = spawnSync(process.execPath, [path('../../bin/ah-hook.js'), 'claude'], { input: JSON.stringify({ session_id: 'c1', cwd: `${ah.dir}/files`, ...payload }), env: { ...process.env, TMUX: `${socket},${pid},0`, TMUX_PANE: pane }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  const log = join(logs, 'keys.log');
  return { uid, id, w, hook, keys: () => (existsSync(log) ? readFileSync(log, 'utf8') : ''), next: () => process.kill(Number(panePid), 'SIGUSR2') };
}

test("a question to the owner is answered by a person signed in, on any device of theirs, and by nobody else", async () => {
  const ask = async () => {
    const r = await http(ah, 'POST', '/api/jobs/ask', { token: ah.localToken(), body: { question: 'Delete the old backups?', options: ['Yes', 'No'] } });
    assert.equal(r.status, 201, r.body);
    return r.json().id as string;
  };
  for (const [who, call] of others()) {
    refused(await http(ah, 'POST', `/api/jobs/runs/${await ask()}/decide`, { ...call, body: { choice: 'Yes' } }), 'person_only', who);
  }
  for (const [who, call, asker] of people()) {
    const r = await http(ah, 'POST', `/api/jobs/runs/${await ask()}/decide`, { ...call, body: { choice: 'Yes' } });
    assert.equal(r.status, 200, `${who}: ${r.body}`);
    assert.equal('person' in r.json().outcome, false, 'what ah keeps for itself stays with it');
    assert.deepEqual((await audited('job.decide')).asker, asker);
  }
});

test("a job's go-ahead is a person's", async () => {
  const waiting = async () => {
    const job = await http(ah, 'POST', '/api/jobs', { token: ah.localToken(), body: { name: 'Deploy', action: { kind: 'decide', title: 'Deploy?' }, trigger: { kind: 'manual' } } });
    assert.equal(job.status, 201, job.body);
    const run = (await http(ah, 'POST', `/api/jobs/${job.json().id}/run`, { token: ah.localToken() })).json().id;
    await until(async () => (await http(ah, 'GET', `/api/jobs/runs/${run}`, { cookie })).json().state === 'waiting', 8000, 'waiting for you');
    return run;
  };
  for (const [who, call] of others()) refused(await http(ah, 'POST', `/api/jobs/runs/${await waiting()}/decide`, { ...call, body: { approve: true } }), 'person_only', who);
  for (const [who, call] of people()) assert.equal((await http(ah, 'POST', `/api/jobs/runs/${await waiting()}/decide`, { ...call, body: { approve: true } })).status, 200, who);
});

test('merging and marking a layer reviewed are a person’s; so is a review under their name', async () => {
  const layer = '/api/review/stacks/st-00000000/layers/7';
  const doors: Array<[string, unknown]> = [
    [`${layer}/approve`, { approved: true }],
    [`${layer}/accept`, {}],
    [`${layer}/merge`, {}],
    ['/api/review/stacks/st-00000000/merge', {}],
    [`${layer}/github-review`, { event: 'APPROVE', body: '' }],
    [`${layer}/github-review`, { event: 'REQUEST_CHANGES', body: 'no' }],
    [`${layer}/dispatch`, { kind: 'merge', ids: [] }],
  ];
  for (const [door, body] of doors) {
    for (const [who, call] of others()) refused(await http(ah, 'POST', door, { ...call, body }), 'person_only', `${door}, ${who}`);
    // Let through to a stack that isn't there.
    for (const [who, call] of people()) assert.notEqual((await http(ah, 'POST', door, { ...call, body })).status, 403, `${door}, ${who}`);
  }
});

test('a session that names itself decides none of these either', async () => {
  const s = await launch('claude');
  const headers = await identityOf(ah, s.uid, cookie);
  const as = { token: ah.localToken(), headers };
  for (const door of ['layers/7/approve', 'layers/7/merge', 'merge']) refused(await http(ah, 'POST', `/api/review/stacks/st-00000000/${door}`, { ...as, body: {} }), 'person_only', door);
});

test("a dangerous command, and a yes that lasts, are approved by a person; a plain one as before", async () => {
  const s = await launch('claude');
  const prompted = async (drawn: RegExp, command: string, again = true) => {
    s.hook({ hook_event_name: 'UserPromptSubmit' });
    tellsOf(ah, s.id, command);
    s.hook({ hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' });
    // Drawn once its hooks have run: a pass in between would name the new screen by the old report.
    if (again) s.next();
    await until(() => drawn.test(ah.tmux('capture-pane', '-p', '-J', '-t', s.id)), 10_000, 'its prompt drawn');
    return until(async () => {
      const w = await s.w();
      return w?.status === 'waiting' && w.ask?.options?.length && drawn.test(w.ask.text) ? w : null;
    }, 10_000, 'needs you');
  };
  let w = await prompted(/mkdir -p/, 'mkdir -p build/x && cp README.md build/x/', false);
  const at = (what: string) => `/api/sessions/${s.uid}/${what}`;
  for (const [who, call] of others()) {
    for (const key of ['2', '3']) refused(await http(ah, 'POST', at('choose'), { ...call, body: { key, prompt: w.askId } }), 'person_only', `${who}, row ${key}`);
    refused(await http(ah, 'POST', at('send'), { ...call, body: { text: '2' } }), 'person_only', `${who}, typed`);
  }
  assert.equal(s.keys(), '', 'nothing typed');
  // Out of sight in part, a yes is a person's alone, by its own row; Approve's key isn't one for them either.
  w = await prompted(/&& git push --force/, 'pnpm test && git push --force origin main');
  await until(async () => (await s.w())?.ask?.unseen, 10_000, 'known to be cut');
  w = await s.w();
  for (const [who, call] of others()) for (const [how, body] of [['answer', { answer: 'approve' }], ['choose', { key: '1' }]] as const) {
    const r = await http(ah, 'POST', at(how), { ...call, body: { ...body, prompt: w.askId } });
    assert.deepEqual([r.status, r.json().code], [403, 'guardrail_blocked'], `${who}, cut off, ${how}: ${r.body}`);
    assert.match(r.json().error, /^only you can approve this: it can't be checked that its screen shows all of it/, who);
  }
  for (const [who, call] of people()) {
    const r = await http(ah, 'POST', at('answer'), { ...call, body: { answer: 'approve', prompt: w.askId } });
    assert.deepEqual([r.status, r.json().code], [409, 'not_a_yes'], `${who}, cut off: ${r.body}`);
  }
  assert.equal(s.keys(), '', 'nothing typed');
  // Nor is a job of yours that types its key: nobody looks when it runs.
  const job = async (text: string) => {
    const { id } = (await http(ah, 'POST', '/api/jobs', { token: app, origin: null, body: { name: 'Goes on', action: { kind: 'send', target: s.uid, text }, trigger: { kind: 'manual' } } })).json();
    assert.equal((await http(ah, 'POST', `/api/jobs/${id}/run`, { token: app, origin: null, body: {} })).status, 200);
    return until(async () => (await http(ah, 'GET', `/api/jobs/${id}`, { token: app, origin: null })).json().runs.find((r: any) => s.keys() || r.error || /succeeded|failed/.test(r.state)), 15_000, 'the job ran');
  };
  const ran = await job('1');
  assert.deepEqual([s.keys(), ran.state], ['', 'failed'], JSON.stringify(ran));
  assert.match(JSON.stringify(ran), /nobody looks when a job runs/);
  const no = w.ask.options.find((o: any) => /^No\b/.test(o.label)).key;
  await job(no);
  assert.equal(s.keys(), `KEY:"${no}"\n`, 'its no goes in, as before');
  writeFileSync(join(logs, 'keys.log'), '');
  w = await prompted(/^(?![\s\S]*&& git push)[\s\S]*git push --force/, 'git push --force origin main');
  for (const [who, call] of others()) {
    refused(await http(ah, 'POST', at('answer'), { ...call, body: { answer: 'approve', prompt: w.askId } }), 'guardrail_blocked', who);
    refused(await http(ah, 'POST', at('choose'), { ...call, body: { key: '1', prompt: w.askId } }), 'guardrail_blocked', who);
    refused(await http(ah, 'POST', at('send'), { ...call, body: { text: '1' } }), 'guardrail_blocked', `${who}, typed`);
  }
  const later = await http(ah, 'POST', at('send'), { token: ah.localToken(), body: { text: 'then run the tests' } });
  assert.deepEqual([later.status, later.json().outcome], [200, 'queued'], 'words for after it wait in line, as they did');
  assert.equal(s.keys(), '', 'nothing typed');
  const yes = await http(ah, 'POST', at('choose'), { token: app, origin: null, body: { key: '2', prompt: w.askId } });
  assert.equal(yes.status, 200, yes.body);
  await arrived(join(logs, 'keys.log'), 'the yes, typed');
  assert.deepEqual((await audited('session.choose')).asker, { kind: 'person', device: 'iPhone' });
});

test("an agent's own question to its user isn't answered by a caller nobody can name", async () => {
  const s = await launch('asker');
  const questions = [{ question: 'Pick a color', header: 'Color', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }, { label: 'Blue' }] }, { question: 'Pick toppings', header: 'Toppings', multiSelect: true, options: [{ label: 'Cheese' }, { label: 'Olives' }, { label: 'Basil' }] }];
  const set = (k: string, v: string) => ah.tmux('set-option', '-w', '-t', s.id, k, v);
  set('@ah-harness', 'asker');
  set('@ah-state', 'waiting');
  set('@ah-state-at', String(Math.floor(Date.now() / 1000)));
  set('@ah-ask', JSON.stringify({ kind: 'choice', text: 'Pick a color', questions }));
  await until(async () => (await s.w())?.ask?.questions, 10_000, 'its question');
  const body = { answers: [{ picked: [1] }, { picked: [2, 0], text: 'Fox' }] };
  for (const [who, call] of others()) {
    refused(await http(ah, 'POST', `/api/sessions/${s.uid}/questions`, { ...call, body }), 'person_only', who);
    refused(await http(ah, 'POST', `/api/sessions/${s.uid}/questions`, { ...call, body: { chat: true } }), 'person_only', `${who}, to chat`);
  }
  const typed = join(logs, 'asks.log');
  assert.equal(existsSync(typed) && readFileSync(typed, 'utf8'), false, 'nothing typed');
  // How a whole answer goes in is choices.test.ts's: here, that a person's does.
  const yours = await http(ah, 'POST', `/api/sessions/${s.uid}/questions`, { token: app, origin: null, body });
  assert.notEqual(yours.status, 403, yours.body);
  await arrived(typed, 'the answers, typed');
});

test("a yes to a folder's question lets that one start go on, whoever says it, and only a person's is remembered", async () => {
  const known = async () => (await http(ah, 'GET', '/api/trust', { cookie })).json().trusted.length;
  await Promise.all(TRUST.map(async ([agent], i) => {
    const [who, call] = others()[i % 2];
    const s = await launch(`trusts-${agent}`);
    const w = await until(async () => { const w = await s.w(); return w?.ask?.trust ? w : null; }, 10_000, `${agent}'s question`);
    const r = await http(ah, 'POST', `/api/sessions/${s.uid}/choose`, { ...call, body: { key: w.ask.trust.accept, prompt: w.askId } });
    assert.equal(r.status, 200, `${agent}, ${who}: ${r.body}`);
    await arrived(join(logs, `trusts-${agent}.log`), `${agent}: typed`);
  }));
  assert.equal(await known(), 0, "not remembered as the owner's");
});

test('letting a session go on without asking is a person’s', async () => {
  const s = await launch('claude');
  for (const [who, call] of others()) {
    refused(await http(ah, 'POST', `/api/sessions/${s.uid}/mode`, { ...call, body: { mode: 'yolo' } }), 'person_only', who);
    refused(await http(ah, 'POST', `/api/sessions/${s.uid}/relaunch`, { ...call, body: { mode: 'yolo', interrupt: true } }), 'person_only', who);
  }
  for (const [who, call] of people()) assert.equal((await http(ah, 'POST', `/api/sessions/${s.uid}/mode`, { ...call, body: { mode: 'yolo' } })).status, 200, who);
});

test('the security log tells a browser on this machine from a shell on it', async () => {
  const s = await launch('claude');
  for (const [who, call, asker] of [...others(), ...people()]) {
    const r = await http(ah, 'POST', `/api/sessions/${s.uid}/mode`, { ...call, body: { mode: 'default' } });
    assert.equal(r.status, 200, `${who}: ${r.body}`);
    assert.deepEqual((await audited('session.mode')).asker, asker, who);
  }
});

test('on another machine of the House its hub says who asks, and the same holds there', async () => {
  const house = await startHouse({ auth: true, farAuth: true, farPresets: (bin: string) => fakePresets(bin).map((p: any) => (p.id === 'claude' ? { ...p, modes: [{ id: 'default', name: 'Ask' }, { id: 'yolo', name: 'YOLO', args: ['--yolo'], dangerous: true }] } : p)) });
  try {
    const { hub, far, farId, farProject } = house;
    const you = await signIn(hub, 'laptop');
    const r = await http(hub, 'POST', '/api/windows', { cookie: you, body: { preset: 'claude', cwd: farProject, placement: { hostId: farId } } });
    assert.equal(r.status, 201, r.body);
    const { uid } = r.json();
    await until(async () => (await http(hub, 'GET', '/api/state', { cookie: you })).json().windows.find((w: any) => w.uid === uid)?.harnessId, 15_000, 'its agent up');
    const mode = 'yolo';
    refused(await http(hub, 'POST', `/api/sessions/${uid}/mode`, { token: hub.localToken(), body: { mode } }), 'person_only', 'the hub’s command line');
    refused(await http(hub, 'POST', `/api/sessions/${uid}/relaunch`, { token: hub.localToken(), body: { mode, interrupt: true } }), 'person_only', 'its relaunch');
    // Straight at that machine, which has sign-ins of its own.
    refused(await http(far, 'POST', `/api/sessions/${uid}/mode`, { token: far.localToken(), body: { mode } }), 'person_only', 'its own command line');
    refused(await http(far, 'POST', `/api/sessions/${uid}/relaunch`, { token: far.localToken(), body: { mode, interrupt: true } }), 'person_only', 'its own command line’s relaunch');
    const yours = await http(hub, 'POST', `/api/sessions/${uid}/mode`, { cookie: you, body: { mode } });
    assert.equal(yours.status, 200, yours.body);
  } finally {
    await house.close();
  }
});

test("what a Chief approved stands in its worker's conversation; the security log has how it was judged, never the command", async () => {
  const [chief, s] = [await launch('claude'), await launch('claude')];
  const put = async (uid: string, body: object) => assert.equal((await http(ah, 'PUT', `/api/sessions/${uid}/supervision`, { cookie, body })).status, 200);
  await put(chief.uid, { role: 'chief' });
  await put(s.uid, { supervisorUid: chief.uid });
  const { title } = await chief.w();
  assert.ok(title);
  const as = { token: ah.localToken(), headers: await identityOf(ah, chief.uid, cookie) };
  const PLAIN = 'mkdir -p build/x && cp README.md build/x/';
  const asks = async (command: string, drawn: RegExp) => {
    s.hook({ hook_event_name: 'UserPromptSubmit' });
    tellsOf(ah, s.id, command);
    s.hook({ hook_event_name: 'Notification', message: 'Claude needs your permission', notification_type: 'permission_prompt' });
    return until(async () => { const w = await s.w(); return w?.status === 'waiting' && w.ask?.options?.length && drawn.test(w.ask.text) ? w : null; }, 15_000, 'needs you');
  };
  const at = (what: string) => `/api/sessions/${s.uid}/${what}`;
  const w = await asks(PLAIN, /mkdir -p/);
  const yes = await http(ah, 'POST', at('answer'), { ...as, body: { answer: 'approve', prompt: w.askId } });
  assert.equal(yes.status, 200, yes.body);
  const kept = await audited('session.approve');
  assert.equal(kept.uid, s.uid);
  assert.equal(kept.judged, 'proven');

  // What the agent writes next has the line in front of it.
  const dir = join(ah.env.CLAUDE_CONFIG_DIR!, 'projects', 'worker');
  mkdirSync(dir, { recursive: true });
  const id = (await s.w()).harnessId;
  assert.ok(id, 'its conversation');
  const row = { sessionId: id, cwd: `${ah.dir}/files`, isSidechain: false, userType: 'external', version: '2.1.358' };
  writeFileSync(join(dir, `${id}.jsonl`), [
    { ...row, type: 'user', uuid: 'u1', parentUuid: null, timestamp: new Date(Date.now() - 600_000).toISOString(), message: { role: 'user', content: 'Make the folder' } },
    { ...row, type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: new Date(Date.now() + 1000).toISOString(), message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Made.' }] } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const entries = await until(async () => { const e = (await http(ah, 'GET', at('feed'), { cookie })).json().entries as any[] | undefined; return e?.length === 2 && e; }, 20_000, 'its conversation read');
  assert.deepEqual(entries.map((e) => e.parts.map((p: any) => [p.type, p.text])), [[['text', 'Make the folder']], [['notice', `Approved by another session, “${title}”: ${PLAIN}`], ['text', 'Made.']]]);

  // Refused: the log says by which rule.
  const drawn = () => ah.tmux('capture-pane', '-p', '-J', '-t', s.id);
  s.next();
  await until(() => /&& git push --force/.test(drawn()), 10_000, 'the screen between');
  s.next();
  await until(() => /git push --force/.test(drawn()) && !/&& git push/.test(drawn()), 10_000, 'the forced push drawn');
  await asks('git push --force origin main', /^(?![\s\S]*&& git push)[\s\S]*git push --force/);
  // Its id is another once its hook's word is read with it: asked again by the one that stands.
  const no = await until(async () => {
    const r = await http(ah, 'POST', at('answer'), { ...as, body: { answer: 'approve', prompt: (await s.w())?.askId } });
    return r.status !== 409 && r;
  }, 10_000, 'judged');
  assert.deepEqual([no.status, no.json().code], [403, 'guardrail_blocked'], no.body);
  assert.equal((await audited('session.approve.refused')).rule, 'force_push');
  const log = (await http(ah, 'GET', '/api/auth/overview', { cookie })).json().audit.filter((a: any) => [a.uid, a.ref].includes(s.uid));
  assert.ok(log.length >= 2);
  assert.doesNotMatch(JSON.stringify(log), /README|git push/);
});

test('what a new checkout of a project runs and copies is a person’s to say, in a project they’ve trusted; the log keeps none of its words', async () => {
  const project = join(ah.dir, 'files', 'setup');
  mkdirSync(join(project, '.ah'), { recursive: true });
  const git = (...args: string[]) => assert.equal(spawnSync('git', ['-C', project, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]).status, 0, args.join(' '));
  git('init', '-q', '-b', 'main');
  writeFileSync(join(project, '.gitignore'), '.env*\n');
  writeFileSync(join(project, '.ah', 'workspace.json'), JSON.stringify({ setup: 'make words-of-the-line' }));
  git('add', '.');
  git('commit', '-qm', 'one');
  writeFileSync(join(project, '.env.local'), 'KEY=words-in-the-file\n');
  const at = `/api/checkouts/setup?cwd=${encodeURIComponent(project)}`;
  const see = async () => (await http(ah, 'GET', at, { cookie })).json();
  const { proposal } = await see();
  const body = { cwd: project, command: proposal.line, files: ['.env.local'], secrets: ['.env.local'], proposal: proposal.id };

  const [chief, worker] = [await launch('claude'), await launch('claude')];
  assert.equal((await http(ah, 'PUT', `/api/sessions/${chief.uid}/supervision`, { cookie, body: { role: 'chief' } })).status, 200);
  const sessions = await Promise.all([chief, worker].map(async (s, i): Promise<[string, Call]> => [['a Chief', 'a session'][i], { token: ah.localToken(), headers: await identityOf(ah, s.uid, cookie) }]));
  const nobody = async (when: string) => {
    for (const [who, call] of [...others(), ...sessions]) refused(await http(ah, 'PUT', '/api/checkouts/setup', { ...call, body }), 'person_only', `${who}, ${when}`);
    assert.equal((await see()).state, 'ask', when);
  };
  await nobody('before it’s trusted');
  const early = await http(ah, 'PUT', '/api/checkouts/setup', { cookie, body });
  assert.deepEqual([early.status, early.json().code, (await see()).offered], [409, 'project_not_trusted', []], early.body);

  const made = await http(ah, 'POST', '/api/windows', { cookie, body: { preset: 'trusts-claude', cwd: project, worktree: false } });
  assert.equal(made.status, 201, made.body);
  const asks = await until(async () => (await http(ah, 'GET', '/api/state', { cookie })).json().windows.find((w: any) => w.uid === made.json().uid && w.ask?.trust), 15_000, 'its trust question');
  assert.equal((await http(ah, 'POST', `/api/sessions/${asks.uid}/choose`, { cookie, body: { key: asks.ask.trust.accept, prompt: asks.askId } })).status, 200);
  await until(async () => (await see()).trusted, 5000, 'trusted');
  await nobody('trusted');

  const yes = await http(ah, 'PUT', '/api/checkouts/setup', { cookie, body });
  assert.equal(yes.status, 200, yes.body);
  assert.deepEqual([yes.json().state, yes.json().command.line, yes.json().by], ['set', 'make words-of-the-line', 'test device']);
  const kept = await audited('checkout.setup');
  assert.deepEqual([kept.project, kept.command, kept.files, kept.secrets, kept.asker], [project, true, 1, 1, { kind: 'person', device: 'test device' }]);
  const log = JSON.stringify((await http(ah, 'GET', '/api/auth/overview', { cookie })).json().audit);
  for (const word of ['words-of-the-line', 'words-in-the-file', '.env.local']) assert.ok(!log.includes(word), word);
  assert.ok(!(await http(ah, 'GET', at, { cookie })).body.includes('words-in-the-file'), 'nor is what’s in the file ever said');

  const { trusted } = (await http(ah, 'GET', '/api/trust', { cookie })).json();
  const mine = trusted.find((t: any) => JSON.stringify(t).includes('setup'));
  const taken = { path: mine.path };
  const back = await http(ah, 'DELETE', '/api/trust', { cookie, body: taken, headers: { 'content-length': String(Buffer.byteLength(JSON.stringify(taken))) } });
  assert.equal(back.status, 200, back.body);
  assert.deepEqual([(await see()).state, (await see()).trusted, (await see()).command], ['ask', false, null], 'the trust taken back, the setup is forgotten');
});
