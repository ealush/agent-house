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
import { byPerson } from './http.ts';
import { decision } from './hosts/decision.ts';
import type { Caller } from './auth.ts';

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

test('a yes is to the git folder it was given in: another project put at its path asks again', async () => {
  const at = place();
  const path = join(at, 'ah.db');
  await ensureMigrated(path);
  const db = getDb(path);
  const app = repo(at, 'app');
  const written = async (n: number) => {
    let rows: Array<{ folderId: string | null }> = [];
    for (let i = 0; i < 100; i++) {
      rows = await db.trustedProject.findMany();
      if (rows.length === n && rows.every((r) => r.folderId)) return rows.map((r) => r.folderId);
      await new Promise((r) => setTimeout(r, 20));
    }
    return assert.fail(JSON.stringify(rows));
  };
  // One from before this was kept: it's the project that's there now.
  await db.trustedProject.create({ data: { project: join(app, '.git'), how: 'yes', at: 1 } });
  const load = async () => {
    const k = new KnownProjects(db);
    await k.load(() => new Set());
    return k;
  };
  assert.equal((await load()).has(app), true);
  const [first] = await written(1);
  renameSync(app, join(at, 'gone'));
  const known = await load();
  assert.deepEqual([known.has(app), known.list().length], [false, 1], 'away, it’s still yours to take back');
  repo(at, 'app');
  const other = known.list();
  assert.deepEqual([known.has(app), known.another(app), other.length, other[0].away], [false, true, 1, true], 'another one there: not trusted, and the first one is still seen');
  await known.forget(join(app, '.git'));
  assert.deepEqual([known.another(app), known.list()], [false, []], 'taken back meanwhile');
  known.add(app);
  assert.deepEqual([known.has(app), known.another(app), known.list()[0].away], [true, false, undefined]);
  for (let i = 0; i < 100 && (await written(1))[0] === first; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal((await load()).has(app), true);
  // Work in it moves nothing, and a repository whose git folder has another name is one too.
  writeFileSync(join(app, 'a.txt'), 'a');
  git(app, 'add', '.');
  git(app, 'commit', '-qm', 'more');
  git(app, 'gc', '-q');
  assert.equal(known.has(app), true);
  const bare = (name: string) => (execFileSync('git', ['clone', '-q', '--bare', app, join(at, name)]), git(join(at, name), 'worktree', 'add', '-q', join(at, `${name}-main`), 'main'), join(at, `${name}-main`));
  const tree = bare('store');
  known.add(tree);
  assert.equal(known.has(tree), true);
  renameSync(join(at, 'store'), join(at, 'store-old'));
  rmSync(tree, { recursive: true });
  assert.equal(known.has(bare('store')), false, 'another one at its path');
  // A plain folder is known by where it is.
  known.add(folder(at, 'plain'));
  rmSync(join(at, 'plain'), { recursive: true });
  assert.equal(known.has(folder(at, 'plain')), true);
});

test('only a person signed in is you: not a session, a token any session can read, or a host without sign-in', () => {
  const none = { headers: {} };
  const you = { kind: 'session', session: {} } as Caller;
  const token = { kind: 'token', token: {} } as Caller;
  assert.equal(byPerson(none, you), true);
  assert.equal(byPerson({ headers: { 'x-ah-session': 'abcd1234' } }, you), false);
  assert.equal(byPerson({ headers: { 'x-ah-session': '?' } }, you), false, 'one it can’t read');
  assert.equal(byPerson(none, token), false);
  assert.equal(byPerson(none, { kind: 'open' }), false);
  assert.equal(byPerson(none, { kind: 'session', session: { via: 'native-preview' } } as never), false, "the app's preview of an agent's own page");
  assert.equal(byPerson(none, null), false);
  // On a joined host the hub's word decides, and one that says nothing isn't yes.
  assert.equal(decision.run({ actor: null, mode: 'control', person: true }, () => byPerson(none, token)), true);
  assert.equal(decision.run({ actor: null, mode: 'control' }, () => byPerson(none, you)), false);
});
