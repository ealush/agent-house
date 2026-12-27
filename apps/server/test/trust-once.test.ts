// "Trust the folder automatically" (docs/spec/02-sessions.md, SES-2) on a real host: an agent's
// trust question is yours once in a project, whichever agent asks; after your yes ah answers it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asOwner, cleanup, http as request, signIn, sleep, startAh, until, type Ah } from './helpers.ts';
import { bedDir, fakePresets } from './fake-agents.ts';
import { identityOf, startHouse } from './hosts-bed.ts';
import { WebSocket } from 'ws';
import { DEFAULT_PRESETS } from '../server/config.ts';

const FIXTURE = fileURLToPath(new URL('./fixtures/move-picker.js', import.meta.url));

const bed = bedDir();
const files = join(bed.dir, 'files');
let first: Ah;
let ah: Ah;

// Two agents that open on a trust question (Codex's), each a program of its own.
const asks = ['asker', 'other'].map((id) => {
  copyFileSync(FIXTURE, join(bed.bin, `${id}.js`));
  return { id, name: id, command: `${process.execPath} ${join(bed.bin, `${id}.js`)}`, resume: `${process.execPath} ${join(bed.bin, `${id}.js`)} --continue`, match: `^${id}$`, trust: { pattern: 'Trust this folder\\? Codex can', accept: '^Trust and continue' }, approveKeys: ['Enter'], denyKeys: ['Escape'] };
});
// Claude Code's own trust question: a list, its cursor on No.
const list = { id: 'list', name: 'list', command: `${process.execPath} ${fileURLToPath(new URL('./fixtures/added-folder.js', import.meta.url))} --screen gates/trust-claude-2-folder.txt`, match: '^node$', trust: DEFAULT_PRESETS.find((p) => p.id === 'claude')!.trust };
const host = () => startAh({ idleAfter: 1, presets: [...fakePresets(bed.bin), ...asks, list] }, bed.dir);

/** Your browser's sign-in. */
let you: string;
/** As you, signed in; with a session's `headers`, or a `token`, as what sends those. */
const http = (on: Ah, method: string, path: string, o: { body?: unknown; headers?: Record<string, string>; token?: string; cookie?: string } = {}) =>
  request(on, method, path, o.headers ? { token: on.localToken(), ...o } : o.token ? o : { cookie: you, ...o });
const windows = async (on: Ah, cookie?: string) => (await http(on, 'GET', '/api/state', cookie ? { cookie } : {})).json().windows as any[];
async function launch(preset: string, cwd: string): Promise<Session> {
  const r = await http(ah, 'POST', '/api/windows', { body: { preset, cwd } });
  assert.equal(r.status, 201, r.body);
  return until(async () => (await windows(ah)).find((w) => w.uid === r.json().uid && w.harnessId && w.agent === preset), 15_000, `${preset} up`);
}
/** A Chief, and what it proves itself with. */
async function chiefUp() {
  const chief = await launch('claude', bed.project);
  assert.equal((await http(ah, 'PUT', `/api/sessions/${chief.uid}/supervision`, { body: { role: 'chief' } })).status, 200);
  return { chief, as: await identityOf(ah, chief.uid, you) };
}

before(async () => {
  first = ah = await host();
  you = await signIn(ah);
});
after(() => cleanup(first));

function repo(name: string): string {
  const dir = folder(name);
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  git('remote', 'add', 'origin', `https://github.com/example/${basename(name)}.git`);
  return dir;
}
function folder(name: string): string {
  const dir = join(files, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

type Session = { uid: string; id: string; worktree?: string };
/** Started as New session does, the checkbox on unless said. */
async function start(cwd: string, o: Record<string, unknown> = {}, headers?: Record<string, string>): Promise<Session> {
  const r = await http(ah, 'POST', '/api/windows', { body: { preset: 'asker', cwd, trust: true, ...o }, headers });
  assert.equal(r.status, 201, r.body);
  return r.json();
}
const view = async (s: Session) => (await windows(ah)).find((w) => w.uid === s.uid);
const screen = (s: Session) => ah.tmux('capture-pane', '-p', '-J', '-t', s.id);
const asking = (s: Session) => until(async () => { const w = await view(s); return w?.ask?.gate?.kind === 'trust' && w; }, 20_000, 'asking');
const trusted = (s: Session, what: string) => until(() => screen(s).includes('TRUSTED'), 20_000, what);
/** The question is up, and a while later still is: nobody answered it. */
async function leftToYou(s: Session, what: string) {
  await asking(s);
  await sleep(2500);
  assert.equal((await view(s))?.ask?.gate?.kind, 'trust', what);
  assert.doesNotMatch(screen(s), /TRUSTED/, what);
}
const choose = (s: Session, key: string, headers?: Record<string, string>) => http(ah, 'POST', `/api/sessions/${s.uid}/choose`, { body: { key }, headers });
const yes = async (s: Session) => {
  const r = await choose(s, '1');
  assert.equal(r.status, 200, r.body);
  await trusted(s, 'your yes');
};

test('a project asks once: your yes holds for the next session, a new worktree and another agent, and nowhere else', async () => {
  const app = repo('app');
  const one = await start(app, { worktree: false });
  await leftToYou(one, 'a project ah has never seen');
  // Another waiting there: your yes to one is its answer too.
  const beside = await start(app, { worktree: false });
  await asking(beside);
  await yes(one);
  await trusted(beside, 'the other one waiting there');

  const tree = await start(app, { worktree: true });
  assert.ok(tree.worktree, 'in a worktree of its own');
  await Promise.all([
    trusted(tree, 'a new worktree'),
    trusted(await start(app, { worktree: false }), 'a second session'),
    trusted(await start(folder('app/web'), { preset: 'other', worktree: false }), 'another agent, in a folder of it'),
    leftToYou(await start(repo('elsewhere/app'), { worktree: false }), 'the same remote, another repository'),
    leftToYou(await start(app, { trust: undefined, worktree: false }), 'the checkbox off'),
  ]);
});

test('a no leaves the project unfamiliar', async () => {
  const app = repo('refused');
  const one = await start(app, { worktree: false });
  await asking(one);
  assert.equal((await choose(one, '2')).status, 200);
  await until(async () => !(await view(one))?.agent, 10_000, 'it quit');
  await leftToYou(await start(app, { worktree: false }), 'after a no');
});

test('with the checkbox off your yes counts too; a plain folder is only itself', async () => {
  const notes = folder('notes');
  const one = await start(notes, { trust: undefined });
  await asking(one);
  await yes(one);
  await Promise.all([
    trusted(await start(notes), 'the folder'),
    leftToYou(await start(folder('notes/inside')), 'a folder in it'),
    leftToYou(await start(files), 'the one above it'),
  ]);
});

test("a session's yes lets that one go on, and makes nothing known; a worker is started by the same rule", async () => {
  const app = repo('spawned');
  const { chief, as } = await chiefUp();
  const worker = () => start(app, { worktree: false, supervision: { role: 'worker', managedBy: chief.uid } }, as);
  const one = await worker();
  await leftToYou(one, 'a worker in a new project');
  const r = await choose(one, '1', as);
  assert.equal(r.status, 200, r.body);
  await trusted(one, "the Chief's yes");
  const two = await worker();
  await leftToYou(two, "after a Chief's yes");
  await yes(two);
  await trusted(await worker(), 'after yours');
});

/** Enter, in a session's terminal as ah gives it to the session `as`. */
async function enterAs(id: string, as: Record<string, string>) {
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${id}?cols=100&rows=30&device=test`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}`, authorization: `Bearer ${ah.localToken()}`, ...as } });
  await new Promise((ok, no) => ws.once('message', ok).once('error', no));
  ws.send(JSON.stringify({ t: 'i', d: '\r' }));
  return () => ws.close();
}

/** What Claude Code's hook leaves on its window as a session starts. */
async function hookSpeaks(s: Session) {
  await until(async () => (await view(s))?.status !== 'waiting', 10_000, 'the question gone');
  await sleep(1100);
  const at = String(Math.floor(Date.now() / 1000));
  ah.tmux('set-option', '-w', '-t', s.id, '@ah-harness', 'asker', ';', 'set-option', '-w', '-t', s.id, '@ah-state-at', at, ';', 'set-option', '-w', '-t', s.id, '@ah-state', 'done');
  await until(async () => (await view(s))?.statusSource === 'hook', 10_000, 'its hook heard');
}

test("plain Approve is never for a trust question, and nothing another session types passes for your yes", async () => {
  const { chief, as } = await chiefUp();
  const worker = async (name: string) => {
    const s = await start(repo(name), { worktree: false, supervision: { role: 'worker', managedBy: chief.uid } }, as);
    await asking(s);
    return s;
  };
  const [approved, texted, keyed, direct] = [await worker('approved'), await worker('texted'), await worker('keyed'), await worker('direct')];

  // A notification's, a Live Activity's, `ah approve`'s, an agent's: refused, nothing typed.
  assert.equal((await view(approved))?.answerable, false);
  for (const headers of [undefined, as]) for (const answer of ['approve', 'deny']) {
    const r = await http(ah, 'POST', `/api/sessions/${approved.uid}/answer`, { body: { answer }, headers });
    assert.equal(r.status, 400, r.body);
  }
  await leftToYou(approved, 'approve typed nothing');

  // Its words: a row's key picks the row for it alone; text without Enter is yours to leave.
  const say = (body: object) => http(ah, 'POST', `/api/sessions/${texted.uid}/send`, { body, headers: as });
  const left = await say({ text: '\r', enter: false });
  assert.deepEqual([left.status, left.json().code], [403, 'person_only'], left.body);
  await leftToYou(texted, 'nothing is left in its box');
  assert.equal((await say({ text: '1' })).status, 200);
  await trusted(texted, "the Chief's 1");

  // Its keys, through ah's own terminal.
  const close = await enterAs(keyed.id, as);
  await trusted(keyed, "the Chief's Enter");
  close();

  // Keys put in with tmux itself, which ah can't see: an agent's look just like yours.
  ah.tmux('send-keys', '-t', direct.id, 'Enter');
  await trusted(direct, 'Enter by tmux');

  // Each goes on, and Claude Code's hook says so; the project stays unknown.
  await Promise.all([texted, keyed, direct].map(hookSpeaks));
  await Promise.all(['texted', 'keyed', 'direct'].map(async (name) => leftToYou(await start(join(files, name), { worktree: false }), name)));
});

test("a job's \"1\" is never your yes, whoever made the job", async () => {
  const { chief, as } = await chiefUp();
  const run = async (action: object, headers?: Record<string, string>) => {
    const made = await http(ah, 'POST', '/api/jobs', { body: { name: 'One', action, trigger: { kind: 'manual' } }, headers });
    assert.equal(made.status, 201, made.body);
    const ran = await http(ah, 'POST', `/api/jobs/${made.json().id}/run`, { body: {}, headers });
    assert.ok(ran.status < 300, ran.body);
    return made.json().id as string;
  };
  await Promise.all([['by-chief', as], ['by-you', undefined]].map(async ([name, headers]) => {
    const app = repo(`job-${name}`);
    const one = await start(app, { worktree: false, supervision: { role: 'worker', managedBy: chief.uid } }, as);
    await asking(one);
    await run({ kind: 'send', target: one.uid, text: '1' }, headers as Record<string, string> | undefined);
    await trusted(one, `a job's 1, ${name}`);
    await leftToYou(await start(app, { worktree: false }), `after a job's 1, ${name}`);
  }));
  // As the first message of a session it starts: it may pick the row, or wait behind the question.
  const app = repo('job-first');
  const job = await run({ kind: 'launch', preset: 'asker', cwd: app, prompt: '1' }, as);
  const uid = await until(async () => (await http(ah, 'GET', `/api/jobs/${job}`)).json().runs[0]?.sessionUid, 15_000, 'its session');
  await until(async () => {
    const w = (await windows(ah)).find((x) => x.uid === uid);
    return !!w && (screen(w).includes('TRUSTED') || (w.ask?.gate?.kind === 'trust' && w.queued > 0));
  }, 20_000, 'its first message said');
  await leftToYou(await start(app, { worktree: false }), 'after it');
});

test("a request that doesn't say who asks isn't you: this host's CLI token, an API token", async () => {
  const made = (await request(ah, 'POST', '/api/auth/tokens', { ...(await asOwner(ah)), body: { name: 'script' } })).json().token;
  assert.ok(made);
  await Promise.all(Object.entries({ choose: ah.localToken(), send: ah.localToken(), script: made }).map(async ([how, token]) => {
    const app = repo(`token-${how}`);
    const one = await start(app, { worktree: false });
    await asking(one);
    const r = await http(ah, 'POST', `/api/sessions/${one.uid}/${how === 'send' ? 'send' : 'choose'}`, { body: how === 'send' ? { text: '1' } : { key: '1' }, token });
    assert.equal(r.status, 200, r.body);
    await trusted(one, 'it goes on');
    await leftToYou(await start(app, { worktree: false }), how);
  }));
  // The same "1", sent by you.
  const app = repo('said');
  const one = await start(app, { worktree: false });
  await asking(one);
  assert.equal((await http(ah, 'POST', `/api/sessions/${one.uid}/send`, { body: { text: '1' } })).status, 200);
  await trusted(await start(app, { worktree: false }), 'your 1');
});

test("on another machine of the House your yes counts there, and one its hub can't place doesn't", async () => {
  const house = await startHouse({ agents: asks, auth: true });
  try {
    const { hub, far, farId, farProject } = house;
    const cookie = await signIn(hub);
    const there = async () => {
      const r = await http(hub, 'POST', '/api/windows', { cookie, body: { preset: 'asker', cwd: farProject, trust: true, worktree: false, placement: { hostId: farId } } });
      assert.equal(r.status, 201, r.body);
      const find = async () => (await request(far, 'GET', '/api/state')).json().windows.find((w: any) => w.uid === r.json().uid);
      await until(async () => (await find())?.agent, 20_000, 'its agent there');
      return { uid: r.json().uid as string, find, went: async () => far.tmux('capture-pane', '-p', '-J', '-t', (await find()).id).includes('TRUSTED') };
    };
    type There = Awaited<ReturnType<typeof there>>;
    const pick = async (s: There, o: { cookie?: string; token?: string }) => {
      await until(async () => (await windows(hub, cookie)).find((w) => w.uid === s.uid)?.ask?.gate?.kind === 'trust', 20_000, 'asking');
      const r = await http(hub, 'POST', `/api/sessions/${s.uid}/choose`, { ...o, body: { key: '1' } });
      assert.equal(r.status, 200, r.body);
      await until(s.went, 20_000, 'it goes on');
    };
    await pick(await there(), { token: hub.localToken() });
    const two = await there();
    await sleep(2500);
    assert.equal((await two.find()).ask?.gate?.kind, 'trust', "after the CLI token's yes");
    await pick(two, { cookie });
    await until((await there()).went, 20_000, 'after yours');
  } finally {
    await house.close();
  }
});

test('an agent that asks at every start is answered at every start, until you take the yes back', async () => {
  // Claude Code in your home folder: it keeps no yes there, and asks again each time it's started.
  const home = folder('home');
  await yes(await start(home));
  const [on, off] = [await start(home), await start(home, { trust: undefined })];
  await trusted(on, 'its first start');
  await yes(off);
  const again = async (s: Session): Promise<Session> => {
    assert.ok((await http(ah, 'DELETE', `/api/windows/${(await view(s)).id}`)).status < 300);
    await until(async () => !(await view(s)), 10_000, 'ended');
    const r = await http(ah, 'POST', `/api/sessions/${s.uid}/resume`, { body: {} });
    assert.ok(r.status < 300, r.body);
    return { uid: s.uid, id: (await until(() => view(s), 10_000, 'back')).id };
  };
  await Promise.all([again(on).then((s) => trusted(s, 'resumed')), again(off).then((s) => leftToYou(s, 'the checkbox off'))]);
  await trusted(await again(on), 'and once more');
  const body = { path: home };
  const taken = await request(ah, 'DELETE', '/api/trust', { cookie: you, body, headers: { 'content-length': String(Buffer.byteLength(JSON.stringify(body))) } });
  assert.equal(taken.status, 200, taken.body);
  await leftToYou(await again(on), 'taken back');
});

test("a key lost while the agent starts is pressed again; one that never listens keeps its question, and nothing says ah answered", async () => {
  const early = folder('early');
  const one = await start(early, { preset: 'list' });
  const key = (await asking(one)).ask.options.find((o: any) => /^Yes/.test(o.label)).key;
  assert.equal((await choose(one, key)).status, 200);
  await until(() => screen(one).includes('ADDED'), 10_000, 'your yes');
  const loses = async (n: number) => {
    writeFileSync(join(early, '.loses'), String(n));
    const s = await start(early, { preset: 'list' });
    await until(() => screen(s).includes('Trust this folder') || /ADDED|WITHOUT/.test(screen(s)), 20_000, 'it asks');
    return s;
  };
  for (const n of [1, 2]) {
    const s = await loses(n);
    await until(() => /ADDED|WITHOUT/.test(screen(s)), 20_000, `${n} lost: answered`);
    assert.match(screen(s), /ADDED/, `${n} lost`);
  }
  const never = await loses(1000);
  await until(() => ah.log().includes(`trusting the folder for ${never.id} failed: Error: its question is still there`), 20_000, 'ah gives up');
  assert.equal((await view(never)).ask.gate.kind, 'trust');
  assert.doesNotMatch((await http(ah, 'GET', `/api/sessions/${never.uid}/feed`)).body, /Agent House trusted/);
});

test('what you trusted outlives a restart, and a host from before this knows where your agents have worked', async () => {
  const kept = repo('kept');
  const one = await start(kept, { worktree: false });
  await asking(one);
  await yes(one);
  const used = repo('used');
  await launch('claude', used);
  const never = repo('never');
  const waiting = await start(never, { worktree: false });
  await asking(waiting);
  await ah.stop();
  first.next = ah = await host();
  await Promise.all([
    trusted(await start(kept, { worktree: false }), 'after a restart'),
    leftToYou(await start(used, { worktree: false }), 'a project used since is not known by that'),
  ]);
  await ah.stop();

  // As an update finds it: its sessions, and nothing of what's trusted.
  const db = new DatabaseSync(join(bed.dir, 'state', 'ah', 'ah.db'));
  db.exec(`DELETE FROM "TrustedProject"; DELETE FROM "Setting" WHERE key = 'trust.seeded'`);
  db.close();
  first.next.next = ah = await host();
  await Promise.all([
    trusted(await start(used, { worktree: false }), 'where an agent has worked'),
    leftToYou(await start(never, { worktree: false }), 'where one only ever asked'),
  ]);
});
