// What a move put in the checkout it made is taken back with it when the move doesn't happen, also
// when this machine was killed halfway; and never once anything there is somebody's (prepare.ts, unpack.ts).
import '../../test/scratch.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packWork } from './pack.ts';
import { make, unmake, type Made, type Prepare } from './prepare.ts';
import { openWork, placeWork } from './unpack.ts';

Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** A source with work in it, packed, and this machine's clone of its project with a worktree still to be made. */
async function bed(many = 0) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'back-')));
  const [origin, src, repo] = ['origin.git', 'src', 'repo'].map((d) => join(dir, d));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['clone', '-q', origin, src], { stdio: 'ignore' });
  for (const [f, body] of Object.entries({ a: 'a\n', gone: 'g\n', '.gitignore': 'build\n' })) writeFileSync(join(src, f), body);
  g(src, 'add', '-A');
  g(src, 'commit', '-qm', 'base');
  g(src, 'push', '-q', 'origin', 'HEAD:main');
  g(src, 'fetch', '-q');
  execFileSync('git', ['clone', '-q', origin, repo], { stdio: 'ignore' });
  writeFileSync(join(src, 'a'), 'staged\n');
  mkdirSync(join(src, 'build'));
  writeFileSync(join(src, 'build', 'kept'), 'ignored, and staged all the same\n');
  g(src, 'add', '-f', 'a', 'build/kept');
  writeFileSync(join(src, 'a'), 'and more\n');
  rmSync(join(src, 'gone'));
  mkdirSync(join(src, 'new'));
  writeFileSync(join(src, 'new', 'two\nlines'), 'n\n');
  writeFileSync(join(src, 'new', 'run'), 'x\n');
  chmodSync(join(src, 'new', 'run'), 0o755);
  symlinkSync('nowhere', join(src, 'link'));
  for (let i = 0; i < many; i++) writeFileSync(join(src, 'new', `f${i}`), `${i}\n`.repeat(20_000));
  const packed = await packWork(src, join(dir, 'packed'));
  const path = join(dir, 'tree');
  const plan: Prepare = { kind: 'worktree', repo, worktree: { path, branch: 'side', at: packed.head }, cwd: path };
  const before = () => [g(repo, 'for-each-ref'), g(repo, 'worktree', 'list'), g(repo, 'status', '--porcelain')].join('\n');
  return { dir, src, repo, path, packed, plan, before, open: () => openWork(path, join(dir, 'opened'), packed, packed.commits?.path ?? null, packed.work?.path ?? null) };
}
async function placed(b: Awaited<ReturnType<typeof bed>>): Promise<Made> {
  const made = await make(b.plan, async () => true);
  await placeWork(b.path, await b.open(), async (work) => void (made.work = work));
  return made;
}

test('a checkout with the work in it, and nothing else, is taken back whole', async () => {
  const b = await bed();
  const was = b.before();
  const made = await placed(b);
  assert.equal(readFileSync(join(b.path, 'a'), 'utf8'), 'and more\n');
  assert.ok(!readdirSync(b.path).some((f) => f.startsWith('.ah-work')));
  assert.deepEqual(await unmake(made), []);
  assert.ok(!existsSync(b.path));
  assert.equal(b.before(), was);
});

test('once anything there is somebody’s it stays, all of it', async () => {
  const theirs: Array<[string, (b: Awaited<ReturnType<typeof bed>>) => void]> = [
    ['a file of the work, edited', (b) => writeFileSync(join(b.path, 'new', 'run'), 'x\nmine\n')],
    ['a file of the work, made executable', (b) => chmodSync(join(b.path, 'a'), 0o755)],
    ['its link, led elsewhere', (b) => (rmSync(join(b.path, 'link')), symlinkSync('here', join(b.path, 'link')))],
    ['a new file beside it', (b) => writeFileSync(join(b.path, 'new', 'mine'), '1\n')],
    ['a file that was committed, edited', (b) => writeFileSync(join(b.path, '.gitignore'), 'build\nmore\n')],
    ['the deleted file, there again as another', (b) => writeFileSync(join(b.path, 'gone'), 'mine\n')],
    ['a file git ignores', (b) => writeFileSync(join(b.path, 'build', 'out'), 'o\n')],
    ['a commit', (b) => (g(b.path, 'commit', '-qm', 'mine'), undefined)],
  ];
  await Promise.all(
    theirs.map(async ([what, touch]) => {
      const b = await bed();
      const made = await placed(b);
      touch(b);
      assert.deepEqual(await unmake(made), [b.path], what);
      assert.equal(readFileSync(join(b.path, 'a'), 'utf8'), 'and more\n', what);
    }),
  );
});

test('killed while it puts the work there, whenever that is: what a restart finds takes all of it back', async () => {
  const one = async (after: number) => {
    const b = await bed(150);
    const was = b.before();
    const note = join(b.dir, 'made.json');
    const child = spawn(process.execPath, ['--input-type=module', '-e', `
      const [{ make }, { openWork, placeWork }, { writeFileSync }] = await Promise.all([import(${JSON.stringify(join(import.meta.dirname, 'prepare.ts'))}), import(${JSON.stringify(join(import.meta.dirname, 'unpack.ts'))}), import('node:fs')]);
      const b = JSON.parse(process.argv[1]);
      const say = (m) => writeFileSync(b.note, JSON.stringify(m));
      const made = await make(b.plan, async () => true, async (m) => say(m));
      const o = await openWork(b.path, b.dir + '/opened', b.packed, b.packed.commits?.path ?? null, b.packed.work?.path ?? null);
      await placeWork(b.path, o, async (work) => { made.work = work; say(made); });
      console.log('done');`, JSON.stringify({ ...b, note })], { stdio: ['ignore', 'pipe', 'inherit'] });
    let done = false;
    child.stdout.on('data', () => (done = true));
    const exit = once(child, 'exit');
    const count = () => (existsSync(join(b.path, 'new')) ? readdirSync(join(b.path, 'new')).length : existsSync(b.path) && readdirSync(b.path).some((f) => f.startsWith('.ah-work')) ? 0 : -1);
    while (child.exitCode === null && count() < after) await new Promise((r) => setTimeout(r, 1));
    child.kill('SIGKILL');
    await exit;
    assert.ok(!done, 'it was cut off');
    assert.deepEqual(await unmake(JSON.parse(readFileSync(note, 'utf8')) as Made), [], `cut off after ${after} files`);
    assert.ok(!existsSync(b.path));
    assert.equal(b.before(), was);
  };
  for (const set of [[0, 1, 5], [40, 90, 120]]) await Promise.all(set.map(one));
});
