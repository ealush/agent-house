// "Trust the folder automatically" (docs/spec/02-sessions.md, SES-2) on a real host: an agent's
// trust question is yours once in a project, whichever agent asks; after your yes ah answers it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, sleep, startAh, until, type Ah } from './helpers.ts';
import { bedDir, fakePresets, launch, windows } from './fake-agents.ts';
import { identityOf } from './hosts-bed.ts';
import { WebSocket } from 'ws';

const FIXTURE = fileURLToPath(new URL('./fixtures/move-picker.js', import.meta.url));

const bed = bedDir();
const files = join(bed.dir, 'files');
let first: Ah;
let ah: Ah;

// Two agents that open on a trust question (Codex's), each a program of its own.
const asks = ['asker', 'other'].map((id) => {
  copyFileSync(FIXTURE, join(bed.bin, `${id}.js`));
  return { id, name: id, command: `${process.execPath} ${join(bed.bin, `${id}.js`)}`, match: `^${id}$`, trust: { pattern: 'Trust this folder\\? Codex can', accept: '^Trust and continue' }, approveKeys: ['Enter'], denyKeys: ['Escape'] };
});
const host = () => startAh({ auth: { mode: 'off' }, idleAfter: 1, presets: [...fakePresets(bed.bin), ...asks] }, bed.dir);

before(async () => {
  first = ah = await host();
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
  const chief = await launch(ah, 'claude', bed.project, 'chief');
  assert.equal((await http(ah, 'PUT', `/api/sessions/${chief.uid}/supervision`, { body: { role: 'chief' } })).status, 200);
  const as = await identityOf(ah, chief.uid);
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
  const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${id}?cols=100&rows=30&device=test`, { headers: { host: `localhost:${ah.port}`, origin: `http://localhost:${ah.port}`, ...as } });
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
  const chief = await launch(ah, 'claude', bed.project, 'other chief');
  assert.equal((await http(ah, 'PUT', `/api/sessions/${chief.uid}/supervision`, { body: { role: 'chief' } })).status, 200);
  const as = await identityOf(ah, chief.uid);
  const worker = async (name: string) => {
    const s = await start(repo(name), { worktree: false, supervision: { role: 'worker', managedBy: chief.uid } }, as);
    await asking(s);
    return s;
  };
  const [approved, texted, keyed] = [await worker('approved'), await worker('texted'), await worker('keyed')];

  // A notification's, a Live Activity's, `ah approve`'s, an agent's: refused, nothing typed.
  assert.equal((await view(approved))?.answerable, false);
  for (const headers of [undefined, as]) for (const answer of ['approve', 'deny']) {
    const r = await http(ah, 'POST', `/api/sessions/${approved.uid}/answer`, { body: { answer }, headers });
    assert.equal(r.status, 400, r.body);
  }
  await leftToYou(approved, 'approve typed nothing');

  // Its words: a row's key picks the row for it alone; text without Enter waits.
  const say = (body: object) => http(ah, 'POST', `/api/sessions/${texted.uid}/send`, { body, headers: as });
  assert.equal((await say({ text: '\r', enter: false })).json().outcome, 'queued');
  await leftToYou(texted, 'its keys wait behind the question');
  assert.equal((await say({ text: '1' })).status, 200);
  await trusted(texted, "the Chief's 1");

  // Its keys, through ah's own terminal.
  const close = await enterAs(keyed.id, as);
  await trusted(keyed, "the Chief's Enter");
  close();

  await Promise.all([hookSpeaks(texted), hookSpeaks(keyed)]);
  await Promise.all(['texted', 'keyed'].map(async (name) => leftToYou(await start(join(files, name), { worktree: false }), name)));
});

test('a yes typed in the terminal counts when the agent then speaks through its hooks', async () => {
  const app = repo('typed');
  const one = await start(app, { worktree: false });
  await asking(one);
  ah.tmux('send-keys', '-t', one.id, 'Enter');
  await trusted(one, 'typed');
  await leftToYou(await start(app, { worktree: false }), 'nothing says yet what was typed');
  await hookSpeaks(one);
  await trusted(await start(app, { worktree: false }), 'known since');
});

test('what you trusted outlives a restart, and a host from before this knows where your agents have worked', async () => {
  const kept = repo('kept');
  const one = await start(kept, { worktree: false });
  await asking(one);
  await yes(one);
  const used = repo('used');
  await launch(ah, 'claude', used);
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
