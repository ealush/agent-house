// What a move says stays behind, read from real repositories: each kind of unfinished work git has a
// place for, and nothing said when there is none.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { headInfo } from '../server/git.ts';
import { MANIFEST_VERSION, validManifest, type Stays } from '../server/migrate/manifest.ts';
import { handWritten, staying, stashesOn, statusEntries, survey } from '../server/migrate/stays.ts';

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** A clone at its origin's commit, on a branch of its own. */
function repo(t: TestContext) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), 'ah-stays-')));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const [origin, dir] = [join(top, 'origin.git'), join(top, 'work')];
  git(top, 'init', '-q', '--bare', '-b', 'main', origin);
  git(top, 'clone', '-q', origin, dir);
  git(dir, 'checkout', '-q', '-b', 'main');
  const put = (path: string, text = 'x\n') => (mkdirSync(join(dir, path, '..'), { recursive: true }), writeFileSync(join(dir, path), text));
  put('a');
  put('b');
  put('.gitignore', 'node_modules\ndist/\n*.log\n.env*\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'first');
  git(dir, 'push', '-q', 'origin', 'main');
  git(dir, 'checkout', '-q', '-b', 'ah/fix');
  const look = async () => survey(dir, dir, (await headInfo(dir)).branch);
  return { top, dir, origin, put, look, g: (...a: string[]) => git(dir, ...a) };
}
const told = (stays: Stays) => staying({ from: { host: 'desk' }, session: { cwd: '/work' }, project: { stays } } as any);
const words = (stays: Stays) => told(stays).warnings.map((w) => w.message);

test('a clean checkout: nothing stays, nothing is said', async (t) => {
  const r = repo(t);
  assert.deepEqual(await r.look(), { dirty: 0, changes: null, stays: {} });
  assert.deepEqual(told({}), { warnings: [], notes: [] });
});

test('every uncommitted file counts, in a new folder too, and one more there is another set', async (t) => {
  const r = repo(t);
  r.put('a', 'changed\n');
  for (let i = 0; i < 30; i++) r.put(`new/deep/f${i}`);
  const one = await r.look();
  assert.equal(one.dirty, 31);
  r.put('new/deep/more');
  const two = await r.look();
  assert.notEqual(two.changes, one.changes);
  // The same files changed further are the same set.
  r.put('a', 'changed again\n');
  assert.equal((await r.look()).changes, two.changes);
});

test('ignored files: settings are a warning by name, what a build makes is only said', async (t) => {
  const r = repo(t);
  r.put('.env', 'KEY=1');
  r.put('api/.env.local', 'KEY=2');
  r.put('node_modules/x/.env', 'not the person’s');
  r.put('dist/app.js');
  r.put('run.log');
  const { dirty, stays } = await r.look();
  assert.equal(dirty, 0);
  assert.deepEqual([stays.settings?.some, stays.ignored?.some], [['.env', 'api/.env.local'], ['dist/', 'node_modules/', 'run.log']]);
  const { warnings, notes } = told(stays);
  assert.deepEqual(warnings.map((w) => [w.code, w.blocking, w.message]), [['settings_stay', false, '.env and api/.env.local stay on desk: git ignores them, and the agent may need them']]);
  assert.deepEqual(notes, ['Ignored by git, so they stay on desk: dist/, node_modules/ and run.log.']);
  assert.ok(!JSON.stringify(stays).includes('KEY='), 'names, never what’s in them');
  r.put('.env.test');
  assert.notEqual(told((await r.look()).stays).warnings[0].state, warnings[0].state, 'another one is something new to agree to');
});

test('stashes made on this branch, not the ones of others', async (t) => {
  const r = repo(t);
  r.put('a', 'one\n');
  r.g('stash');
  r.put('a', 'two\n');
  r.g('stash', 'push', '-m', 'half done');
  r.g('checkout', '-q', '-b', 'ah/other');
  r.put('a', 'three\n');
  r.g('stash');
  r.g('checkout', '-q', 'ah/fix');
  const { stays } = await r.look();
  assert.equal(stays.stashes?.n, 2);
  assert.deepEqual(words(stays), ['2 stashes made on this branch stay on desk']);
  assert.deepEqual(stashesOn('WIP on (no branch): 123 x\nOn main: y', null), ['WIP on (no branch): 123 x']);
});

test('repositories inside it, and submodules with work of their own', async (t) => {
  const r = repo(t);
  const lib = join(r.top, 'lib');
  git(r.top, 'clone', '-q', r.origin, lib);
  r.g('submodule', 'add', '-q', r.origin, 'vendor/lib');
  r.g('submodule', 'add', '-q', r.origin, 'vendor/quiet');
  r.g('commit', '-qm', 'submodules');
  assert.deepEqual((await r.look()).stays, {}, 'untouched ones say nothing');
  r.put('vendor/lib/a', 'changed\n');
  // Its commit is recorded, so git calls the folder clean; only its own origin lacks it.
  const quiet = join(r.dir, 'vendor/quiet');
  git(quiet, 'commit', '-q', '--allow-empty', '-m', 'only here');
  r.g('add', 'vendor/quiet');
  r.g('commit', '-qm', 'moved it on');
  git(r.dir, 'init', '-q', 'tool');
  // A worktree of the same repository inside it is no other repository.
  r.g('worktree', 'add', '-q', '-b', 'ah/side', join(r.dir, 'side'));
  const { stays } = await r.look();
  assert.deepEqual([stays.submodules?.some, stays.nested?.some], [['vendor/lib', 'vendor/quiet'], ['tool/']]);
  assert.deepEqual(words(stays), ['tool/ is a repository of its own, and stays on desk', 'work in the submodules vendor/lib and vendor/quiet stays on desk: changes, or commits not pushed']);
});

test('a change git was told not to show is found, and a flag on an unchanged file isn’t one', async (t) => {
  const r = repo(t);
  r.g('update-index', '--assume-unchanged', 'a');
  r.g('update-index', '--skip-worktree', 'b');
  assert.deepEqual((await r.look()).stays, {});
  r.put('a', 'mine\n');
  r.put('b', 'mine\n');
  const { dirty, stays } = await r.look();
  assert.deepEqual([dirty, stays.hidden?.some], [0, ['a', 'b']]);
  // Left out of a sparse checkout, it isn't there to have changed.
  rmSync(join(r.dir, 'b'));
  assert.deepEqual((await r.look()).stays.hidden?.some, ['a']);
});

test('branches on top of its unpushed commits, not the ones it’s on top of, nor what’s pushed', async (t) => {
  const r = repo(t);
  r.g('branch', 'elsewhere');
  r.g('commit', '-q', '--allow-empty', '-m', 'one');
  r.g('branch', 'below');
  r.g('commit', '-q', '--allow-empty', '-m', 'two');
  for (const b of ['above', 'pushed']) {
    r.g('checkout', '-q', '-b', b, 'ah/fix');
    r.g('commit', '-q', '--allow-empty', '-m', b);
  }
  r.g('checkout', '-q', 'ah/fix');
  assert.deepEqual((await r.look()).stays.branches?.some, ['above', 'pushed']);
  r.g('push', '-q', 'origin', 'pushed');
  // Its commits are at the origin with it, so none of the session's are only here.
  assert.deepEqual((await r.look()).stays, {});
});

test('a merge half done', async (t) => {
  const r = repo(t);
  r.put('a', 'ours\n');
  r.g('commit', '-qam', 'ours');
  r.g('checkout', '-q', '-b', 'theirs', 'main');
  r.put('a', 'theirs\n');
  r.g('commit', '-qam', 'theirs');
  r.g('checkout', '-q', 'ah/fix');
  assert.throws(() => r.g('merge', 'theirs'));
  const { dirty, stays } = await r.look();
  assert.deepEqual([dirty, stays.halfway], [1, 'merge']);
});

test('a folder with no git: its files stay, and an empty one has none', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-stays-plain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual((await survey(dir, null, null)).stays, {});
  writeFileSync(join(dir, 'notes.txt'), 'x');
  const { stays } = await survey(dir, null, null);
  assert.deepEqual(words(stays), ['the files in /work stay on desk: it isn’t a git repository, and only the conversation moves'.replace('’', "'")]);
});

test('a folder that can’t be read, or a repository git won’t open, is said to be that; one that’s gone has nothing in it', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-stays-shut-'));
  t.after(() => (chmodSync(dir, 0o700), rmSync(dir, { recursive: true, force: true })));
  writeFileSync(join(dir, 'notes.txt'), 'x');
  chmodSync(dir, 0o000);
  assert.deepEqual((await survey(dir, null, null)).stays, { unread: true });
  chmodSync(dir, 0o700);
  assert.deepEqual((await survey(dir, null, null)).stays, { folder: true });
  mkdirSync(join(dir, '.git'));
  assert.deepEqual((await survey(dir, null, null)).stays, { unread: true });
  assert.deepEqual((await survey(join(dir, 'gone'), null, null)).stays, {});
});

test('git that can’t answer is said, never taken for nothing to say', async (t) => {
  const r = repo(t);
  r.put('a', 'changed\n');
  writeFileSync(join(r.dir, '.git', 'index'), 'not an index');
  assert.deepEqual(await survey(r.dir, r.dir, 'ah/fix'), { dirty: 0, changes: null, stays: { unread: true } });
  assert.deepEqual(told({ unread: true }).warnings.map((w) => w.code), ['work_unread']);
});

test('names are said whole or cut, never as another line, and what a host says of them is checked', () => {
  const spaced = '1 .M N... 100644 100644 100644 0 0 a b\0? new/x y\0' + '2 R. N... 100644 100644 100644 0 0 R100 to it\0from it\0! dist/\0';
  assert.deepEqual(statusEntries(spaced).map((e) => [e.kind, e.path]), [['changed', 'a b'], ['untracked', 'new/x y'], ['changed', 'to it'], ['ignored', 'dist/']]);
  for (const p of ['.env', 'x/.env.production', '.envrc', 'certs/key.pem', 'AuthKey_1.p8', 'id_ed25519', '.claude/settings.local.json', 'local.properties']) assert.ok(handWritten(p), p);
  for (const p of ['.env/', 'environment.js', 'dist/', 'a.log', '.eslintcache', 'monkey.png']) assert.ok(!handWritten(p), p);
  const manifest = (stays: unknown) => ({ version: MANIFEST_VERSION, id: 'mg-00000000', from: { host: 'desk' }, session: { harness: 'claude', harnessId: 'c', cwd: '/work', title: '' }, project: { stays }, files: [{ name: 'transcript', sha256: 'a'.repeat(64), bytes: 1 }], lineage: [], env: [], transcriptName: 't' });
  const some = { n: 1, some: ['a'], mark: 'm' };
  validManifest(manifest({ nested: some, folder: true, halfway: 'rebase' }), 10);
  assert.deepEqual(words({ nested: { n: 2 } } as any).length, 1, 'a hub told nonsense says it couldn’t be read, and doesn’t fall over');
  for (const bad of [null, 'x', { nested: { ...some, some: Array(6).fill('a') } }, { nested: { ...some, some: ['a'.repeat(200)] } }, { settings: { ...some, n: 'many' } }, { halfway: 'done' }, { folder: 'yes' }]) assert.throws(() => validManifest(manifest(bad), 10), /project\.stays/, JSON.stringify(bad));
});

test('a file name with a line break in it is said as one name', async (t) => {
  const r = repo(t);
  r.put('.env.x\nmoved: nothing stays');
  const [w] = told((await r.look()).stays).warnings;
  assert.ok(w.code === 'settings_stay' && !w.message.includes('\n'), w.message);
});
