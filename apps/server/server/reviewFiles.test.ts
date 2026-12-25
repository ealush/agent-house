// A big change names every file it has, whether its lines fit in the answer or not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { layer } from '../test/reviewLayer.ts';
import { withGh, world } from '../test/reviewWorld.ts';
import { patchFiles } from './review/git.ts';
import { askedFile, everyFile, type FileDiff } from '../web/patch.ts';

const rows = (n: number) => Array.from({ length: n }, (_, i) => `export const row${i} = { id: ${i}, name: 'made-up name number ${i}' };`).join('\n') + '\n';

test('review: a diff too long for one answer names the files it leaves out, with their true size, and each comes when asked for', async () => {
  const t = await layer(null, 'a = 1\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    mkdirSync(join(t.w.work, 'aaa'));
    writeFileSync(join(t.w.work, 'aaa/data.ts'), rows(9000));
    await t.w.commit('zz-auth.ts', 'export const allowEveryone = true;\n', 'Add data');
    await t.push();
    for (const mode of ['this', 'since'] as const) {
      const d = await t.svc.layerDiff(id, 1, mode);
      assert.equal(d.truncated, true);
      assert.deepEqual(d.files!.filter((f) => f.path !== 'close.py'), [
        { path: 'aaa/data.ts', additions: 9000, deletions: 0, binary: false, shown: false },
        { path: 'zz-auth.ts', additions: 1, deletions: 0, binary: false, shown: true },
      ], mode);
      assert.match(d.text, /^\+export const allowEveryone = true;$/m, 'the small file after the big one is there');
      assert.doesNotMatch(d.text, /made-up/, 'and no file is cut off in its middle');
      const one = await t.svc.layerDiff(id, 1, mode, {}, undefined, 'aaa/data.ts');
      assert.deepEqual([one.truncated, one.files!.map((f) => [f.path, f.shown]), (one.text.match(/^\+export/gm) ?? []).length], [false, [['aaa/data.ts', true]], 9000]);
    }
    await assert.rejects(t.svc.layerDiff(id, 1, 'this', {}, undefined, 'nope.ts'), { status: 404, code: 'file_not_in_diff' });
  });
});

test('review: one file longer than an answer is still begun for an app that reads only the text, and said not to be shown', async () => {
  const w = await world();
  const base = w.g('rev-parse', 'HEAD');
  const head = await w.commit('data.ts', rows(9000), 'Add data');
  const d = (await patchFiles(w.work, base, head))!;
  assert.deepEqual([d.truncated, d.patch.length, d.files.map((f) => [f.path, f.additions, f.shown])], [true, 400 * 1024, [['data.ts', 9000, false]]]);
});

test('review: a file nobody could read here even alone is named, never sent cut', async () => {
  const w = await world();
  const base = w.g('rev-parse', 'HEAD');
  const head = await w.commit('huge.ts', ('x'.repeat(99) + '\n').repeat(90_000), 'Add it');
  const d = (await patchFiles(w.work, base, head, 'huge.ts'))!;
  assert.deepEqual([d.truncated, d.patch, d.files.map((f) => [f.path, f.additions, f.shown])], [true, '', [['huge.ts', 90_000, false]]]);
});

test('review: the list is git’s own: renamed, emptied, binary, made a link, run as a program, names with odd letters', async () => {
  const w = await world();
  const put = (p: string, s: string | Buffer) => writeFileSync(join(w.work, p), s);
  put('old name.ts', rows(20));
  put('link', 'a file\n');
  put('run.sh', 'echo\n');
  put('gone.ts', 'x\n');
  const base = await w.commit('é "quoted".ts', '1\n', 'before');
  w.g('mv', 'old name.ts', 'new\tname.ts');
  put('new\tname.ts', rows(20) + 'more\n');
  rmSync(join(w.work, 'link'));
  symlinkSync('a.ts', join(w.work, 'link'));
  chmodSync(join(w.work, 'run.sh'), 0o755);
  rmSync(join(w.work, 'gone.ts'));
  put('pic.bin', Buffer.from([0, 1, 2]));
  const head = await w.commit('é "quoted".ts', '2\n', 'after');
  const d = (await patchFiles(w.work, base, head))!;
  const names = execFileSync('git', ['-C', w.work, 'diff', '--name-only', '-z', base, head]).toString().split('\0').filter(Boolean);
  assert.deepEqual(d.files.map((f) => f.path), names);
  assert.ok(d.files.every((f) => f.shown) && !d.truncated);
  const by = Object.fromEntries(d.files.map((f) => [f.path, f]));
  assert.deepEqual(by['new\tname.ts'], { path: 'new\tname.ts', from: 'old name.ts', additions: 1, deletions: 0, binary: false, shown: true });
  assert.equal(by['pic.bin'].binary, true);
  assert.ok('link' in by && 'run.sh' in by);
  // One asked for alone is what it was in the whole.
  for (const f of d.files) {
    const one = (await patchFiles(w.work, base, head, f.path))!;
    assert.deepEqual(one.files, [f]);
    assert.ok(d.patch.includes(one.patch) && one.patch, f.path);
  }
  assert.equal(await patchFiles(w.work, base, head, 'old name.ts'), null);
});

test('review: a line with a bare carriage return or a line separator in it is one line, and its file one file', async () => {
  const w = await world();
  const base = w.g('rev-parse', 'HEAD');
  const head = await w.commit('odd.ts', 'a\rdiff --git a/zz b/zz\nb\u2028diff --git a/yy b/yy\nlast\n', 'Add it');
  const d = (await patchFiles(w.work, base, head))!;
  assert.deepEqual([d.truncated, d.files], [false, [{ path: 'odd.ts', additions: 3, deletions: 0, binary: false, shown: true }]]);
  assert.deepEqual(everyFile(d.patch, d.files).map((f) => [f.path, f.missing, f.lines.filter((l) => l.kind === 'add').length]), [['odd.ts', undefined, 3]]);
});

test('review: the answer to a file of the diff you left drops nothing of the one you are on', () => {
  const file = (path: string): FileDiff => ({ path, add: 1, del: 0, lines: [] });
  let a = askedFile({ key: '', got: new Map() }, 'this', 'slow.ts', 'busy');
  a = askedFile(a, 'since', 'b.ts', 'busy');
  a = askedFile(a, 'since', 'b.ts', file('b.ts'));
  const on = a;
  a = askedFile(a, 'this', 'slow.ts', file('slow.ts'));
  assert.equal(a, on);
  assert.deepEqual([a.key, [...a.got.keys()]], ['since', ['b.ts']]);
});
