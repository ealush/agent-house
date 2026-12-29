// git that doesn't answer isn't a folder without a repository (docs/spec/18-checkouts.md, CHK-1): a session that would get a
// checkout of its own isn't started in the project's folder instead.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitError, unanswered } from '../server/git.ts';
import { cleanup, echoAgent, http, startAh, until } from './helpers.ts';
import { quietGit } from './quietGit.ts';

const dir = mkdtempSync(join(tmpdir(), 'ah-quiet-git-'));
const git = quietGit(dir);
const claude = echoAgent(dir, 'claude');
/** The first of its checkout's own ports, of each that was started. */
const PORTS = join(dir, 'ports');
writeFileSync(claude, `#!/usr/bin/env node\nrequire('node:fs').appendFileSync(${JSON.stringify(PORTS)}, (process.env.AH_DEV_PORT ?? 'none') + '\\n');\nprocess.stdin.pipe(process.stdout);\n`);
const ports = () => (existsSync(PORTS) ? readFileSync(PORTS, 'utf8').split('\n').filter(Boolean) : []);
const PRESETS = [{ id: 'claude', name: 'Claude Code', command: claude }, { id: 'shell', name: 'Shell', command: '' }];
const ah = await startAh({ presets: PRESETS });
after(async () => {
  git.answers();
  await ah.stop();
  rmSync(dir, { recursive: true, force: true });
});

const repo = (name: string) => git.repo(join(ah.dir, 'files', name));
const token = ah.localToken();
const look = (at: string) => http(ah, 'GET', `/api/dir?path=${encodeURIComponent(at)}`, { token });
const start = (cwd: string, more: Record<string, unknown> = {}) => http(ah, 'POST', '/api/windows', { token, body: { preset: 'claude', cwd, ...more } });
const windows = async () => ((await http(ah, 'GET', '/api/state', { token })).json().windows as Array<{ uid: string; cwd: string; session: string; index: number }>).filter((w) => !(w.session === '_harness' && w.index === 0));
const end = async (uid: string) => {
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/terminate`, { token })).status, 200);
  await until(async () => !(await windows()).some((w) => w.uid === uid), 10_000, `${uid} ended`);
};
const code = (r: { status: number; json(): any }) => [r.status, r.json().code];
const UNANSWERED = [503, 'git_unanswered'];

test('git that doesn’t answer starts no session in the project’s folder, whether it stopped before the look, after it, or at the newest commit', { timeout: 120_000 }, async () => {
  const [never, was, head] = [repo('never'), repo('was'), repo('head')];
  for (const at of [was, head]) assert.deepEqual([(await look(at)).json().git, (await look(at)).json().hasHead], [true, true]);
  for (const [at, what] of [[never, ' '], [was, ' '], [head, ' HEAD ']]) {
    git.falls(what);
    assert.deepEqual(code(await look(at)), UNANSWERED, `${at}: not "no repository", nor "no commit"`);
    assert.deepEqual(code(await start(at)), UNANSWERED);
    const asked = await start(at, { worktree: true });
    assert.deepEqual(code(asked), UNANSWERED);
    assert.match(asked.json().error, /Nothing was started: try again, or start in the folder itself\.$/);
    assert.deepEqual(await windows(), []);
    assert.equal(existsSync(join(ah.dir, 'files', '.worktrees')), false);
    git.answers();
  }
  // Nor does silence that comes only while the checkout is made: that's said the same, and nothing is left of it.
  for (const what of [' branch ', ' worktree add ', 'halfway']) {
    if (what === 'halfway') git.fallsHalfway();
    else git.falls(what);
    const r = await start(was);
    assert.deepEqual(code(r), UNANSWERED, `${what}: ${r.body}`);
    assert.match(r.json().error, /^Git didn’t answer for this folder just now\. Nothing was started: try again, or start in the folder itself\.$/);
    git.answers();
    assert.deepEqual([await windows(), existsSync(join(ah.dir, 'files', '.worktrees')), git.says(was, 'worktree', 'list', '--porcelain').match(/^worktree /gm)!.length], [[], false, 1], what);
  }
  // It answers again: its own checkout, as ever.
  const r = await start(was);
  assert.equal(r.status, 201, r.body);
  assert.match(r.json().worktree, /\.worktrees\/was\//);
  await end(r.json().uid);
});

test('and holds up nothing that starts in the folder anyway: your own word, a shell; nor a folder git says is no repository', { timeout: 120_000 }, async () => {
  const at = repo('here');
  git.falls();
  try {
    for (const more of [{ worktree: false }, { preset: 'shell' }]) {
      const r = await start(at, more);
      assert.deepEqual([r.status, r.json().worktree], [201, undefined], r.body);
      await end(r.json().uid);
    }
  } finally {
    git.answers();
  }
  // A `.git` that isn't one: git was asked, and says no.
  const odd = join(ah.dir, 'files', 'odd');
  mkdirSync(join(odd, '.git'), { recursive: true });
  assert.deepEqual([(await look(odd)).status, (await look(odd)).json().git], [200, false]);
  const r = await start(odd);
  assert.deepEqual([r.status, r.json().worktree], [201, undefined], r.body);
  await end(r.json().uid);
});

test('a start nobody watches hears it too: a job’s run fails with the reason, asked again starts one, and the same request never two', { timeout: 120_000 }, async () => {
  const at = repo('nightly');
  const of = async () => (await windows()).filter((w) => w.cwd.includes('nightly'));
  const post = (path: string, body: object = {}) => http(ah, 'POST', path, { token, body });
  const job = (await post('/api/jobs', { name: 'Nightly', action: { kind: 'launch', preset: 'claude', cwd: at, prompt: 'Count the tides', worktree: true }, trigger: { kind: 'manual' }, policy: { retries: 0 } })).json();
  type Run = { state: string; error: string | null };
  const runs = async () => (await http(ah, 'GET', `/api/jobs/${job.id}`, { token })).json().runs as Run[];
  git.falls();
  try {
    assert.equal((await post(`/api/jobs/${job.id}/run`)).status, 200);
    await until(async () => (await runs())[0]?.state === 'failed', 20_000, 'the run is over');
    assert.match((await runs())[0].error ?? '', /^Git didn’t answer for this folder just now/);
    // What `session_spawn` asks, by its name: the agent that called it is told, and again when it asks again.
    for (let i = 0; i < 2; i++) assert.deepEqual(code(await start(at, { requestId: 'spawn-one' })), UNANSWERED);
    assert.deepEqual(code(await start(at, { requestId: 'spawn-two' })), UNANSWERED);
    assert.deepEqual(await of(), []);
  } finally {
    git.answers();
  }
  assert.equal((await post(`/api/jobs/${job.id}/run`)).status, 200);
  await until(async () => (await of()).length === 1, 20_000, 'the next run starts it');
  // By the name it was refused under: nothing had started then. From here on it's the one session.
  const answers = [];
  for (let i = 0; i < 3; i++) answers.push(await start(at, { requestId: 'spawn-one' }));
  assert.deepEqual(answers.map((r) => [r.status, r.json().uid]), Array(3).fill([201, answers[0].json().uid]), answers[0].body);
  assert.match(answers[0].json().worktree, /\.worktrees\/nightly\//);
  // Twice at once, and in the folder itself this time: that was never another request's, as that one started nothing.
  const both = await Promise.all([0, 1].map(() => start(at, { requestId: 'spawn-two', worktree: false })));
  assert.deepEqual(both.map((r) => [r.status, r.json().uid, r.json().worktree]), Array(2).fill([201, both[0].json().uid, undefined]), both[0].body);
  assert.equal((await of()).length, 3, 'one of the job, and one of each name');
  for (const w of await of()) await end(w.uid);
});

test('a session that comes back keeps its checkout and its ports by ah’s own record; one whose checkout was cleaned up isn’t started elsewhere', { timeout: 120_000 }, async () => {
  const made = (await start(repo('kept'), { label: 'Tides' })).json();
  await until(() => ports().length > 0, 10_000, 'started');
  const before = ports().at(-1)!;
  assert.match(before, /^\d+$/);
  const top = made.worktree;
  const back = () => http(ah, 'POST', `/api/sessions/${made.uid}/resume`, { token });
  await end(made.uid);
  const n = ports().length;
  git.falls();
  try {
    const r = await back();
    assert.equal(r.status, 201, r.body);
    await until(() => ports().length === n + 1, 10_000, 'back');
    assert.equal(ports().at(-1), before, 'its own ports');
    assert.equal((await windows()).find((w) => w.uid === made.uid)!.cwd, top);
    await end(made.uid);
  } finally {
    git.answers();
  }
  const removed = await http(ah, 'DELETE', `/api/checkouts/${made.checkoutId}`, { token });
  assert.equal(removed.status, 200, removed.body);
  // Silent from the start, or only by the time the checkout is made again: its branch is there, or that has gone too and is made anew.
  const silent = async (falls: () => void, what: string) => {
    falls();
    try {
      const r = await back();
      assert.deepEqual(code(r), UNANSWERED, `${what}: not in the home folder`);
      assert.match(r.json().error, /the checkout it worked in couldn’t be made again\. Nothing was started: try again\.$/);
      assert.deepEqual([await windows(), existsSync(top)], [[], false], what);
    } finally {
      git.answers();
    }
  };
  const branch = git.says(join(ah.dir, 'files', 'kept'), 'branch', '--list', '--format=%(refname:short)').split('\n').find((b) => b !== 'main');
  await silent(() => git.falls(), 'from the start');
  for (const gone of [false, true]) {
    if (gone && branch) git.says(join(ah.dir, 'files', 'kept'), 'branch', '-D', branch);
    if (gone) await silent(() => git.falls(' branch '), 'at its branch');
    await silent(() => git.falls(' worktree add '), 'at the checkout');
    await silent(() => git.fallsHalfway(), 'halfway');
  }
  const again = await back();
  assert.equal(again.status, 201, again.body);
  assert.equal((await windows()).find((w) => w.uid === made.uid)!.cwd, top);
  assert.equal(readFileSync(join(top, 'a'), 'utf8'), 'a', 'all of it');
  await end(made.uid);
});

test('the look at a folder says whether a session starts in a checkout of its own there', { timeout: 60_000 }, async () => {
  assert.equal((await look(repo('own'))).json().isolates, true);
  const off = await startAh({ presets: PRESETS, checkouts: { autoIsolate: false } });
  try {
    const at = git.repo(join(off.dir, 'files', 'shared'));
    const asked = { token: off.localToken() };
    const r = (await http(off, 'GET', `/api/dir?path=${encodeURIComponent(at)}`, asked)).json();
    assert.deepEqual([r.git, r.hasHead, r.isolates], [true, true, false]);
    assert.equal((await http(off, 'POST', '/api/windows', { ...asked, body: { preset: 'claude', cwd: at } })).json().worktree, undefined);
  } finally {
    await cleanup(off);
  }
});

test('no answer is a time limit or a computer that couldn’t run it, never what git refuses or a computer without git', () => {
  const err = (o: object) => Object.assign(new Error('x'), o);
  for (const e of [{ killed: true, signal: 'SIGTERM', code: null }, { signal: 'SIGKILL' }, { code: 'EAGAIN', syscall: 'spawn git' }, { code: 'EMFILE', syscall: 'spawn git' }]) {
    assert.equal(unanswered(err(e)), true, JSON.stringify(e));
    assert.equal(unanswered(new GitError('not a git repository', err(e))), true);
  }
  for (const e of [{ code: 128, killed: false, signal: null }, { code: 1 }, { code: 'ENOENT', syscall: 'spawn git' }, { code: 'EACCES', syscall: 'spawn git' }, { code: 'ENOSPC', syscall: 'mkdir' }]) assert.equal(unanswered(err(e)), false, JSON.stringify(e));
  assert.equal(unanswered(new GitError('a refusal of ah’s own')), false);
  assert.equal(unanswered(undefined), false);
});
