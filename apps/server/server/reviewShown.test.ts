// What you say of a layer is about the commit you were shown: one pushed since is not reviewed by it,
// whichever button said so, and a client that names no commit reviews none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { layer } from '../test/reviewLayer.ts';
import { until } from '../test/helpers.ts';
import { putState, withGh, world } from '../test/reviewWorld.ts';
import { lineAt } from './review/git.ts';

type T = Awaited<ReturnType<typeof layer>>;
const code = (e: unknown) => ({ status: (e as { status: number }).status, code: (e as { code?: string }).code });
const refusal = (p: Promise<unknown>) => p.then(() => assert.fail('it was taken'), code);

/** Reviewed once, a finding sent, and the fix for it pushed: `fix` is the commit the page shows. */
async function fixed(t: T) {
  const id = await t.open();
  const f = await t.svc.addFinding(id, { by: 'device:Mac', ownerPr: 1, title: 'Name the unit', severity: 'should' });
  await t.svc.dispatch(id, 1, { by: 'device:Mac', targetUid: 'u-agent', findingIds: [f.id], text: 'Please fix' });
  await t.w.commit('close.py', 'LIMIT_PER_MINUTE = 100\n', 'Name the unit');
  const fix = (await t.push()).current!;
  return { id, f, shown: { head: fix.headSha, base: fix.baseSha } };
}
const unread = async (t: T) => {
  await t.w.commit('close.py', 'LIMIT_PER_MINUTE = 100\nADMIN_BYPASS = True\n', 'One more thing');
  return t.push();
};
const finding = async (t: T, id: string) => (await t.svc.findings(id)).map((f) => f.state);

test('review: Accept fixes is for the fix you were shown, never for a push since', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const { id, f, shown } = await fixed(t);
    const later = await unread(t);
    assert.deepEqual(await refusal(t.svc.acceptVerdict(id, 1, { [f.id]: 'addressed' }, shown)), { status: 409, code: 'layer_moved_on' });
    assert.deepEqual([(await t.at()).status, await finding(t, id)], ['rereview', ['sent']], 'nothing was settled or marked');
    await t.svc.acceptVerdict(id, 1, { [f.id]: 'addressed' }, { head: later.current!.headSha, base: later.current!.baseSha });
    assert.deepEqual([(await t.at()).status, await finding(t, id)], ['approved', ['addressed']]);
  });
});

test("review: Accept fixes from an app that names no commit settles the findings, and marks nothing reviewed", async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const { id, f } = await fixed(t);
    await unread(t);
    await t.svc.acceptVerdict(id, 1, { [f.id]: 'addressed' });
    const l = await t.at();
    assert.deepEqual([l.status, l.gates[0].ok, await finding(t, id)], ['rereview', false, ['addressed']]);
    await t.svc.approve(id, 1, true, l.current!.headSha);
    assert.equal((await t.at()).status, 'approved', 'Mark reviewed, which names one, still does');
  });
});

test('review: Mark reviewed says its own error for another commit, and for none', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    const was = (await t.at()).current!;
    await t.svc.approve(id, 1, false);
    await unread(t);
    assert.deepEqual(await refusal(t.svc.approve(id, 1, true, was.headSha)), { status: 409, code: 'layer_moved_on' });
    assert.deepEqual(await refusal(t.svc.approve(id, 1, true)), { status: 409, code: 'commit_not_named' });
    assert.equal((await t.at()).approved, false);
    await t.svc.approve(id, 1, false);
  });
});

test('review: an approval posted to GitHub names the commit too, and nothing is posted without one', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    await unread(t);
    // Someone else's pull request: your own can't be approved at all, and that is said first.
    putState(t.w.stateFile, { ...JSON.parse(readFileSync(t.w.stateFile, 'utf8')), viewer: 'someone' });
    assert.deepEqual(await refusal(t.svc.reviewOnGitHub(id, 1, { by: 'device:Mac', event: 'APPROVE', body: '', findingIds: [] })), { status: 409, code: 'commit_not_named' });
    assert.equal((await t.at()).status, 'rereview');
    assert.doesNotMatch(readFileSync(`${t.w.stateFile}.log`, 'utf8'), /pulls\/1\/reviews/);
  });
});

test('review: a comment for GitHub that names a commit never here is refused before it is posted, and its findings stay open', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    const f = await t.svc.addFinding(id, { by: 'device:Mac', ownerPr: 1, title: 'Name the unit' });
    const say = (head?: string) => t.svc.reviewOnGitHub(id, 1, { by: 'device:Mac', event: 'COMMENT', body: 'One thing.', findingIds: [f.id], ...(head ? { head } : {}) });
    const posts = () => (readFileSync(`${t.w.stateFile}.log`, 'utf8').match(/pulls\/1\/reviews/g) ?? []).length;
    const before = posts();
    assert.deepEqual(await refusal(say('b'.repeat(40))), { status: 404, code: 'revision_not_found' });
    assert.equal(posts(), before, 'nothing went out');
    assert.equal((await t.svc.findings(id)).find((x) => x.id === f.id)!.state, 'open');
    assert.equal((await say((await t.at()).current!.headSha)).github.posted, true);
    assert.ok(posts() > before);
    assert.equal((await t.svc.findings(id)).find((x) => x.id === f.id)!.state, 'sent', 'once');
  });
});

test('review: the same commit on another base is another change to read', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    const l = await t.at();
    assert.deepEqual(await refusal(t.svc.approve(id, 1, true, l.current!.headSha, 'a'.repeat(40))), { status: 409, code: 'layer_moved_on' });
    await t.svc.approve(id, 1, true, l.current!.headSha, l.current!.baseSha);
  });
});

test("review: words sent to the agent never mark a push you hadn't read as reviewed", async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    const was = (await t.at()).current!;
    await unread(t);
    await t.svc.dispatch(id, 1, { by: 'device:Mac', targetUid: 'u-agent', findingIds: [], text: 'The build fails' });
    assert.equal((await t.at()).gates[0].ok, false, 'naming no commit');
    // Sent from a page that still showed the commit before: what's compared next is from there.
    await t.svc.dispatch(id, 1, { by: 'device:Mac', targetUid: 'u-agent', findingIds: [], text: 'The build fails', shown: { head: was.headSha, base: was.baseSha } });
    assert.equal((await t.at()).reviewed!.headSha, was.headSha);
    assert.match((await t.svc.layerDiff(id, 1, 'since')).text, /^\+ADMIN_BYPASS = True$/m);
  });
});

test('review: words sent about the very commit you reviewed keep it reviewed', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    await t.svc.dispatch(id, 1, { by: 'device:Mac', targetUid: 'u-agent', findingIds: [], text: 'Thanks' });
    assert.equal((await t.at()).gates[0].ok, true);
  });
});

test('review: somebody else’s words about a layer, and its own reviewer’s, leave what you reviewed as it was', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    const was = (await t.at()).current!;
    const yours = async () => { const l = await t.at(); return [l.approved, l.reviewed!.headSha, l.gates[0].ok]; };
    const f = await t.svc.addFinding(id, { by: 'device:Mac', ownerPr: 1, title: 'Name the unit' });
    await t.svc.dispatch(id, 1, { by: 'device:Mac', targetUid: 'u-agent', findingIds: [f.id], text: 'Please fix' });
    const now = (await unread(t)).current!;
    const others = ['local', 'session:u-chief', 'token:script', 'unknown'];
    const shown = { head: now.headSha, base: now.baseSha };
    for (const by of others) {
      await t.svc.dispatch(id, 1, { by, targetUid: 'u-agent', findingIds: [], text: 'The build fails' });
      await t.svc.dispatch(id, 1, { by, targetUid: 'u-agent', findingIds: [], text: 'The build fails', shown });
      await t.svc.reviewOnGitHub(id, 1, { by, event: 'COMMENT', body: 'Looks fine', findingIds: [], head: now.headSha });
      assert.deepEqual(await yours(), [true, was.headSha, false], `${by}: reviewed by you as it was, and not at the push since`);
    }
    assert.match((await t.svc.layerDiff(id, 1, 'since')).text, /^\+ADMIN_BYPASS = True$/m, 'what you have not read is still told');
    // Its own reviewer: a finding it proposes, and what it makes of the fix.
    Object.assign((t.svc as unknown as { chat: object }).chat, { defaultId: async () => 'any', subscription: async () => ({}), converse: async () => JSON.stringify({ items: [{ id: f.id, verdict: 'addressed', evidence: 'close.py:1' }], unrequested: [], summary: 'Done' }) });
    await t.svc.addFinding(id, { by: 'reviewer', ownerPr: 1, title: 'Who may bypass?', state: 'proposed' });
    await t.svc.recheck(id, 1);
    assert.equal((await t.at()).current!.verdict?.summary, 'Done', 'it had its say');
    assert.deepEqual(await yours(), [true, was.headSha, false], 'the reviewer');
    // Reviewed at the newest: words about an older commit don't take that back either.
    await t.svc.approve(id, 1, true, now.headSha, now.baseSha);
    for (const by of others) await t.svc.dispatch(id, 1, { by, targetUid: 'u-agent', findingIds: [], text: 'And this', shown: { head: was.headSha, base: was.baseSha } });
    assert.deepEqual(await yours(), [true, now.headSha, true]);
  });
});

test('review: a fix for a layer you never reviewed comes back to be read whole, and marks nothing', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    const told: string[] = [];
    Object.assign((t.svc as unknown as { deps: object }).deps, { alert: (a: { title: string }) => void told.push(a.title) });
    const asked: string[] = [];
    Object.assign((t.svc as unknown as { chat: object }).chat, { defaultId: async () => 'any', subscription: async () => ({}), converse: async (_: unknown, m: { content: string }[]) => (asked.push(JSON.stringify(m)), JSON.stringify({ items: [{ id: f.id, verdict: 'addressed', evidence: 'close.py:1' }], unrequested: [], summary: 'Done' })) });
    await t.db.reviewLayer.updateMany({ where: { stackId: id }, data: { approved: false, reviewedRevId: null } });
    const f = await t.svc.addFinding(id, { by: 'session:u-chief', ownerPr: 1, title: 'Name the unit' });
    await t.svc.dispatch(id, 1, { by: 'session:u-chief', targetUid: 'u-agent', findingIds: [f.id], text: 'Please fix' });
    assert.equal((await t.at()).reviewed, null, 'words sent are no review');
    await t.w.commit('close.py', 'LIMIT_PER_MINUTE = 100\n', 'Name the unit');
    const back = await t.push();
    const now = back.current!;
    const gate = async () => { const l = await t.at(); return [l.status, l.approved, l.reviewed, l.gates[0].ok, l.gates[0].detail]; };
    const shut = [false, null, false, 'Not marked reviewed yet'];
    assert.deepEqual(await gate(), ['rereview', ...shut]);
    const alert = t.svc.state().alerts[0];
    assert.deepEqual([alert.kind, alert.firstReview, told], ['rereview', true, ['#1 updated: ready to review']]);
    // Its reviewer still reads the fix against what was sent, and says since when.
    await until(async () => !!(await t.at()).current!.verdict, 10_000, 'the re-check');
    assert.match(asked[0], /What changed since they were sent/);
    assert.match(asked[0], /-LIMIT = 100.*\+LIMIT_PER_MINUTE = 100/);
    // Nothing merges it, named or not, and taking the fix settles what was sent and no more.
    const heads = { 1: now.headSha };
    await assert.rejects(t.svc.merge(id, 1, { head: now.headSha } as never));
    await assert.rejects(t.svc.mergeStack(id, { markReviewed: false, upTo: 1, heads }));
    await t.svc.acceptVerdict(id, 1, {}, { head: now.headSha, base: now.baseSha });
    assert.deepEqual(await finding(t, id), ['addressed']);
    assert.deepEqual(await gate(), ['unreviewed', ...shut]);
    await assert.rejects(t.svc.merge(id, 1, { head: now.headSha } as never));
    assert.equal(JSON.parse(readFileSync(t.w.stateFile, 'utf8')).prs[0].state, 'OPEN');
    // Only your mark.
    await t.svc.approve(id, 1, true, now.headSha, now.baseSha);
    assert.deepEqual([(await t.at()).status, (await t.at()).gates[0].ok], ['approved', true]);
  });
});

test('review: once you have reviewed a layer, its fix is said to be since your review', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    const was = (await t.at()).current!;
    await t.svc.dispatch(id, 1, { by: 'session:u-chief', targetUid: 'u-agent', findingIds: [], text: 'Name the unit' });
    await t.w.commit('close.py', 'LIMIT_PER_MINUTE = 100\n', 'Name the unit');
    const l = await t.push();
    assert.deepEqual([l.status, l.reviewed!.headSha, l.gates[0].ok, l.gates[0].detail], ['rereview', was.headSha, false, 'Changed since your review']);
    assert.equal('firstReview' in t.svc.state().alerts[0], false);
  });
});

test('review: a page can go on reading the commit it opened, and see what was pushed after it', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    const was = (await t.at()).current!;
    const shown = { head: was.headSha, base: was.baseSha };
    const now = (await unread(t)).current!;
    const read = await t.svc.layerDiff(id, 1, 'this', shown);
    assert.equal(read.to, was.headSha);
    assert.match(read.text, /^\+LIMIT = 100$/m);
    const pushed = await t.svc.layerDiff(id, 1, 'push', {}, was.id);
    assert.deepEqual([pushed.from, pushed.to], [was.headSha, now.headSha]);
    assert.match(pushed.text, /^-LIMIT = 100$[^]*^\+ADMIN_BYPASS = True$/m);
    assert.deepEqual(await refusal(t.svc.layerDiff(id, 1, 'this', { head: 'a'.repeat(40) })), { status: 404, code: 'revision_not_found' });
    assert.equal((await t.svc.layerDiff(id, 1, 'push', shown, was.id)).text, '', 'nothing, up to the one it opened');
    assert.deepEqual(await refusal(t.svc.layerDiff(id, 1, 'push', {}, 999)), { status: 404, code: 'revision_not_found' });
  });
});

/** What the stand-in GitHub was posted: the newest review's body, and its comments by place. */
const posted = (t: Awaited<ReturnType<typeof layer>>) => {
  const r = JSON.parse(readFileSync(t.w.stateFile, 'utf8')).reviews.at(-1);
  return { body: r.body as string, at: (r.comments ?? []).map((c: { path: string; line: number; start_line?: number }) => [c.path, c.start_line ?? c.line, c.line]) };
};
const ten = (tenth = 'line 10', above = '') => above + Array.from({ length: 12 }, (_, i) => (i === 9 ? tenth : `line ${i + 1}`)).join('\n') + '\n';

test('review: a comment on a line stays with the commit it was written on: stored, posted and sent', async () => {
  const t = await layer(null, ten());
  await withGh(t.w, async () => {
    const id = await t.open();
    const read = (await t.at()).current!;
    const shown = { head: read.headSha, base: read.baseSha };
    await t.w.commit('close.py', ten('line 10', 'import os\n'), 'a line above');
    const now = (await t.push()).current!;
    const f = await t.svc.addFinding(id, { by: 'device:Mac', ownerPr: 1, title: 'Why ten?', path: 'close.py', lineStart: 10, shown });
    assert.equal(f.head, read.headSha);
    assert.equal((await t.svc.findings(id))[0].head, read.headSha);
    const old = new RegExp(`close\\.py:10 at ${read.headSha.slice(0, 7)}`);
    const { dispatch, finding } = await t.svc.dispatch(id, 1, { by: 'device:Mac', findingIds: [f.id], targetUid: 'u-agent', shown, comment: { title: 'And here', path: 'close.py', lineStart: 11 }, postToGitHub: true });
    assert.equal(finding!.head, read.headSha);
    assert.match(dispatch.text, old);
    assert.match(dispatch.text, new RegExp(`at ${read.headSha.slice(0, 8)} \\(${now.headSha.slice(0, 8)} was pushed since\\)`));
    assert.deepEqual(posted(t).at, [], 'line 10 of the new code is another line');
    assert.match(posted(t).body, new RegExp(`Why ten\\?\\*\\* \\(\`close\\.py:10\` at ${read.headSha.slice(0, 7)}\\)`));
    // The words' draft for a page says the same.
    assert.match(await t.svc.dispatchText(id, 1, [f.id], '', false, shown), old);
    // One written on the newest code goes on its line, and needs no commit named.
    const g = await t.svc.addFinding(id, { by: 'device:Mac', ownerPr: 1, title: 'Now here', path: 'close.py', lineStart: 11, shown: { head: now.headSha, base: now.baseSha } });
    const sent = await t.svc.dispatch(id, 1, { by: 'device:Mac', findingIds: [g.id], targetUid: 'u-agent', postToGitHub: true });
    assert.deepEqual(posted(t).at, [['close.py', 11, 11]]);
    assert.doesNotMatch(sent.dispatch.text, / at [0-9a-f]{7}\b(?!\w)/);
  });
});

test('review: a comment follows its line through a clean rebase, and stays on it where its file is the same', async () => {
  const before = Array.from({ length: 9 }, (_, i) => `old ${i}\n`).join('');
  const t = await layer(before, before + 'check(acct)\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    const read = (await t.at()).current!;
    const shown = { head: read.headSha, base: read.baseSha };
    const f = await t.svc.addFinding(id, { by: 'device:Mac', ownerPr: 1, title: 'Check twice', path: 'close.py', lineStart: 9, lineEnd: 10, shown });
    // Another file changes: these lines are where they were.
    await t.w.commit('other.py', 'x\n', 'another file');
    await t.push();
    await t.svc.dispatch(id, 1, { by: 'device:Mac', findingIds: [f.id], targetUid: 'u-agent', postToGitHub: true });
    assert.deepEqual(posted(t).at, [['close.py', 9, 10]]);
    // main puts three lines above: line 10 is 13 now.
    await t.main('close.py', 'a\nb\nc\n' + before);
    t.w.g('reset', '-q', '--hard', 'main');
    await t.w.commit('close.py', 'a\nb\nc\n' + before + 'check(acct)\n', 'Close empty accounts');
    assert.equal((await t.push()).current!.patchId, read.patchId, 'the same change');
    const g = await t.svc.addFinding(id, { by: 'device:Mac', ownerPr: 1, title: 'And log it', path: 'close.py', lineStart: 10, shown });
    await t.svc.dispatch(id, 1, { by: 'device:Mac', findingIds: [g.id], targetUid: 'u-agent', postToGitHub: true });
    assert.deepEqual(posted(t).at, [['close.py', 13, 13]]);
  });
});

test('review: a comment on a commit this layer never had is refused, and nothing is stored or sent', async () => {
  const t = await layer(null, ten());
  await withGh(t.w, async () => {
    const id = await t.open();
    const shown = { head: 'a'.repeat(40) };
    const gone = { status: 404, code: 'revision_not_found' };
    assert.deepEqual(await refusal(t.svc.addFinding(id, { by: 'device:Mac', ownerPr: 1, title: 'x', path: 'close.py', lineStart: 1, shown })), gone);
    assert.deepEqual(await refusal(t.svc.dispatch(id, 1, { by: 'device:Mac', findingIds: [], targetUid: 'u-agent', shown, comment: { title: 'x', path: 'close.py', lineStart: 1 } })), gone);
    assert.deepEqual([await t.db.reviewFinding.count(), await t.db.reviewDispatch.count()], [0, 0]);
    assert.equal((await t.svc.addFinding(id, { by: 'device:Mac', ownerPr: 1, title: 'x', path: 'close.py', lineStart: 1 })).head, (await t.at()).headSha, 'without one, the newest, as ever');
  });
});

test('review: a line is followed from one commit to another, and given up where it changed', async () => {
  const w = await world();
  const all = ['a', 'b', 'c', 'd', 'e', 'f'];
  const put = (lines: string[]) => w.commit('f.py', lines.join('\n') + '\n', 'f');
  const from = await put(all);
  const to = async (lines: string[], start: number, end = start) => lineAt(w.work, from, await put(lines), 'f.py', start, end);
  assert.deepEqual(await to(['x', 'y', ...all], 3), { start: 5, end: 5, same: false }, 'two more above');
  assert.deepEqual(await to(['c', 'd', 'e', 'f'], 3, 4), { start: 1, end: 2, same: false }, 'two fewer');
  assert.deepEqual(await to(['A', 'B', 'BB', 'c', 'd', 'e', 'f'], 3), { start: 4, end: 4, same: false }, 'two became three');
  assert.deepEqual(await to([...all, 'g'], 6), { start: 6, end: 6, same: false }, 'more below');
  assert.equal(await to(['a', 'b', 'C', 'd', 'e', 'f'], 3), null, 'the line itself');
  assert.equal(await to(['a', 'b', 'c', 'd', 'E', 'f'], 3, 5), null, 'one of them');
  assert.equal(await to(['a', 'b', 'c', 'new', 'd', 'e', 'f'], 3, 4), null, 'something between them');
  assert.deepEqual(await to(['a', 'b', 'new', 'c', 'd', 'e', 'f'], 3, 4), { start: 4, end: 5, same: false }, 'right above them');
  w.g('commit', '-q', '--allow-empty', '-m', 'nothing');
  assert.deepEqual(await lineAt(w.work, from, from, 'f.py', 2), { start: 2, end: 2, same: true });
  w.g('rm', '-q', 'f.py');
  w.g('commit', '-q', '-m', 'gone');
  assert.equal(await lineAt(w.work, from, w.g('rev-parse', 'HEAD'), 'f.py', 2), null);
});
