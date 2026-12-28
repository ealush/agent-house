// git that doesn't answer isn't a folder without a repository (docs/spec/18-checkouts.md, CHK-1): a session that would get a
// checkout of its own isn't started in the project's folder instead.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitError, unanswered } from '../server/git.ts';
import { echoAgent, http, startAh } from './helpers.ts';
import { quietGit } from './quietGit.ts';

const dir = mkdtempSync(join(tmpdir(), 'ah-quiet-git-'));
const git = quietGit(dir);
const ah = await startAh({ presets: [{ id: 'claude', name: 'Claude Code', command: echoAgent(dir, 'claude') }, { id: 'shell', name: 'Shell', command: '' }] });
after(async () => {
  git.answers();
  await ah.stop();
  rmSync(dir, { recursive: true, force: true });
});

const repo = (name: string) => git.repo(join(ah.dir, 'files', name));
const token = ah.localToken();
const look = (at: string) => http(ah, 'GET', `/api/dir?path=${encodeURIComponent(at)}`, { token });
const start = (cwd: string, more: Record<string, unknown> = {}) => http(ah, 'POST', '/api/windows', { token, body: { preset: 'claude', cwd, ...more } });
const windows = async () => (await http(ah, 'GET', '/api/state', { token })).json().windows as Array<{ uid: string; cwd: string; branch: string | null }>;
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
  // It answers again: its own checkout, as ever.
  const r = await start(was);
  assert.equal(r.status, 201, r.body);
  assert.match(r.json().worktree, /\.worktrees\/was\//);
});

test('and holds up nothing that starts in the folder anyway: your own word, a shell; nor a folder git says is no repository', { timeout: 120_000 }, async () => {
  const at = repo('here');
  git.falls();
  try {
    for (const more of [{ worktree: false }, { preset: 'shell' }]) {
      const r = await start(at, more);
      assert.deepEqual([r.status, r.json().worktree], [201, undefined], r.body);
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
});

test('no answer is a time limit or a computer that couldn’t run it, never what git refuses or a computer without git', () => {
  const err = (o: object) => Object.assign(new Error('x'), o);
  for (const e of [{ killed: true, signal: 'SIGTERM', code: null }, { signal: 'SIGKILL' }, { code: 'EAGAIN' }, { code: 'EMFILE' }]) {
    assert.equal(unanswered(err(e)), true, JSON.stringify(e));
    assert.equal(unanswered(new GitError('not a git repository', err(e))), true);
  }
  for (const e of [{ code: 128, killed: false, signal: null }, { code: 1 }, { code: 'ENOENT' }, { code: 'EACCES' }]) assert.equal(unanswered(err(e)), false, JSON.stringify(e));
  assert.equal(unanswered(new GitError('a refusal of ah’s own')), false);
  assert.equal(unanswered(undefined), false);
});
