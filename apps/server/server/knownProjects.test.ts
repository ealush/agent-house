// Which project a folder is in, for "Trust the folder automatically" (docs/spec/02-sessions.md,
// SES-2): what a yes covers, what it doesn't, and which projects are known from the start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureMigrated, getDb } from './db.ts';
import { KnownProjects, projectOfFolder, projectsBefore } from './knownProjects.ts';
import type { SessionRecord } from './registry.ts';
import { TypedYes } from './typedYes.ts';

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'protocol.file.allow=always', ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();
const place = () => realpathSync(mkdtempSync(join(tmpdir(), 'ah-known-')));
function folder(...at: string[]): string {
  const dir = join(...at);
  mkdirSync(dir, { recursive: true });
  return dir;
}
function repo(...at: string[]): string {
  const dir = folder(...at);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}

test('a project is its repository: its folders, its worktrees, and a link to any of them', () => {
  const at = place();
  const app = repo(at, 'app');
  const id = projectOfFolder(app);
  assert.equal(id, git(app, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  assert.equal(projectOfFolder(folder(app, 'web', 'src')), id);
  git(app, 'worktree', 'add', '-q', join(at, '.worktrees', 'app', 'fix'));
  assert.equal(projectOfFolder(join(at, '.worktrees', 'app', 'fix')), id);
  assert.equal(projectOfFolder(folder(at, '.worktrees', 'app', 'fix', 'web')), id);
  // git can write a worktree's links relative to each other, too.
  git(app, '-c', 'worktree.useRelativePaths=true', 'worktree', 'add', '-q', join(at, 'near'));
  assert.equal(projectOfFolder(join(at, 'near')), id);
  symlinkSync(join(app, 'web'), join(at, 'link'));
  assert.equal(projectOfFolder(join(at, 'link')), id);
  // A bare repository beside its worktrees, its folder's `.git` pointing at it.
  const bare = folder(at, 'bare');
  git(at, 'clone', '-q', '--bare', app, join(bare, '.bare'));
  writeFileSync(join(bare, '.git'), 'gitdir: ./.bare\n');
  git(bare, 'worktree', 'add', '-q', join(bare, 'main'));
  assert.equal(projectOfFolder(join(bare, 'main')), projectOfFolder(bare));
  assert.equal(projectOfFolder(join(at, 'gone')), null);
});

test('another repository is another project: a clone, one with the same remote, one inside', () => {
  const at = place();
  const app = repo(at, 'app');
  git(app, 'remote', 'add', 'origin', 'https://github.com/example/app.git');
  const id = projectOfFolder(app);
  const same = repo(at, 'elsewhere', 'app');
  git(same, 'remote', 'add', 'origin', 'https://github.com/example/app.git');
  assert.notEqual(projectOfFolder(same), id);
  git(at, 'clone', '-q', app, join(at, 'clone'));
  assert.notEqual(projectOfFolder(join(at, 'clone')), id);
  assert.notEqual(projectOfFolder(repo(app, 'vendor', 'lib')), id);
  git(app, 'submodule', 'add', '-q', join(at, 'clone'), 'sub');
  assert.notEqual(projectOfFolder(join(app, 'sub')), id);
});

test("a folder that says it's part of your repository isn't, unless the repository says so", () => {
  const at = place();
  const app = repo(at, 'app');
  git(app, 'worktree', 'add', '-q', join(at, 'fix'));
  const id = projectOfFolder(app);
  const got = (name: string, make: (dir: string) => void) => {
    const dir = folder(at, name);
    make(dir);
    assert.equal(projectOfFolder(dir), join(dir, '.git'), name);
  };
  got('points at it', (d) => writeFileSync(join(d, '.git'), `gitdir: ${app}/.git\n`));
  got('points at its worktree', (d) => writeFileSync(join(d, '.git'), `gitdir: ${app}/.git/worktrees/fix\n`));
  got('a link to it', (d) => symlinkSync(join(app, '.git'), join(d, '.git')));
  got("a link to its worktree's", (d) => symlinkSync(join(at, 'fix', '.git'), join(d, '.git')));
  got('shares its objects', (d) => {
    cpSync(join(app, '.git'), join(d, '.git'), { recursive: true });
    writeFileSync(join(d, '.git', 'commondir'), `${app}/.git\n`);
  });
  got('points nowhere', (d) => writeFileSync(join(d, '.git'), 'gitdir: /nowhere\n'));
  got('a pipe', (d) => execFileSync('mkfifo', [join(d, '.git')]));
  // One moved by hand: its repository still lists the old place.
  renameSync(join(at, 'fix'), join(at, 'moved'));
  assert.notEqual(projectOfFolder(join(at, 'moved')), id);
});

test('outside git a folder is itself, and your home folder never covers what is in it', () => {
  const at = place();
  const notes = folder(at, 'notes');
  assert.equal(projectOfFolder(notes), notes);
  assert.equal(projectOfFolder(folder(notes, 'work')), join(notes, 'work'));
  assert.equal(projectOfFolder('/'), '/');
  // Dotfiles kept in a repository at home, or above it.
  const home = repo(at, 'home');
  const got = folder(home, 'Downloads', 'got');
  assert.equal(projectOfFolder(home, home), home);
  assert.equal(projectOfFolder(got, home), got);
  const above = repo(at, 'above');
  assert.equal(projectOfFolder(folder(above, 'me', 'got'), join(above, 'me')), join(above, 'me', 'got'));
  // A repository of its own in there is one as anywhere.
  const app = repo(home, 'code', 'app');
  assert.equal(projectOfFolder(folder(app, 'src'), home), join(app, '.git'));
});

const session = (cwd: string, o: Partial<SessionRecord> = {}): SessionRecord => ({ id: 'u', host: 'desk', harness: 'claude', harnessId: 'c1', cwd, title: 't', status: 'ended', lifecycle: 'ended', createdAt: 1, lastActivityAt: 1, exitCode: null, meta: {}, ...o });
const asks = (agent: string) => agent !== 'quiet';

test('known from the start: the projects where agents have worked on this machine', () => {
  const at = place();
  const app = repo(at, 'app');
  const known = (...sessions: SessionRecord[]) => [...projectsBefore(sessions, asks)];
  const id = join(app, '.git');
  assert.deepEqual(known(session(app), session(folder(app, 'web'))), [id]);
  assert.deepEqual(known(session(folder(at, 'notes'))), [join(at, 'notes')]);
  // A worktree since removed, where ah puts its own and anywhere else.
  assert.deepEqual(known(session(join(at, '.worktrees', 'app', 'gone'))), [id]);
  assert.deepEqual(known(session(join(at, 'gone'), { meta: { 'ah.worktree': { path: join(at, 'gone'), branch: 'x', repo: app } } })), [id]);
  assert.deepEqual(known(session(join(at, 'nothing'))), []);
  assert.deepEqual(known(session(app, { harness: 'shell', harnessId: undefined })), [], 'a shell');
  assert.deepEqual(known(session(app, { harnessId: undefined })), [], 'it may have ended at the question');
  assert.deepEqual(known(session(app, { harness: 'quiet', harnessId: undefined })), [id], 'an agent that never asks');
  assert.deepEqual(known(session(app, { meta: { 'ah.movedIn': 'm1' } })), [], 'came from another machine');
  assert.deepEqual(known(session(app, { meta: { 'ah.migration': { id: 'm1' } } })), []);
  assert.deepEqual(known(session(app, { meta: { 'ah.movedIn': 'm1', 'ah.launchedAs': 'claude' } })), [id], 'and has run here since');
});

test('they are read from the sessions once, and a yes is kept', async () => {
  const at = place();
  const path = join(at, 'ah.db');
  await ensureMigrated(path);
  const app = repo(at, 'app');
  const lib = repo(at, 'lib');
  const later = repo(at, 'later');
  const first = new KnownProjects(getDb(path));
  await first.load(() => projectsBefore([session(app)], asks));
  assert.deepEqual([first.has(app), first.has(lib)], [true, false]);
  first.add(folder(lib, 'src'));
  assert.equal(first.has(lib), true);
  let rows: Array<{ project: string; how: string }> = [];
  for (let i = 0; i < 100 && rows.length < 2; i++) {
    rows = await getDb(path).trustedProject.findMany({ orderBy: { project: 'asc' } });
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.deepEqual(rows.map((r) => [r.project, r.how]), [[join(app, '.git'), 'before'], [join(lib, '.git'), 'yes']]);
  const next = new KnownProjects(getDb(path));
  await next.load(() => projectsBefore([session(app), session(later)], asks));
  assert.deepEqual([next.has(app), next.has(lib), next.has(later)], [true, true, false], 'a session since says nothing');
  rmSync(app, { recursive: true });
  assert.equal(next.has(app), false);
});

test('a yes typed in the terminal counts once the agent that asked speaks', () => {
  const yes: string[] = [];
  const typed = () => {
    const t = new TypedYes();
    t.onYes = (uid, cwd) => yes.push(`${uid} ${cwd}`);
    yes.length = 0;
    return t;
  };
  const w = { windowId: '@1', uid: 'u', pid: 10, cwd: '/p', asking: false, hookAt: 0 };
  let t = typed();
  t.see({ ...w, asking: true }, 100);
  t.see({ ...w, cwd: '/q' }, 101);
  t.see({ ...w, hookAt: 90 }, 102);
  assert.deepEqual(yes, [], 'the question went, and nothing since says why');
  t.see({ ...w, hookAt: 103 }, 103);
  t.see({ ...w, hookAt: 104 }, 104);
  assert.deepEqual(yes, ['u /p'], 'once, for the folder it asked about');

  t = typed();
  t.see({ ...w, asking: true }, 100);
  t.see({ ...w, pid: null }, 101);
  t.see({ ...w, pid: 11, hookAt: 103 }, 103);
  assert.deepEqual(yes, [], 'a no ended it; another one started');
  t.see({ ...w, asking: true }, 110);
  t.see({ ...w, pid: 11, hookAt: 113 }, 113);
  assert.deepEqual(yes, [], 'between two looks, too');

  t = typed();
  t.see({ ...w, asking: true }, 100);
  t.answered('@1', 100);
  t.see({ ...w, asking: true }, 101);
  t.see({ ...w, hookAt: 103 }, 103);
  assert.deepEqual(yes, [], 'ah gave that answer, and knows whose it was');
  t.see({ ...w, pid: 12, asking: true }, 105);
  t.see({ ...w, pid: 12, hookAt: 108 }, 108);
  assert.deepEqual(yes, [], 'too soon after those keys to be sure');
  t.see({ ...w, pid: 13, asking: true }, 120);
  t.see({ ...w, pid: 13, hookAt: 123 }, 123);
  assert.deepEqual(yes, ['u /p'], 'the next agent there is asked afresh');

  t = typed();
  t.answered('@1', 99);
  t.see({ ...w, asking: true }, 100);
  t.see({ ...w, hookAt: 103 }, 103);
  assert.deepEqual(yes, [], "another session's keys, before a look had found the question");
});
