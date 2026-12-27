// Review counts a push as the code you read only when every character of it is: an indentation
// moved is a change, a clean rebase isn't. And what was read under the older, looser id is read again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { patchId, sameChange, sinceReview } from './review/git.ts';
import { layer } from '../test/reviewLayer.ts';
import { withGh, world } from '../test/reviewWorld.ts';

const close = (indent: string) => `def close(acct):\n    if acct.empty:\n        log(acct)\n${indent}delete(acct)\n    return acct\n`;
const twin = (name: string, line = '') => `def ${name}(acct):\n    log(acct)\n    note(acct)\n    ready(acct)\n${line}    store(acct)\n    send(acct)\n    done(acct)\n\n`;

test('review: a push that only moves the indentation is a change nobody read', async () => {
  const t = await layer(null, close('        '));
  await withGh(t.w, async () => {
    const id = await t.open();
    await t.w.commit('close.py', close('    '), 'Tidy indentation');
    const l = await t.push();
    assert.equal(l.samePatch, false);
    assert.equal(l.status, 'rereview');
    assert.equal(l.gates.find((g) => g.key === 'reviewed')!.ok, false);
    assert.match((await t.svc.layerDiff(id, 1, 'since')).text, /^-        delete\(acct\)\n\+    delete\(acct\)$/m, 'and what changed is shown');
    await assert.rejects(t.svc.merge(id, 1), /Reviewed revision is current/);
  });
});

test('review: spaces at the end of a line, a tab for spaces and a line ending are changes too', async () => {
  for (const [what, text] of Object.entries({ 'a trailing space': 'a = 1 \n', 'a tab': 'a =\t1\n', 'CRLF': 'a = 1\r\n', 'no last newline': 'a = 1' })) {
    const t = await layer(null, 'a = 1\n');
    await withGh(t.w, async () => {
      await t.open();
      await t.w.commit('close.py', text, what);
      assert.equal((await t.push()).status, 'rereview', what);
    });
  }
});

test('review: a clean rebase keeps the review, its lines moved down by what main put above them', async () => {
  const before = twin('one') + twin('two');
  const t = await layer(before, twin('one', '    check(acct)\n') + twin('two'));
  await withGh(t.w, async () => {
    const id = await t.open();
    const was = (await t.at()).current!;
    for (const [path, body] of [['other.txt', 'new\n'], ['close.py', `# one\n# two\n# three\n\n${before}`]] as const) {
      await t.main(path, body);
      t.w.g('rebase', '-q', 'main');
      const l = await t.push();
      assert.notEqual(l.current!.headSha, was.headSha);
      assert.deepEqual([l.status, l.samePatch, l.rebased], ['approved', true, true], `main changed ${path}`);
    }
    assert.match((await t.svc.layerDiff(id, 1, 'this')).text, /^@@ -[^1]/m, 'its lines did move');
  });
});

test('review: the same lines put in another place are a change, though no line of the patch reads differently', async () => {
  // `git range-diff` tells the place only by the function it's in, and in a file without any not at all.
  for (const [rebased, lines, shown] of [[false, twin, /^\+    check\(acct\)$/m], [true, twin, /^\+    check\(acct\)$/m], [true, (n: string, l = '') => twin(n, l).replace(/^def /gm, '  - '), /^\+    check\(acct\)$/m]] as const) {
    const before = lines('one') + lines('two');
    const t = await layer(before, lines('one', '    check(acct)\n') + lines('two'));
    await withGh(t.w, async () => {
      const id = await t.open();
      if (rebased) {
        await t.main('close.py', `# new\n\n${before}`);
        t.w.g('reset', '-q', '--hard', 'main');
      }
      await t.w.commit('close.py', (rebased ? '# new\n\n' : '') + lines('one') + lines('two', '    check(acct)\n'), 'Close empty accounts');
      const l = await t.push();
      assert.equal(l.status, 'rereview', rebased ? 'rebased' : 'on the same base');
      assert.match((await t.svc.layerDiff(id, 1, 'since')).text, shown, 'and what changed is shown');
    });
  }
});

test('review: a rebase that brings a fix shows the fix, and nothing of what main changed', async () => {
  const before = twin('one') + twin('two');
  const t = await layer(before, twin('one', '    check(acct)\n') + twin('two'));
  await withGh(t.w, async () => {
    const id = await t.open();
    await t.main('close.py', `# new\n\n${before}`);
    t.w.g('rebase', '-q', 'main');
    await t.w.commit('fix.py', 'def fix(acct):\n    lock(acct)\n', 'Lock it first');
    assert.equal((await t.push()).status, 'rereview');
    const since = await t.svc.layerDiff(id, 1, 'since');
    assert.deepEqual([since.kind, since.files?.map((f) => f.path)], ['patch', ['fix.py']]);
    assert.match(since.text, /^\+    lock\(acct\)$/m);
    assert.doesNotMatch(since.text, /# new|check\(acct\)/, 'main’s lines, and those already read, aren’t new');
    assert.match((await t.svc.layerDiff(id, 1, 'since', {}, undefined, 'fix.py')).text, /lock\(acct\)/, 'the file on its own too');
    await assert.rejects(t.svc.layerDiff(id, 1, 'since', {}, undefined, 'close.py'), /isn't in this diff/);
  });
});

test('review: a rebase that had to settle a conflict shows what settled it, and a new commit whole', async () => {
  const file = (a: string) => `# one\n${a}\n# four\n`;
  const t = await layer(file('a = 1'), file('a = 2'));
  await withGh(t.w, async () => {
    const id = await t.open();
    await t.main('close.py', file('a = 3'));
    t.w.g('reset', '-q', '--hard', 'main');
    await t.w.commit('close.py', file('a = 4'), 'Close empty accounts');
    await t.w.commit('fix.py', 'def fix(acct):\n    lock(acct)\n', 'Lock it first');
    assert.equal((await t.push()).status, 'rereview');
    const since = await t.svc.layerDiff(id, 1, 'since');
    assert.deepEqual([since.kind, since.files?.map((f) => f.path)], ['patch', ['close.py', 'fix.py']]);
    assert.match(since.text, /^\+    lock\(acct\)$/m);
    assert.match(since.text, /^\+a = 4$/m);
  });
});

/** Files as a commit leaves them; null: taken away. */
type Files = Record<string, string | null>;
const PICTURE = (n: number) => `\0picture ${n}`;
const block = (n: number, line = '') => Array.from({ length: n }, () => `open\n  read\n${line}  write\nclose\n`).join('');

/**
 * What "since your review" shows once main and the layer changed the same line of `a.py`: `read` is what else the
 * layer did, `main` what else main did, and `pushed` what the layer settled on, in commits of its own.
 */
async function settled(o: { before?: Files; read?: Files; main?: Files; pushed: Files[]; how?: 'rebase' | 'merge' }, only?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-settled-'));
  const g = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (message: string, files: Files, ...more: string[]) => {
    for (const [path, text] of Object.entries(files)) if (text === null) rmSync(join(dir, path)); else writeFileSync(join(dir, path), text);
    g('add', '-A');
    g('commit', '-q', '-m', message, ...more);
    return g('rev-parse', 'HEAD');
  };
  try {
    g('init', '-q', '-b', 'main');
    const base = commit('before', { 'a.py': '# one\na = 1\n# four\n', ...o.before });
    g('checkout', '-q', '-b', 'layer');
    commit('First', { 'a.py': '# one\na = 2\n# four\n' });
    const head = o.read ? commit('Second', o.read) : g('rev-parse', 'HEAD');
    g('checkout', '-q', 'main');
    const main = commit('main moves on', { 'a.py': '# one\na = 3\n# four\n', ...o.main });
    g('checkout', '-q', 'layer');
    g('reset', '-q', '--hard', 'main');
    o.pushed.forEach((files, i) => commit(['First', 'Second', 'Third'][i], { ...(i ? {} : { 'a.py': '# one\na = 4\n# four\n' }), ...files }));
    if (o.how === 'merge') g('reset', '-q', '--hard', g('commit-tree', 'HEAD^{tree}', '-p', head, '-p', 'main', '-m', 'Merge main'));
    const [from, to] = [{ base, head }, { base: main, head: g('rev-parse', 'HEAD') }];
    assert.equal(await sameChange(dir, from, to), false);
    return await sinceReview(dir, from, to, only);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('since the review: a conflict settled in a rebase or a merge is shown beside the conflict, with what came and what was left out', async () => {
  for (const how of ['rebase', 'merge'] as const) {
    const o: Parameters<typeof settled>[0] = { how, read: { 'guard.py': 'check(acct)\n' }, main: { 'main.py': 'trunk()\n' }, pushed: [{}, { 'fix.py': 'lock(acct)\n' }] };
    const { kind, text, files } = (await settled(o))!;
    assert.deepEqual([kind, files!.map((f) => f.path)], ['patch', ['a.py', 'fix.py', 'guard.py']], how);
    assert.match(text, /^-<<<<<<< the new base\n-a = 3\n-=======\n-a = 2\n->>>>>>> what you reviewed\n\+a = 4$/m);
    assert.match(text, /^\+lock\(acct\)$/m);
    assert.match(text, /^-check\(acct\)$/m);
    assert.doesNotMatch(text, /trunk/, 'nothing of what main changed');
    assert.match((await settled(o, 'a.py'))!.text, /^\+a = 4$/m, 'a file on its own');
    assert.equal(await settled(o, 'main.py'), null);
  }
});

test('since the review: what the text of a patch can’t tell is shown too, once there was a conflict', async () => {
  const pic = (n: number) => ({ 'pic.png': PICTURE(n) });
  const lock = (text: string) => ({ 'a.lock': text });
  const old = (text: string | null) => ({ 'old.py': text });
  for (const [what, o, path, shown] of [
    ['a picture changed since', { read: pic(1), pushed: [{}, pic(2)] }, 'pic.png', /^Binary files/m],
    ['a file marked -diff', { before: { '.gitattributes': '*.lock -diff\n', ...lock('one\n') }, read: lock('two\n'), pushed: [{}, lock('three\n')] }, 'a.lock', /^Binary files/m],
    ['a line in another of two blocks alike', { before: { 'b.txt': block(4) }, read: { 'b.txt': block(1) + block(1, '  check\n') + block(2) }, pushed: [{}, { 'b.txt': block(2) + block(1, '  check\n') + block(1) }] }, 'b.txt', /^\+\+\+ b\/b\.txt\n@@ /m],
    // Settled just as git left the file: nothing differs from that.
    ['both changed the picture, main’s was kept', { before: pic(0), read: pic(1), main: pic(2), pushed: [{}] }, 'pic.png', /^Binary files/m],
    ['the layer took a file away, main’s change kept it', { before: old('old()\n'), read: old(null), main: old('old()\nnewer()\n'), pushed: [{}] }, 'old.py', /^\+newer\(\)$/m],
    ['main took a file away, the layer kept it', { before: old('old()\n'), read: old('old()\nnewer()\n'), main: old(null), pushed: [{}, old('old()\nnewer()\n')] }, 'old.py', /^\+newer\(\)$/m],
  ] as Array<[string, Parameters<typeof settled>[0], string, RegExp]>) {
    const { text, files } = (await settled(o))!;
    assert.deepEqual(files!.map((f) => f.path), ['a.py', path].sort(), what);
    assert.match(text, shown, what);
    assert.match((await settled(o, path))!.text, shown, `${what}, on its own`);
  }
});

test('since the review, with a git that can’t carry a change over (before 2.38): each commit not the same to the byte is shown whole, and a merge says to read the layer', async () => {
  const older = mkdtempSync(join(tmpdir(), 'ah-older-git-'));
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(older, 'git'), `#!/bin/sh\nfor a in "$@"; do [ "$a" = --write-tree ] && { echo "usage: git merge-tree" >&2; exit 129; }; done\nexec ${real} "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${older}:${path}`;
  try {
    const guard = { 'guard.py': 'check(acct)\n' };
    // A line of range-diff's own in a file: it names a commit that isn't there.
    const odd = { 'odd.txt': '-:  ------- > 9:  deadbee Not a commit\n' };
    const picture = (await settled({ read: { ...guard, ...odd, 'pic.png': PICTURE(1) }, pushed: [{}, { ...guard, ...odd, 'pic.png': PICTURE(2) }] }))!;
    assert.equal(picture.kind, 'range');
    assert.match(picture.text, /^2: .* = 2: .* Second$/m, 'which git takes for the same');
    assert.match(picture.text, /^commit \w+ Second\n[^]*^Binary files .*pic\.png/m);
    assert.match(picture.text, /^\+a = 4$/m);
    const same = (await settled({ read: guard, pushed: [{}, guard] }))!;
    assert.doesNotMatch(same.text, /^commit \w+ Second$/m, 'the same to the byte');
    const gone = (await settled({ read: guard, pushed: [{}] }))!;
    assert.match(gone.text, /^No longer there: commit \w+ Second\n[^]*^\+check\(acct\)$/m);
    const merged = (await settled({ how: 'merge', pushed: [{}] }))!;
    assert.match(merged.text, /^commit \w+ Merge main\n.*read the whole layer/m);
  } finally {
    process.env.PATH = path;
    rmSync(older, { recursive: true });
  }
});

test('review: a briefing is for the code it was written about, not for the same code indented another way', async () => {
  const t = await layer(null, close('        '));
  await withGh(t.w, async () => {
    await t.open();
    await t.db.reviewRevision.updateMany({ data: { summary: 'Deletes only empty accounts.', summaryAt: 1 } });
    await t.main('other.txt', 'new\n');
    t.w.g('rebase', '-q', 'main');
    assert.equal((await t.push()).current!.summary, 'Deletes only empty accounts.', 'a clean rebase keeps it');
    await t.w.commit('close.py', close('    '), 'Tidy indentation');
    assert.equal((await t.push()).current!.summary, null);
  });
});

test('review: a restack keeps the review once the layer under it was squashed, unless it changed on the way', async () => {
  const { g, work, commit } = await world();
  g('checkout', '-q', '-b', 'under');
  await commit('close.py', twin('one'), 'one');
  const base = await commit('close.py', twin('one') + twin('two'), 'two');
  g('checkout', '-q', '-b', 'layer');
  const head = await commit('close.py', twin('one') + twin('two', '    check(acct)\n'), 'check');
  g('checkout', '-q', 'main');
  await commit('other.txt', 'new\n', 'main moves on');
  g('merge', '-q', '--squash', 'under');
  g('commit', '-qm', 'one and two, squashed');
  const main = g('rev-parse', 'HEAD');
  g('checkout', '-q', 'layer');
  g('rebase', '-q', '--onto', 'main', 'under');
  const restacked = g('rev-parse', 'HEAD');
  assert.equal(await sameChange(work, { base, head }, { base: main, head: restacked }), true);
  g('checkout', '-q', '--detach', 'main');
  const other = await commit('close.py', twin('one') + twin('two', '   check(acct)\n'), 'check');
  assert.equal(await sameChange(work, { base, head }, { base: main, head: other }), false);
  assert.equal(g('status', '--porcelain'), '', 'and nothing is checked out for it');
});

test("review: a patch git couldn't read is an error, never an empty patch like any other", async () => {
  const t = await layer(null, 'a = 1\n');
  await assert.rejects(patchId(t.w.local, 'a'.repeat(40), 'b'.repeat(40)));
});

/** The id an older ah stored: `git patch-id --stable`, which reads past whitespace. */
const looseId = (root: string, base: string, head: string) =>
  execFileSync('git', ['-C', root, 'patch-id', '--stable'], { input: execFileSync('git', ['-C', root, 'diff', '--full-index', `${base}..${head}`]) }).toString().split(' ')[0];

/** A review as an older ah left it: reviewed, then a push it took for the same code. */
async function leftByOlder(push: (t: Awaited<ReturnType<typeof layer>>) => Promise<void>) {
  const t = await layer(null, close('        '));
  const loosen = async () => {
    for (const r of await t.db.reviewRevision.findMany()) await t.db.reviewRevision.update({ where: { id: r.id }, data: { patchId: looseId(t.w.local, r.baseSha, r.headSha) } });
    const ids = new Set((await t.db.reviewRevision.findMany()).map((r) => r.patchId));
    assert.equal(ids.size, 1, 'one id for both, as it was');
  };
  return { t, loosen, push: () => push(t) };
}

test('review: what an older ah counted as reviewed is read again: indentation comes back, a clean rebase stays', async () => {
  for (const [status, change] of [
    ['rereview', async (t) => void (await t.w.commit('close.py', close('    '), 'Tidy indentation'))],
    ['approved', async (t) => { await t.main('other.txt', 'new\n'); t.w.g('rebase', '-q', 'main'); }],
  ] as [string, (t: Awaited<ReturnType<typeof layer>>) => Promise<void>][]) {
    const o = await leftByOlder(change);
    await withGh(o.t.w, async () => {
      await o.t.open();
      await o.push();
      await o.t.push();
      await o.loosen();
      // Written about the reviewed revision, and copied to the later one, as the older id had it.
      const revs = await o.t.db.reviewRevision.findMany({ orderBy: { id: 'asc' } });
      for (const [i, r] of revs.entries()) await o.t.db.reviewRevision.update({ where: { id: r.id }, data: { createdAt: 100 + i * 100, summary: 'Deletes only empty accounts.', summaryAt: 150 } });
      const l = await o.t.at();
      assert.equal(l.status, status);
      assert.equal(l.current!.summary, status === 'approved' ? 'Deletes only empty accounts.' : null, 'nor does a briefing stay on code it was not written about');
      assert.equal((await o.t.push()).status, status, 'and after the next read of GitHub');
    });
  }
});

test('review: reviewed by an older ah and not pushed to since, it stays, and the next push is held to every character', async () => {
  const o = await leftByOlder(async () => {});
  await withGh(o.t.w, async () => {
    await o.t.open();
    await o.loosen();
    assert.equal((await o.t.at()).status, 'approved', 'the very commit you read');
    await o.loosen();
    await o.t.w.commit('close.py', close('    '), 'Tidy indentation');
    assert.equal((await o.t.push()).status, 'rereview');
  });
});

test("review: reviewed by an older ah and its commits gone, or its checkout, it's to be read again", async () => {
  for (const gone of ['commits', 'checkout']) {
    const o = await leftByOlder(async (t) => { await t.main('other.txt', 'new\n'); t.w.g('rebase', '-q', 'main'); });
    await withGh(o.t.w, async () => {
      await o.t.open();
      await o.push();
      const now = await o.t.push();
      assert.equal(now.status, 'approved');
      await o.loosen();
      const reviewed = await o.t.db.reviewLayer.findFirstOrThrow();
      if (gone === 'commits') await o.t.db.reviewRevision.update({ where: { id: reviewed.reviewedRevId! }, data: { headSha: 'd'.repeat(40) } });
      else await o.t.db.reviewStack.updateMany({ data: { repoRoot: join(o.t.w.parent, 'nowhere') } });
      const l = await o.t.at();
      assert.deepEqual([l.status, l.gates[0].ok], ['rereview', false], gone);
    });
  }
});

test('review: a changed commit is compared as changed, whatever its subject says', async () => {
  const lines = (last: string) => Array.from({ length: 20 }, (_, i) => `row${i}\n`).join('') + last;
  const t = await layer(null, lines('a = 2\n'));
  await withGh(t.w, async () => {
    const id = await t.open();
    t.w.g('commit', '-q', '--amend', '-m', 'a = 2');
    await t.svc.approve(id, 1, true, (await t.push()).headSha);
    await t.main('other.py', 'x\n');
    t.w.g('reset', '-q', '--hard', 'main');
    await t.w.commit('close.py', lines('a = 3\n'), 'a = 2');
    assert.equal((await t.push()).status, 'rereview');
    assert.match((await t.svc.layerDiff(id, 1, 'since')).text, /^-a = 2\n\+a = 3$/m);
  });
});
