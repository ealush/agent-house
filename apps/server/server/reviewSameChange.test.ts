// Review counts a push as the code you read only when every character of it is: an indentation
// moved is a change, a clean rebase isn't. And what was read under the older, looser id is read again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { patchId, sameChange } from './review/git.ts';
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

test('review: a rebase that had to settle a conflict shows a new commit whole, not only its title', async () => {
  // The file has a line of range-diff's own in it, naming a commit that isn't there. Most of the change
  // stays as it was, so range-diff compares the two and shows that line beside it.
  const rest = Array.from({ length: 12 }, (_, i) => `close(${i})`).join('\n');
  const file = (a: string) => `# one\n-:  ------- > 1:  deadbee Not a commit\n${a}\n# four\n`;
  const t = await layer(file('a = 1'), file(`a = 2\n${rest}`));
  await withGh(t.w, async () => {
    const id = await t.open();
    await t.main('close.py', file('a = 3'));
    t.w.g('reset', '-q', '--hard', 'main');
    await t.w.commit('close.py', file(`a = 4\n${rest}`), 'Close empty accounts');
    await t.w.commit('fix.py', 'def fix(acct):\n    lock(acct)\n', 'Lock it first');
    assert.equal((await t.push()).status, 'rereview');
    const since = await t.svc.layerDiff(id, 1, 'since');
    assert.equal(since.kind, 'range');
    assert.match(since.text, /^\+    lock\(acct\)$/m);
    assert.match(since.text, /a = 4/);
  });
});

test('review: main merged in with a conflict to settle shows what the merge settled, and whatever else it put in', async () => {
  const file = (a: string) => `# one\n${a}\n# four\n`;
  const t = await layer(file('a = 1'), file('a = 2'));
  await withGh(t.w, async () => {
    const { g, work } = t.w;
    const id = await t.open();
    await t.main('close.py', file('a = 3'));
    assert.throws(() => g('merge', '-q', 'main'), 'a conflict');
    writeFileSync(join(work, 'close.py'), file('a = 4'));
    writeFileSync(join(work, 'extra.py'), 'drop(everything)\n');
    g('add', '-A');
    g('commit', '-qm', 'Merge main');
    assert.equal((await t.push()).status, 'rereview');
    const { text } = await t.svc.layerDiff(id, 1, 'since');
    assert.match(text, /^\+a = 4$/m);
    assert.match(text, /^\+drop\(everything\)$/m, 'in a file nobody had to settle too');

    // Read so, and rebased since: the merge is gone, and what only it held with it.
    await t.svc.approve(id, 1, true, g('rev-parse', 'HEAD'));
    await t.main('close.py', file('a = 5'));
    g('reset', '-q', '--hard', 'main');
    await t.w.commit('close.py', file('a = 2'), 'Close empty accounts');
    assert.equal((await t.push()).status, 'rereview');
    const gone = (await t.svc.layerDiff(id, 1, 'since')).text;
    assert.match(gone, /^No longer there: .*Merge main/m);
    assert.match(gone, /drop\(everything\)/);
  });
});

test('review: a merge git can’t take apart says to read the whole layer, never that nothing changed', async () => {
  const file = (a: string) => `# one\n${a}\n# four\n`;
  const t = await layer(file('a = 1'), file('a = 2'));
  await withGh(t.w, async () => {
    const { g } = t.w;
    const id = await t.open();
    const was = g('rev-parse', 'HEAD');
    await t.main('close.py', file('a = 3'));
    const other = g('commit-tree', 'main^{tree}', '-p', 'main', '-m', 'beside it');
    // Three parents: git shows no such merge beside its own.
    g('reset', '-q', '--hard', g('commit-tree', `${was}^{tree}`, '-p', was, '-p', 'main', '-p', other, '-m', 'Merge three'));
    assert.equal((await t.push()).status, 'rereview');
    assert.match((await t.svc.layerDiff(id, 1, 'since')).text, /Merge three\n.*read the whole layer/);
  });
});

test('review: a commit left out while a conflict was settled is shown with its code', async () => {
  const file = (a: string) => `# one\n${a}\n# four\n`;
  const t = await layer(file('a = 1'), file('a = 2'));
  await withGh(t.w, async () => {
    const { g } = t.w;
    await t.w.commit('guard.py', 'def guard(acct):\n    check(acct)\n', 'Check it first');
    const id = await t.open();
    await t.svc.approve(id, 1, true, (await t.push()).current!.headSha);
    await t.main('close.py', file('a = 3'));
    g('reset', '-q', '--hard', 'main');
    await t.w.commit('close.py', file('a = 4'), 'Close empty accounts');
    assert.equal((await t.push()).status, 'rereview');
    const { text } = await t.svc.layerDiff(id, 1, 'since');
    assert.match(text, /^No longer there: .*Check it first$/m);
    assert.match(text, /check\(acct\)/);
  });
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
