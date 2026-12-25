// A session's unfinished work, packed in one checkout and put in another (pack.ts, unpack.ts), on
// real repositories: it comes out the same to the byte, the checkout it leaves isn't written to, and
// what arrives can't write or run anything outside the one it goes to.
import '../../test/scratch.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listWork, packWork, sayWork, secretsAmong, secretsInCommits, stackedOn, type Agreed, type Packed } from './pack.ts';
import { secretIn, secretName } from './secrets.ts';
import { badBranch, branchesTaken } from './branchNames.ts';
import { badPath, clashes } from './names.ts';
import { openWork, placeWork } from './unpack.ts';
import type { WorkError } from './workGit.ts';

// A commit or a fetch starts git's own cleanup in the background, which holds a lock in `.git` for a moment
// after it: a print taken then would differ by the test's own doing. pack.ts has it off for itself (workGit.ts).
const NO_CLEANUP = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'maintenance.auto', GIT_CONFIG_VALUE_0: 'false' };
const ENV = { ...process.env, ...NO_CLEANUP, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const gIn = (cwd: string, input: string | Buffer, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { env: ENV, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();

/** Everything in `dir`, `.git` too: names, modes, times, links and bytes. */
function print(dir: string): string {
  const h = createHash('sha256');
  const walk = (d: Buffer) => {
    for (const name of (readdirSync(d, { encoding: 'buffer' }) as Buffer[]).sort(Buffer.compare)) {
      const p = Buffer.concat([d, Buffer.from('/'), name]);
      const s = lstatSync(p, { bigint: true });
      h.update(name).update(`${s.mode} ${s.mtimeNs} ${s.ino} `);
      if (s.isSymbolicLink()) h.update(readlinkSync(p, { encoding: 'buffer' }));
      else if (s.isDirectory()) walk(p);
      else h.update(readFileSync(p));
    }
  };
  walk(Buffer.from(dir));
  return h.digest('hex');
}

/** An origin, the checkout work leaves, and one like it as another machine would clone it. */
function bed(files: Record<string, string> = { a: 'a\n', b: 'b\n' }) {
  const dir = mkdtempSync(join(tmpdir(), 'pack-'));
  const [origin, src, dst] = ['origin.git', 'src', 'dst'].map((d) => join(dir, d));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin], { env: ENV });
  execFileSync('git', ['clone', '-q', origin, src], { env: ENV, stdio: 'ignore' });
  write(src, files);
  g(src, 'add', '-A');
  g(src, 'commit', '-qm', 'base');
  g(src, 'push', '-q', 'origin', 'HEAD:main');
  g(src, 'fetch', '-q');
  execFileSync('git', ['clone', '-q', origin, dst], { env: ENV, stdio: 'ignore' });
  return { dir, origin, src, dst, out: join(dir, 'packed'), tmp: join(dir, 'opened') };
}
type Bed = ReturnType<typeof bed>;
function write(root: string, files: Record<string, string>) {
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(root, p, '..'), { recursive: true });
    writeFileSync(join(root, p), body);
  }
}

/** Brings the checkout to the commits that came along, as the move's own step does. */
const toHead = (b: Bed, p: Packed) => {
  if (!p.commits || g(b.src, 'rev-parse', 'origin/main') === p.head) return;
  g(b.dst, 'fetch', '-q', p.commits.path, 'refs/ah/head');
  g(b.dst, 'reset', '-q', '--hard', p.head);
};
async function move(b: Bed, agreed: Agreed = {}): Promise<Packed> {
  const before = print(b.src);
  const p = await packWork(b.src, b.out, agreed);
  assert.equal(print(b.src), before, 'the checkout it leaves isn’t written to');
  assert.deepEqual(readdirSync(b.out).sort(), [p.commits && 'commits', p.work && 'work'].filter(Boolean), 'only the bundles are left');
  toHead(b, p);
  await placeWork(b.dst, await openWork(b.dst, b.tmp, p, p.commits?.path ?? null, p.work?.path ?? null));
  assert.equal(print(b.src), before);
  return p;
}
const status = (root: string) => g(root, '-c', 'core.quotePath=true', 'status', '--porcelain=v2', '--untracked-files=all', '--no-renames');
const same = (b: Bed) => {
  assert.equal(status(b.dst), status(b.src));
  assert.equal(g(b.dst, 'diff', '--cached'), g(b.src, 'diff', '--cached'));
  assert.equal(g(b.dst, 'diff', '--binary'), g(b.src, 'diff', '--binary'));
};
const refuses = async (what: Promise<unknown>, code: string, paths?: string[]) => {
  const err = (await what.then(() => assert.fail(`not refused: ${code}`), (e) => e)) as WorkError;
  assert.equal(err.code, code, err.stack);
  if (paths) assert.deepEqual(err.more?.paths, paths);
  for (const p of (err.more?.paths as string[]) ?? []) if (p.length > 5) assert.ok(!err.message.includes(p), 'its message names no file');
  return err;
};

test('work packed and put elsewhere is the same: staged, half staged, deleted, executable, links, binary, odd names, unpushed commits', async () => {
  const b = bed({ a: 'one\n', half: '1\n2\n3\n', 'run.sh': 'x\n', gone: 'g\n', 'dir/deep/only': 'o\n', staged: 's\n', 'was-file': 'f\n', back: 'b\n', dropped: 'd\n' });
  symlinkSync('a', join(b.src, 'link'));
  g(b.src, 'add', '-A');
  g(b.src, 'commit', '-qm', 'not pushed');
  write(b.src, { a: 'one\nmore\n', half: '1\nstaged\n3\n', staged: 'new\n', 'new/deep/file': 'n\n', 'with space "and" quotes': 'q\n', '"quoted first': 'q\n', 'two\nlines': 'l\n', 'café': 'é\n' });
  g(b.src, 'add', 'half', 'staged');
  write(b.src, { half: '1\nstaged\n3\nand not\n', 'added and changed': '1\n' });
  g(b.src, 'add', 'added and changed');
  write(b.src, { 'added and changed': '2\n', 'bytes.bin': 'x' });
  writeFileSync(join(b.src, 'bytes.bin'), Buffer.from([0, 1, 255, 13, 10, 0]));
  writeFileSync(join(b.src, 'large'), Buffer.alloc(9 * 1024 * 1024, 'large\n'));
  chmodSync(join(b.src, 'run.sh'), 0o755);
  for (const f of ['gone', 'dir/deep/only', 'was-file', 'link']) unlinkSync(join(b.src, f));
  write(b.src, { 'was-file/now-a-folder': 'in\n' });
  symlinkSync('../nowhere', join(b.src, 'link'));
  g(b.src, 'rm', '-q', 'dropped');
  g(b.src, 'rm', '-q', '--cached', 'back');
  // A name that isn't UTF-8: a Mac's disk takes none.
  if (process.platform === 'linux') writeFileSync(Buffer.concat([Buffer.from(`${b.src}/not-utf8-`), Buffer.from([0xff, 0xfe])]), 'x');
  const p = await move(b);
  same(b);
  assert.equal(p.branch, 'main');
  assert.equal(readFileSync(join(b.dst, 'half'), 'utf8'), '1\nstaged\n3\nand not\n');
  assert.equal(readlinkSync(join(b.dst, 'link')), '../nowhere');
  assert.equal(statSync(join(b.dst, 'run.sh')).mode & 0o100, 0o100);
  assert.ok(!existsSync(join(b.dst, 'dir')), 'a folder that held only a deleted file is gone too');
  for (const f of [p.commits!, p.work!]) assert.equal(statSync(f.path).mode & 0o777, 0o600);
  assert.equal(statSync(b.out).mode & 0o777, 0o700);
});

test('only what there is goes: nothing, only commits, only staged, only new files', async () => {
  const none = await move(bed());
  assert.deepEqual([none.commits, none.work, none.count], [null, null, 0]);

  const c = bed();
  g(c.src, 'commit', '-q', '--allow-empty', '-m', 'more');
  const commits = await move(c);
  assert.ok(commits.commits && !commits.work);
  assert.equal(g(c.dst, 'log', '-1', '--format=%s'), 'more');

  const s = bed();
  write(s.src, { a: 'staged\n' });
  g(s.src, 'add', 'a');
  const staged = await move(s);
  assert.ok(staged.commits && !staged.work);
  same(s);

  const n = bed();
  write(n.src, { new: 'n\n' });
  const files = await move(n);
  assert.ok(!files.commits && files.work);
  same(n);
  assert.throws(() => g(n.dst, 'cat-file', '-e', gIn(n.dst, 'n\n', 'hash-object', '--stdin')), 'a file that isn’t staged leaves nothing in the repository there');
});

test('a worktree’s work goes from the worktree: its own index, not the repository’s', async () => {
  const b = bed();
  const wt = join(b.dir, 'wt');
  g(b.src, 'worktree', 'add', '-q', '-b', 'side', wt);
  write(b.src, { a: 'the main checkout’s\n' });
  write(wt, { a: 'staged\n', b: 'not\n' });
  g(wt, 'add', 'a');
  const before = [print(b.src), print(wt)];
  const p = await packWork(wt, b.out);
  assert.deepEqual([print(b.src), print(wt)], before);
  assert.equal(p.branch, 'side');
  await placeWork(b.dst, await openWork(b.dst, b.tmp, p, p.commits!.path, p.work!.path));
  assert.equal(status(b.dst), status(wt));
});

test('files arrive byte for byte, whatever line endings and filters the repository asks for, and its programs aren’t run on them there', async () => {
  const b = bed({ '.gitattributes': '*.bat text eol=crlf\n*.up filter=up\n', 'old.bat': 'x\r\n', 'same.bat': 'same\r\n' });
  const ran = join(b.dir, 'ran');
  // Both have the filter set up, and hooks, and a file watcher: here they'd say so.
  g(b.dst, 'config', 'filter.up.smudge', `touch ${ran}; tr a-z A-Z`);
  for (const root of [b.src, b.dst]) {
    g(root, 'config', 'core.fsmonitor', `touch ${ran}-watcher; false`);
    for (const hook of ['post-checkout', 'post-index-change', 'reference-transaction', 'pre-auto-gc', 'post-commit']) writeFileSync(join(root, '.git/hooks', hook), `#!/bin/sh\ntouch ${ran}-hook\n`, { mode: 0o755 });
  }
  write(b.src, { 'old.bat': 'x\r\nstaged\r\n', 'new.bat': 'n\r\nmixed\n', 'name.up': 'lower\n' });
  writeFileSync(join(b.src, 'same.bat'), 'same\r\n');
  g(b.src, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', 'add', 'old.bat');
  await move(b);
  for (const f of ['old.bat', 'new.bat', 'same.bat', 'name.up']) assert.deepEqual(readFileSync(join(b.dst, f)), readFileSync(join(b.src, f)), f);
  assert.deepEqual(readdirSync(b.dir).filter((f) => f.startsWith('ran')), []);
});

test('a file git was told not to look at goes when it’s changed', async () => {
  const b = bed({ a: 'a\n', b: 'b\n', c: 'c\n' });
  g(b.src, 'update-index', '--assume-unchanged', 'a');
  g(b.src, 'update-index', '--skip-worktree', 'b', 'c');
  write(b.src, { a: 'changed\n', b: 'too\n' });
  assert.equal((await move(b)).count, 2);
  assert.deepEqual(['a', 'b', 'c'].map((f) => readFileSync(join(b.dst, f), 'utf8')), ['changed\n', 'too\n', 'c\n']);
});

test('what git ignores, a repository inside and a submodule’s own changes stay', async () => {
  const b = bed({ '.gitignore': 'build\n.env\n', a: 'a\n' });
  g(b.src, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', b.origin, 'sub');
  g(b.src, 'commit', '-qm', 'sub');
  write(b.src, { 'build/out': 'o\n', '.env': 'KEY=1\n', 'sub/a': 'inside\n', a: 'changed\n' });
  execFileSync('git', ['init', '-q', join(b.src, 'inner')], { env: ENV });
  write(b.src, { 'inner/x': 'x\n' });
  await move(b);
  assert.deepEqual(readdirSync(b.dst).sort(), ['.git', '.gitignore', '.gitmodules', 'a', 'sub']);
  assert.deepEqual(readdirSync(join(b.dst, 'sub')), []);
});

test('a file that looks like a secret stops it until each is ticked or left; one left goes as it’s committed', async () => {
  const b = bed({ a: 'a\n', 'config.pem': 'old\n' });
  const key = `-----BEGIN ${'OPENSSH PRIVATE'} KEY-----\n`;
  write(b.src, { '.env.local': 'X=1\n', 'notes.txt': `the key:\n${key}`, 'config.pem': 'new\n', a: 'work\n' });
  g(b.src, 'add', 'config.pem');
  const all = ['.env.local', 'config.pem', 'notes.txt'];
  await refuses(packWork(b.src, b.out), 'work_secret', all);
  assert.ok(!existsSync(b.out), 'nothing of it stays');
  await refuses(packWork(b.src, b.out, { secrets: ['.env.local'], leave: ['config.pem'] }), 'work_secret', ['notes.txt']);
  await move(b, { secrets: ['.env.local'], leave: ['config.pem', 'notes.txt'] });
  assert.equal(readFileSync(join(b.dst, 'config.pem'), 'utf8'), 'old\n');
  assert.ok(existsSync(join(b.dst, '.env.local')) && !existsSync(join(b.dst, 'notes.txt')));
  assert.equal(status(b.dst).split('\n').length, 2, 'the one left is as committed, not deleted');
  // What's left is in neither bundle, not even as something nobody points at.
  for (const f of ['commits', 'work']) {
    if (!existsSync(join(b.out, f))) continue;
    const look = join(b.dir, `look-${f}`);
    execFileSync('git', ['clone', '-q', '--bare', b.origin, look], { env: ENV });
    g(look, 'fetch', '-q', join(b.out, f), '+refs/ah/*:refs/ah/*');
    assert.equal(g(look, 'cat-file', '--batch-check', '--batch-all-objects').includes(gIn(b.src, 'new\n', 'hash-object', '--stdin')), false);
  }
});

/** Made up: the shape of a token, and nobody's. */
const TOKEN = `ghp_${'a1B2'.repeat(9)}`;

test('a secret that’s staged and no longer in the file stops it too: taken out on disk, or the file deleted', async () => {
  const b = bed();
  write(b.src, { 'conf.ts': `const t = '${TOKEN}';\n` });
  g(b.src, 'add', 'conf.ts');
  write(b.src, { 'conf.ts': 'const t = process.env.T;\n' });
  const err = await refuses(packWork(b.src, b.out), 'work_secret', ['conf.ts']);
  assert.deepEqual(err.more?.secrets, [{ path: 'conf.ts', in: 'staged' }], 'who looks at the file won’t see it: said where it is');
  assert.ok(!existsSync(b.out));

  const c = bed();
  write(c.src, { '.env': 'A=1\n', 'both.pem': 'x\n' });
  g(c.src, 'add', '-f', '.env', 'both.pem');
  unlinkSync(join(c.src, '.env'));
  assert.deepEqual((await refuses(packWork(c.src, c.out), 'work_secret', ['.env', 'both.pem'])).more?.secrets, [{ path: '.env', in: 'staged' }, { path: 'both.pem', in: 'both' }]);

  // One tick is for both versions of it; left, neither goes.
  await move(b, { secrets: ['conf.ts'] });
  same(b);
  await move(c, { leave: ['.env', 'both.pem'] });
  assert.equal(status(c.dst), '');
});

test('a secret in an unpushed commit stops it until that’s agreed to: it can’t be left out', async () => {
  const b = bed();
  write(b.src, { 'conf.ts': `const t = '${TOKEN}';\n` });
  g(b.src, 'add', '-A');
  g(b.src, 'commit', '-qm', 'oops');
  write(b.src, { 'conf.ts': 'clean\n' });
  g(b.src, 'commit', '-qam', 'better');
  for (const agreed of [{}, { secrets: ['conf.ts'] }, { leave: ['conf.ts'] }, { committed: ['other'] }]) {
    await refuses(packWork(b.src, b.out, agreed), 'work_secret_committed', ['conf.ts']);
    assert.ok(!existsSync(b.out));
  }
  await move(b, { committed: ['conf.ts'] });
  same(b);
});

test('a file too long to be read whole is said to be that, on disk, staged and committed', async () => {
  const b = bed();
  const long = 'x'.repeat(1024 * 1024 + 10);
  write(b.src, { committed: `${long}${TOKEN}`, early: `${TOKEN} ${long}` });
  g(b.src, 'add', '-A');
  g(b.src, 'commit', '-qm', 'long');
  const c = await secretsInCommits(b.src);
  assert.deepEqual([c.secrets.map((x) => x.path), c.partly], [['early'], ['committed']]);
  write(b.src, { staged: `${long}1`, disk: `${long}2` });
  g(b.src, 'add', 'staged');
  write(b.src, { staged: 'short\n' });
  const w = await secretsAmong(b.src, (await listWork(b.src)).items);
  assert.deepEqual([w.secrets, w.partly], [[], ['disk', 'staged']]);
});

test('a file that wasn’t on the list stops it, a listed one that changed since doesn’t', async () => {
  const b = bed();
  write(b.src, { a: 'later than the list\n', surprise: 's\n' });
  await refuses(packWork(b.src, b.out, { listed: ['a'] }), 'work_new_files', ['surprise']);
  await move(b, { listed: ['a', 'surprise'] });
  same(b);
});

test('a file something is still writing stops it, and nothing of it stays', async () => {
  const b = bed();
  write(b.src, { log: '' });
  const writer = spawn(process.execPath, ['-e', `const f=require('fs');setInterval(()=>f.appendFileSync(${JSON.stringify(join(b.src, 'log'))},'x'),1)`]);
  try {
    while (!statSync(join(b.src, 'log')).size) await new Promise((r) => setTimeout(r, 20));
    await refuses(packWork(b.src, b.out), 'work_moving', ['log']);
    assert.ok(!existsSync(b.out));
    await packWork(b.src, b.out, { leave: ['log'] });
  } finally {
    writer.kill();
  }
});

test('what can’t go whole is refused, with the reason: a merge half done, conflicts, no commit yet, LFS', async () => {
  const b = bed();
  g(b.src, 'switch', '-qc', 'other');
  write(b.src, { a: 'theirs\n' });
  g(b.src, 'commit', '-qam', 'theirs');
  g(b.src, 'switch', '-q', 'main');
  write(b.src, { a: 'ours\n' });
  g(b.src, 'commit', '-qam', 'ours');
  assert.throws(() => g(b.src, 'merge', 'other'));
  await refuses(packWork(b.src, b.out), 'work_halfway');
  rmSync(join(b.src, '.git/MERGE_HEAD'));
  await refuses(packWork(b.src, b.out), 'work_unmerged', ['a']);

  const empty = join(b.dir, 'empty');
  execFileSync('git', ['init', '-q', empty], { env: ENV });
  await refuses(packWork(empty, b.out), 'work_no_commit');

  const l = bed({ '.gitattributes': '*.big filter=lfs\n' });
  write(l.src, { 'x.big': 'a pointer\n' });
  await packWork(l.src, join(l.dir, 'unstaged'));
  g(l.src, 'add', 'x.big');
  await refuses(packWork(l.src, l.out), 'work_lfs', ['x.big']);
  g(l.src, 'commit', '-qm', 'big');
  await refuses(packWork(l.src, l.out), 'work_lfs', ['x.big']);
});

test('a secret in an unpushed commit is found, even one a later commit took out', async () => {
  const b = bed();
  write(b.src, { '.env': 'A=1\n', 'plain.txt': `token ghp_${'a1B2'.repeat(9)}\n`, fine: 'f\n' });
  g(b.src, 'add', '-A');
  g(b.src, 'commit', '-qm', 'oops');
  g(b.src, 'rm', '-q', '.env');
  g(b.src, 'commit', '-qm', 'better');
  assert.deepEqual((await secretsInCommits(b.src)).secrets.map((x) => x.path), ['.env', 'plain.txt']);
  g(b.src, 'push', '-q', 'origin', 'HEAD:main');
  assert.deepEqual(await secretsInCommits(b.src), { secrets: [], partly: [] });
});

/** A bundle made by hand, as somebody would who means harm: `entries` are a tree's, name and all. */
function forged(b: Bed, entries: Array<[mode: string, name: string, body: string | Buffer | { tree: string }]>): Packed {
  mkdirSync(b.out);
  const id = (body: string | Buffer | { tree: string }) => (typeof body === 'object' && 'tree' in body ? body.tree : gIn(b.src, body, 'hash-object', '-w', '--stdin'));
  const raw = Buffer.concat(entries.map(([mode, name, body]) => Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(id(body), 'hex')])));
  const tree = gIn(b.src, raw, 'hash-object', '-t', 'tree', '-w', '--literally', '--stdin');
  const head = g(b.src, 'rev-parse', 'HEAD');
  const files = g(b.src, 'commit-tree', tree, '-p', head, '-m', 'files');
  g(b.src, 'update-ref', 'refs/ah/files', files);
  const path = join(b.out, 'work');
  g(b.src, 'bundle', 'create', '-q', path, 'refs/ah/files', `^${head}`);
  const base = g(b.src, 'rev-parse', 'HEAD^{tree}');
  return { v: 1, format: 'sha1', branch: 'main', head, staged: head, files, trees: { staged: base, files: tree }, count: 1, bytes: 1, commits: null, work: { path, size: statSync(path).size, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') } };
}
const subtree = (b: Bed, name: string, body: string) => ({ tree: gIn(b.src, Buffer.concat([Buffer.from(`100755 ${name}\0`), Buffer.from(gIn(b.src, body, 'hash-object', '-w', '--stdin'), 'hex')]), 'hash-object', '-t', 'tree', '-w', '--literally', '--stdin') });

test('a name that leaves the folder, or goes into git’s own, isn’t taken: nothing is written', async () => {
  const cases: Array<[string, (b: Bed) => Parameters<typeof forged>[1]]> = [
    ['up and out', (b) => [['40000', '..', subtree(b, 'escaped', 'x')]]],
    ['with slashes', () => [['100644', '../escaped', 'x']]],
    ['from the root', (b) => [['100644', `${b.dir}/escaped`, 'x']]],
    ['a hook', (b) => [['40000', '.git', subtree(b, 'config', '[core]\n')]]],
    ['a hook, as a Mac reads it', (b) => [['40000', '.GiT', subtree(b, 'config', '[core]\n')]]],
    ['with a character not seen', (b) => [['40000', '.g\u200cit', subtree(b, 'config', '[core]\n')]]],
  ];
  await Promise.all(
    cases.map(async ([what, entries]) => {
      const b = bed();
      const p = forged(b, entries(b));
      const before = print(b.dst);
      const err = (await openWork(b.dst, b.tmp, p, null, p.work!.path).then(() => assert.fail(`taken: ${what}`), (e) => e)) as WorkError;
      assert.equal(err.code, 'work_refused', what);
      assert.equal(print(b.dst), before, what);
      assert.ok(!existsSync(join(b.dir, 'escaped')) && !existsSync(b.tmp), what);
    }),
  );
});

test('ah’s own look at the names holds where git’s doesn’t, and a mode git reads as another is told by the comparison', async () => {
  const b = bed();
  const p = forged(b, [['40000', '..', subtree(b, 'escaped', 'x')], ['40000', '.GiT', subtree(b, 'config', 'x')], ['100644', '/etc/x', 'x']]);
  const off = { GIT_CONFIG_COUNT: '3', ...Object.fromEntries(['hasDotdot', 'hasDotgit', 'fullPathname'].flatMap((m, i) => [[`GIT_CONFIG_KEY_${i}`, `fetch.fsck.${m}`], [`GIT_CONFIG_VALUE_${i}`, 'ignore']])) };
  Object.assign(process.env, off);
  try {
    await refuses(openWork(b.dst, b.tmp, p, null, p.work!.path), 'work_refused', ['../escaped', '.GiT/config', '/etc/x']);
  } finally {
    for (const k of Object.keys(off)) delete process.env[k];
  }
  const m = bed();
  const odd = forged(m, [['100777', 'a', 'x']]);
  await refuses(placeWork(m.dst, await openWork(m.dst, m.tmp, odd, null, odd.work!.path)), 'work_differs');
});

test('a link is made and never followed: one that arrives, one committed before, one that’s there already', async () => {
  const b = bed({ a: 'a\n', '.gitignore': 'there\n' });
  const outside = join(b.dir, 'outside');
  mkdirSync(outside);
  // Committed as a link out of the checkout, and the work has a folder in its place.
  symlinkSync(outside, join(b.src, 'd'));
  g(b.src, 'add', '-A');
  g(b.src, 'commit', '-qm', 'link');
  unlinkSync(join(b.src, 'd'));
  write(b.src, { 'd/file': 'in the folder\n' });
  symlinkSync(outside, join(b.src, 'to'));
  await move(b);
  same(b);
  assert.deepEqual(readdirSync(outside), []);
  assert.ok(lstatSync(join(b.dst, 'd')).isDirectory());

  // A link on this machine, where git doesn't look, in the way of a file that arrives.
  const c = bed({ a: 'a\n', '.gitignore': 'there\n' });
  mkdirSync(join(c.dir, 'outside'));
  write(c.src, { 'there/file': 'x\n' });
  g(c.src, 'add', '-f', 'there/file');
  const p = await packWork(c.src, c.out);
  symlinkSync(join(c.dir, 'outside'), join(c.dst, 'there'));
  await refuses(placeWork(c.dst, await openWork(c.dst, c.tmp, p, p.commits!.path, null)), 'work_refused', ['there']);
  assert.deepEqual(readdirSync(join(c.dir, 'outside')), []);
  // And a file there isn't written over.
  unlinkSync(join(c.dst, 'there'));
  write(c.dst, { 'there/file': 'mine\n' });
  await refuses(placeWork(c.dst, await openWork(c.dst, join(c.dir, 'again'), p, p.commits!.path, null)), 'work_refused', ['there/file']);
  assert.equal(readFileSync(join(c.dst, 'there/file'), 'utf8'), 'mine\n');
});

test('what isn’t what was sent isn’t taken: cut short, changed, swapped, another commit, a part missing', async () => {
  const b = bed();
  write(b.src, { a: 'staged\n' });
  g(b.src, 'add', 'a');
  write(b.src, { a: 'more\n', new: 'n\n' });
  const p = await packWork(b.src, b.out);
  const [commits, work] = [p.commits!.path, p.work!.path];
  const before = print(b.dst);
  const cut = join(b.dir, 'cut');
  writeFileSync(cut, readFileSync(work).subarray(0, -30));
  const cutOnly = { ...p, work: { ...p.work!, sha256: createHash('sha256').update(readFileSync(cut)).digest('hex') } };
  const other = g(b.src, 'commit-tree', 'HEAD^{tree}', '-m', 'x');
  const tries: Array<[Packed, string | null, string | null]> = [
    [p, commits, cut],
    [cutOnly, commits, cut],
    [p, work, commits],
    [{ ...p, work: { ...p.work!, sha256: p.commits!.sha256 } }, commits, work],
    [p, null, work],
    [p, commits, null],
    [{ ...p, trees: { ...p.trees, files: p.trees.staged } }, commits, work],
    [{ ...p, trees: { ...p.trees, staged: p.trees.files } }, commits, work],
    [{ ...p, files: p.staged }, commits, work],
    [{ ...p, head: other }, commits, work],
    [{ ...p, head: '--upload-pack=x' }, commits, work],
  ];
  for (const [i, [packed, c, w]] of tries.entries()) {
    const err = (await openWork(b.dst, b.tmp, packed, c, w).then(() => assert.fail(`taken: ${i}`), (e) => e)) as WorkError;
    assert.equal(err.code, 'work_refused', `${i}: ${err.stack}`);
    assert.ok(!existsSync(b.tmp), `${i}`);
  }
  assert.equal(print(b.dst), before);
  await placeWork(b.dst, await openWork(b.dst, b.tmp, p, commits, work));
  same(b);
});

test('it never goes on top of anything: a checkout with changes, or at another commit, and one that changes meanwhile is told apart', async () => {
  const b = bed();
  write(b.src, { a: 'work\n' });
  const p = await packWork(b.src, b.out);
  write(b.dst, { b: 'mine\n' });
  await refuses(placeWork(b.dst, await openWork(b.dst, b.tmp, p, null, p.work!.path)), 'work_not_empty', ['b']);
  assert.equal(readFileSync(join(b.dst, 'a'), 'utf8'), 'a\n');
  g(b.dst, 'commit', '-qam', 'mine');
  await refuses(placeWork(b.dst, await openWork(b.dst, join(b.dir, 'o2'), p, null, p.work!.path)), 'work_refused');
  g(b.dst, 'reset', '-q', '--hard', p.head);
  const opened = await openWork(b.dst, join(b.dir, 'o3'), p, null, p.work!.path);
  await placeWork(b.dst, opened);
  const { sameWork } = await import('./unpack.ts');
  await sameWork(b.dst, opened);
  appendFileSync(join(b.dst, 'a'), 'somebody\n');
  write(b.dst, { extra: 'e\n' });
  await refuses(sameWork(b.dst, opened), 'work_differs', ['a', 'extra']);
});

test('names that can’t be, that clash on a Mac, and that look like secrets', () => {
  for (const p of ['', '/etc/x', 'a/../b', '..', 'a//b', './a', '.git', 'a/.git/config', '.GIT', '.git.', '.git ', '.git::$INDEX_ALLOCATION', 'GIT~1', '.git\\x', 'a\0b']) assert.ok(badPath(p), JSON.stringify(p));
  for (const p of ['a', '.gitignore', '.github/x', 'a.git', '...', 'git', 'a b', '..a']) assert.ok(!badPath(p), p);
  const raw = (s: string) => Buffer.from(s).toString('latin1');
  assert.deepEqual(clashes(['README', 'Readme', 'a/x', 'A/y', 'b/x', 'b/y'].map(raw)), [['README', 'Readme'], ['a', 'A']]);
  assert.deepEqual(clashes([raw('caf\u00e9'), raw('cafe\u0301')]), [['caf\u00e9', 'cafe\u0301']]);
  assert.deepEqual(clashes(['a', 'b/a', 'b/c'].map(raw)), []);
  for (const p of ['.env', 'x/.env.local', 'AuthKey_ABC.p8', 'id_ed25519', '.npmrc', 'server.key', 'deploy_rsa', 'credentials.json']) assert.ok(secretName(p), p);
  for (const p of ['.env.example', 'id_rsa.pub', 'environment.ts', 'key.ts', 'monkey', 'README.md']) assert.ok(!secretName(p), p);
  for (const t of [`AKIA${'A1B2'.repeat(4)}`, `sk-ant-${'a1b2'.repeat(10)}`, `npm_${'a1B2'.repeat(9)}`]) assert.ok(secretIn(`x = "${t}"`), t.slice(0, 8));
  for (const t of ['sk-learn', 'BEGIN PUBLIC KEY', 'ghp_short', 'const xoxo = 1']) assert.ok(!secretIn(t), t);
});

test('branches stacked on its unpushed commits go along by name, but not one with a secret, or in LFS, or a name git wouldn’t take', async () => {
  const b = bed();
  const on = (name: string, files: Record<string, string>) => {
    g(b.src, 'checkout', '-q', '-b', name, 'HEAD');
    write(b.src, files);
    g(b.src, 'add', '-f', '-A');
    g(b.src, 'commit', '-qm', name);
    g(b.src, 'checkout', '-q', '-');
  };
  on('pushed-only', { p: 'p' });
  assert.deepEqual(await stackedOn(b.src, 'main'), { go: [], stay: [] }, 'nothing of its own is unpushed');
  write(b.src, { a: 'one\n' });
  g(b.src, 'commit', '-qam', 'one');
  g(b.src, 'branch', 'below');
  write(b.src, { a: 'two\n' });
  g(b.src, 'commit', '-qam', 'two');
  g(b.src, 'branch', 'same');
  on('above/one', { x: 'x' });
  on('has-secret', { 'deploy.pem': 'not one really' });
  on('in-lfs', { '.gitattributes': '*.bin -text filter=lfs\n', 'big.bin': 'version https://git-lfs.github.com/spec/v1\n' });
  g(b.src, 'branch', 'odd\u200bname', 'above/one');
  const { go, stay } = await stackedOn(b.src, 'main');
  assert.deepEqual(go, ['above/one', 'below', 'same'].map((name) => ({ name, id: g(b.src, 'rev-parse', name) })));
  assert.deepEqual(stay.sort(), ['has-secret', 'in-lfs', 'odd\u200bname']);
  const said = await sayWork(b.src);
  assert.deepEqual([said.branches, said.branchesStay?.n], [['above/one', 'below', 'same'], 3]);
  assert.ok(!said.branchesStay!.some.join().includes('\u200b'), 'what isn’t seen in a name is');
  const before = print(b.src);
  const packed = await move(b, { branches: ['above/one', 'below'] });
  assert.deepEqual(packed.branches?.map((x) => x.name), ['above/one', 'below']);
  assert.equal(print(b.src), before);
  // A secret turns up on one that was agreed to, or it's gone: nothing is packed.
  g(b.src, 'checkout', '-q', 'above/one');
  write(b.src, { 'id_rsa': 'k' });
  g(b.src, 'add', '-f', 'id_rsa');
  g(b.src, 'commit', '-qm', 'oh');
  g(b.src, 'checkout', '-q', 'main');
  for (const branches of [['above/one'], ['never-was']]) await assert.rejects(packWork(b.src, join(b.dir, `p-${branches[0].slice(0, 5)}`), { branches }), { code: 'work_branches' });
  // One that isn't where it's said to be, and one with a name that would be something else to git.
  for (const branches of [[{ ...packed.branches![0], id: packed.head }, packed.branches![1]], [{ ...packed.branches![0], name: '../../HEAD' }], [{ ...packed.branches![0], name: '-D' }]])
    await assert.rejects(openWork(b.dst, join(b.dir, 'forged'), { ...packed, branches }, packed.commits!.path, packed.work?.path ?? null), { code: 'work_refused' });
});

test('names of branches: git’s own rules, and one that’s there or in the way of another', () => {
  for (const n of ['', '-x', 'a..b', 'a b', 'a//b', '/a', 'a/', '.a', 'a/.b', 'a.lock', 'a.lock/b', 'a.', 'a@{1}', 'HEAD', '@', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[b', 'a\\b', 'a\nb', 'x'.repeat(201)]) assert.ok(badBranch(n), JSON.stringify(n));
  for (const n of ['a', 'ah/fix-1', 'a@b', 'ünder', 'a.b', 'x'.repeat(200)]) {
    assert.ok(!badBranch(n), n);
    execFileSync('git', ['check-ref-format', '--branch', n]);
  }
  assert.deepEqual(branchesTaken(['a', 'a/b', 'c/d', 'e', 'Main', 'x/y'], ['main', 'c', 'x/y/z'], false), ['a/b', 'c/d', 'x/y']);
  assert.deepEqual(branchesTaken(['Main', 'New', 'new'], ['main'], true), ['Main', 'new']);
});
