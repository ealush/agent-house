// What ah copied into a session's checkout stays in it (copied.ts): nothing that gathers a checkout's work
// takes such a file, by its name, whether its branch still ignores it or not. Each on a real worktree.
import '../test/scratch.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { changedFilesSinceBase } from './checkouts/git.ts';
import { butCopied, copiedHere, copiedInto, noteCopied, noteSetupDue, partName, setupBack, setupBegan, setupDue, setupGiven, setupHad, setupLine, setupLineNote } from './copied.ts';
import { changes, createSnapshot, headInfo, listBranches, listWorktrees, removeWorktree, restoreSnapshot, workingPatch, workingStat, worktreeRoot } from './git.ts';
import { packWork, sayWork } from './migrate/pack.ts';
import { survey } from './migrate/stays.ts';
import { SourceControl } from './scm.ts';
import { changeContext, repoToolEnv, runRepoTool } from './sidechat.ts';

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'maintenance.auto=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const WORDS = 'words-of-the-secret';
// What git writes in quotes when it isn't asked not to, and what more than one byte a letter makes of a name, among them.
const NAMES = ['.env.local', ':odd*', 'local/deep', '.env.né', 'סוד.loc', '😀.loc', '"said".loc', 'two\nlines.loc', ' lead.loc', 'local/ü/\ttab'];
const put = (root: string, path: string, text: string) => (mkdirSync(dirname(join(root, path)), { recursive: true }), writeFileSync(join(root, path), text));

/** A session's checkout with three files copied into it, and one new file of its own. `ignored`: its branch still ignores them. */
async function bed(ignored: boolean) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'ah-copied-')));
  const main = join(parent, 'demo');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  put(main, '.gitignore', '.env*\n:odd*\nlocal/\n*.loc\n');
  put(main, 'a.txt', 'a\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'one');
  const root = join(worktreeRoot(main), 'x');
  git(main, 'worktree', 'add', '-q', '-b', 'x', root);
  await noteCopied(root, NAMES);
  for (const n of NAMES) for (const at of [main, root]) put(at, n, `KEY=${WORDS}\n`);
  if (!ignored) {
    put(root, '.gitignore', '\n');
    git(root, 'commit', '-qam', 'ignores nothing');
  }
  return { parent, main, root, base: git(main, 'rev-parse', 'HEAD') };
}
/** Every blob the repository holds, as text. */
const blobs = (repo: string) => git(repo, 'cat-file', '--batch-all-objects', '--batch-check=%(objecttype) %(objectname)').split('\n').filter((l) => l.startsWith('blob ')).map((l) => git(repo, 'cat-file', 'blob', l.slice(5))).join('\n');

for (const ignored of [true, false]) {
  const when = ignored ? 'ignored' : 'no longer ignored by its branch';

  test(`a copied file, ${when}, is in no list of changes and no count`, async () => {
    const { root, main, base } = await bed(ignored);
    const none = async (what: string, staged: string[] = []) => {
      const c = await changes(root);
      // One that's staged goes into the agent's next commit: you're told which, and never what's in it.
      assert.deepEqual([c.files, c.stat, c.patch, c.branch], [staged.map((path) => ({ code: 'A', path, copied: true })), '', '', 'x'], what);
      assert.deepEqual([(await headInfo(root)).dirty, (await headInfo(root)).changes, (await listBranches(root)).dirty], [0, '', 0], what);
      assert.deepEqual([await workingPatch(root), await workingStat(root)], ['', ''], what);
      assert.equal((await listWorktrees([main]))[0].dirty, 0, what);
      const since = await changedFilesSinceBase(root, base, 'main');
      assert.deepEqual([since.dirty, since.files, since.branch], [0, ignored ? [] : ['.gitignore'], 'x'], what);
    };
    await none('as copied');
    git(root, 'add', '-f', ...NAMES.map((n) => `:(literal)${n}`));
    await none('staged by the agent', [...NAMES].sort());
    const heard = (await changeContext(root)).diff;
    for (const word of [WORDS, ...NAMES]) assert.ok(!heard.includes(word), `staged, the side chat isn’t told: ${word}`);
    git(root, 'reset', '-q');
    put(root, 'new.txt', 'mine\n');
    put(root, 'a.txt', 'changed\n');
    assert.deepEqual((await changes(root)).files.map((f) => f.path).sort(), ['a.txt', 'new.txt'], 'the session’s own work is');
    assert.deepEqual([(await headInfo(root)).dirty, (await listBranches(root)).dirty, (await listWorktrees([main]))[0].dirty, (await changedFilesSinceBase(root, base, 'main')).dirty], [2, 2, 2, 2]);
    assert.match(await workingPatch(root), /\+changed/);
    const told = (await changeContext(root)).diff;
    assert.match(told, /new file: new\.txt/);
    for (const word of [WORDS, ...NAMES]) assert.ok(!told.includes(word), `the side chat isn’t told: ${word}`);
  });

  test(`a copied file, ${when}, is in no snapshot, nor written to the repository, and going back leaves it be`, async () => {
    const { root, main, parent } = await bed(ignored);
    const snap = (turn: number, dir = root) => createSnapshot(dir, { uid: 'u1', turn, indexFile: join(parent, 'idx'), parent: null, maxFileBytes: 1024 });
    put(root, 'new.txt', 'mine\n');
    put(root, 'big.bin', 'x'.repeat(2000));
    const one = await snap(1);
    const has = (commit: string) => git(root, 'ls-tree', '-r', '--name-only', commit).split('\n').sort();
    assert.deepEqual([has(one.commit), one.skipped], [['.gitignore', 'a.txt', 'new.txt'], ['big.bin']]);
    put(root, 'src/b.ts', 'b\n');
    const two = await snap(2, join(root, 'src'));
    assert.deepEqual(has(two.commit), ['.gitignore', 'a.txt', 'new.txt', 'src/b.ts'], 'taken from a folder in it');
    assert.ok(!blobs(main).includes(WORDS));
    await restoreSnapshot(root, { target: one.commit, current: two.commit, indexFile: join(parent, 'idx') });
    assert.ok(!existsSync(join(root, 'src/b.ts')));
    for (const n of NAMES) assert.equal(readFileSync(join(root, n), 'utf8'), `KEY=${WORDS}\n`, n);
  });

  for (const staged of ['', ', staged', ', staged and hidden from git'] as const) test(`a copied file, ${when}${staged}, never goes with a move or kept work, which says it stays`, async () => {
    const { root, parent } = await bed(ignored);
    put(root, 'new.txt', 'mine\n');
    if (staged) git(root, 'add', '-f', 'new.txt', ...NAMES.map((n) => `:(literal)${n}`));
    if (staged.includes('hidden')) git(root, 'update-index', '--skip-worktree', ...NAMES);
    const said = await sayWork(root);
    assert.deepEqual([said.n, said.secrets], [1, []]);
    const packed = await packWork(root, join(parent, 'packed'));
    assert.equal(packed.count, 1);
    // All that's sent, opened beside a clone of what the other machine has.
    const there = join(parent, 'there.git');
    // Not the way git copies a folder on the same disk: that has every object, sent or not.
    execFileSync('git', ['clone', '-q', '--bare', '--no-local', root, there]);
    assert.ok(!blobs(there).includes(WORDS));
    for (const b of [packed.commits, packed.work]) if (b) git(there, 'fetch', '-q', b.path, '+refs/*:refs/packed/*');
    const names = execFileSync('git', ['-C', there, 'log', '--all', '--name-only', '--format=', '-z'], { encoding: 'utf8' }).split(/\0+/);
    assert.ok(names.includes('new.txt'), JSON.stringify(names));
    for (const n of NAMES) assert.ok(!names.includes(n), n);
    assert.ok(!blobs(there).includes(WORDS));
    const s = await survey(root, root, 'x');
    assert.equal(s.dirty, 1);
    assert.deepEqual(s.stays.settings?.some, ['.env.local', '.env.né']);
    if (staged) assert.deepEqual(git(root, 'diff', '--cached', '--name-only').split('\n').length, NAMES.length + 1, 'the agent’s own index is as it was');
  });

  test(`a copied file, ${when}, keeps no finished checkout, and goes with it`, async () => {
    const { root, main } = await bed(ignored);
    put(root, 'new.txt', 'mine\n');
    await assert.rejects(removeWorktree(root, false), /uncommitted changes/);
    for (const n of NAMES) assert.ok(existsSync(join(root, n)), `${n}: still there, as the checkout is`);
    git(root, 'add', 'new.txt');
    git(root, 'commit', '-qm', 'done');
    git(main, 'worktree', 'lock', root);
    await assert.rejects(removeWorktree(root, false), /locked/);
    for (const n of NAMES) assert.ok(existsSync(join(root, n)), `${n}: still there, as a locked checkout is`);
    git(main, 'worktree', 'unlock', root);
    await removeWorktree(root, false);
    assert.ok(!existsSync(root));
    assert.deepEqual(git(main, 'worktree', 'list').split('\n').length, 1);
  });
}

for (const ignored of [true, false]) test(`a staged copy${ignored ? '' : ', no longer ignored,'} keeps no finished checkout, and isn’t lost when something else does`, async () => {
  const { root, main } = await bed(ignored);
  git(root, 'add', '-f', ...NAMES.map((n) => `:(literal)${n}`));
  put(root, 'new.txt', 'mine\n');
  await assert.rejects(removeWorktree(root, false), /uncommitted changes/);
  const there = (what: string) => {
    for (const n of NAMES) assert.equal(readFileSync(join(root, n), 'utf8'), `KEY=${WORDS}\n`, `${n}: ${what}`);
    assert.equal(git(root, 'diff', '--cached', '--name-only').split('\n').length, NAMES.length, `staged as they were: ${what}`);
  };
  there('kept with the session’s own work');
  git(root, 'stash', 'push', '-q', '-u', '--', 'new.txt');
  git(main, 'worktree', 'lock', root);
  await assert.rejects(removeWorktree(root, false), /locked/);
  there('locked');
  git(main, 'worktree', 'unlock', root);
  await removeWorktree(root, false);
  assert.ok(!existsSync(root));
});

test('the side chat can’t read a copied file, by its name, another way of writing it, or a link', async () => {
  const { root, main } = await bed(true);
  const env = (await repoToolEnv(root, null, 'x'))!;
  const read = (path: string) => runRepoTool(env, 'read_file', { path });
  symlinkSync('.env.local', join(root, 'shown.txt'));
  put(main, '.env.local', `KEY=${WORDS}\n`);
  symlinkSync(join(main, '.env.local'), join(root, 'away.txt'));
  for (const path of [...NAMES, './.env.local', 'src/../.env.local', 'local//deep', 'shown.txt', 'away.txt']) {
    const said = await read(path);
    assert.ok(!said.includes(WORDS), path);
    assert.match(said, /stays in it: not shown|escapes the repo/, path);
  }
  const { diff } = await changeContext(root);
  assert.match(diff, /shown\.txt/, 'a link is named');
  assert.ok(!diff.includes(WORDS), 'and what it leads to isn’t read');
  assert.equal(await read('a.txt'), 'a\n');
  git(root, 'add', '-f', '.env.local');
  assert.ok(!(await read('.env.local')).includes(WORDS), 'staged');
  git(root, 'commit', '-qm', 'the project’s now');
  assert.match(await read('.env.local'), new RegExp(WORDS), 'committed, it’s the project’s like any other');
});

for (const staged of [false, true]) test(`work in a folder that took a copy’s name${staged ? ', staged,' : ''} is work like any: seen, counted, moved, kept`, async () => {
  const { root, main, base, parent } = await bed(false);
  const [name] = NAMES;
  // The copy itself was staged before, and is still in the index in the folder's stead.
  git(root, 'add', '-f', `:(literal)${name}`);
  rmSync(join(root, name));
  put(root, `${name}/work.ts`, 'hours of work\n');
  if (staged) git(root, 'add', '-A', '--', `:(literal)${name}/work.ts`);
  const path = `${name}/work.ts`;
  assert.ok((await changes(root)).files.some((f) => f.path === path && !f.copied), JSON.stringify((await changes(root)).files));
  assert.ok((await changedFilesSinceBase(root, base, 'main')).files.includes(path));
  assert.deepEqual([(await headInfo(root)).dirty > 0, (await listWorktrees([main]))[0].dirty > 0, (await sayWork(root)).n], [true, true, 1]);
  const scm = new SourceControl({ pulls: async () => [] });
  await scm.refresh([{ uid: 'u1', root, main, branch: 'x' }]);
  assert.ok(scm.peek({ uid: 'u1', root, main, branch: 'x' })!.dirty! > 0);
  const snap = await createSnapshot(root, { uid: 'u1', turn: 1, indexFile: join(parent, 'idx'), parent: null, maxFileBytes: 1024 });
  assert.ok(git(root, 'ls-tree', '-r', '--name-only', snap.commit).split('\n').includes(path));
  assert.ok(!git(root, 'show', snap.commit).includes(WORDS) && !(await workingPatch(root)).includes(WORDS));
  const packed = await packWork(root, join(parent, 'packed'));
  assert.equal(packed.count, 1);
  const there = join(parent, 'there.git');
  execFileSync('git', ['clone', '-q', '--bare', '--no-local', root, there]);
  for (const b of [packed.commits, packed.work]) if (b) git(there, 'fetch', '-q', b.path, '+refs/*:refs/packed/*');
  assert.ok(git(there, 'log', '--all', '--name-only', '--format=').split('\n').includes(path));
  assert.ok(!blobs(there).includes(WORDS));
  await assert.rejects(removeWorktree(root, false), /uncommitted changes/);
  assert.equal(readFileSync(join(root, path), 'utf8'), 'hours of work\n');
});

test('a copy the agent has written in, that git doesn’t ignore, keeps the checkout: only what ah put there goes unasked', async () => {
  const { root, main } = await bed(false);
  put(root, NAMES[0], `KEY=${WORDS}\nMINE=1\n`);
  // No list of changes shows it, so what keeps the checkout is named.
  assert.deepEqual((await changes(root)).files, []);
  await assert.rejects(removeWorktree(root, false), /uncommitted changes: \.env\.local, copied from the project’s main checkout, isn’t the same there now$/);
  put(main, '.env.né', 'KEY=changed since\n');
  await assert.rejects(removeWorktree(root, false), /uncommitted changes: \.env\.local and 1 more, copied from the project’s main checkout, aren’t the same there now$/);
  put(main, '.env.né', `KEY=${WORDS}\n`);
  put(root, NAMES[0], `KEY=${WORDS}\n`);
  // Half a copy, of an ah that was stopped at it, is nobody's work.
  const part = partName();
  await noteCopied(root, [part]);
  put(root, part, 'KEY=');
  await removeWorktree(root, false);
  assert.ok(!existsSync(root));
});

test('one its branch has committed is the project’s: its changes show like any', async () => {
  const { root } = await bed(false);
  git(root, 'add', '.env.local');
  git(root, 'commit', '-qm', 'committed on purpose');
  assert.deepEqual([await copiedInto(root), await copiedHere(root)], [[...NAMES].sort(), NAMES.slice(1).sort()]);
  put(root, '.env.local', 'KEY=other\n');
  assert.deepEqual((await changes(root)).files.map((f) => f.path), ['.env.local']);
});

test('a setup that’s still to come is one start’s at a time, and runs once, by a line that takes its note', async () => {
  const { root } = await bed(true);
  const is = async (due: boolean, what: string) => assert.equal(await setupDue(root), due, what);
  /** The line of a start as it's entered: whether it ran. */
  const entered = (note: string) => existsSync(note) && (rmSync(note), true);
  const [one, two] = [await setupLineNote(root, 'one'), await setupLineNote(root, 'two')] as [string, string];
  await is(false, 'a checkout that was never to have one');
  assert.equal(await setupLine(root, one), false, 'nor is it typed there');
  await noteSetupDue(root);
  await is(true, 'just made');
  await setupGiven(root);
  await is(false, 'a start has it');
  assert.ok(await setupLine(root, one));
  assert.equal(await setupBegan(one), false);
  await setupBack(root);
  await is(true, 'that start came to nothing');
  assert.equal(entered(one), false, 'and its line, left standing, does nothing');
  await setupGiven(root);
  assert.ok(await setupLine(root, one));
  assert.ok(await setupLine(root, two), 'the next ah has it typed again');
  assert.deepEqual([await setupBegan(one), await setupBegan(two)], [false, false], 'whichever is asked for');
  assert.deepEqual([entered(one), entered(two), entered(two)], [false, true, false]);
  assert.equal(await setupBegan(two), true);
  const git = readFileSync(join(root, '.git'));
  rmSync(join(root, '.git'));
  assert.equal(await setupBegan(two), true, 'also once the setup has taken that away');
  writeFileSync(join(root, '.git'), git);
  await setupBack(root);
  await is(false, 'it ran, whatever became of its start');
  assert.equal(await setupLine(root, one), false);
  await noteSetupDue(root);
  await is(true, 'the checkout is made again');
  assert.ok(await setupLine(root, one));
  await setupHad(root);
  assert.deepEqual([await setupDue(root), entered(one)], [false, false], 'taken back meanwhile');
});

test('nothing is copied into a main checkout, and one with nothing copied asks git nothing more', async () => {
  const { main } = await bed(true);
  assert.deepEqual([await copiedInto(main), await butCopied(main), await butCopied(join(main, 'gone'))], [[], [], []]);
  await assert.rejects(noteCopied(main, ['.env.local']), /a checkout of its own/);
});
