// What you say of a layer is about the commit you were shown: one pushed since is not reviewed by it,
// whichever button said so, and a client that names no commit reviews none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { layer } from '../test/reviewLayer.ts';
import { putState, withGh } from '../test/reviewWorld.ts';

type T = Awaited<ReturnType<typeof layer>>;
const code = (e: unknown) => ({ status: (e as { status: number }).status, code: (e as { code?: string }).code });
const refusal = (p: Promise<unknown>) => p.then(() => assert.fail('it was taken'), code);

/** Reviewed once, a finding sent, and the fix for it pushed: `fix` is the commit the page shows. */
async function fixed(t: T) {
  const id = await t.open();
  const f = await t.svc.addFinding(id, { ownerPr: 1, title: 'Name the unit', severity: 'should' });
  await t.svc.dispatch(id, 1, { targetUid: 'u-agent', findingIds: [f.id], text: 'Please fix' });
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
    assert.deepEqual(await refusal(t.svc.reviewOnGitHub(id, 1, { event: 'APPROVE', body: '', findingIds: [] })), { status: 409, code: 'commit_not_named' });
    assert.equal((await t.at()).status, 'rereview');
    assert.doesNotMatch(readFileSync(`${t.w.stateFile}.log`, 'utf8'), /pulls\/1\/reviews/);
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
    await t.svc.dispatch(id, 1, { targetUid: 'u-agent', findingIds: [], text: 'The build fails' });
    assert.equal((await t.at()).gates[0].ok, false, 'naming no commit');
    // Sent from a page that still showed the commit before: what's compared next is from there.
    await t.svc.dispatch(id, 1, { targetUid: 'u-agent', findingIds: [], text: 'The build fails', shown: { head: was.headSha, base: was.baseSha } });
    assert.equal((await t.at()).reviewed!.headSha, was.headSha);
    assert.match((await t.svc.layerDiff(id, 1, 'since')).text, /^\+ADMIN_BYPASS = True$/m);
  });
});

test('review: words sent about the very commit you reviewed keep it reviewed', async () => {
  const t = await layer(null, 'LIMIT = 100\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    await t.svc.dispatch(id, 1, { targetUid: 'u-agent', findingIds: [], text: 'Thanks' });
    assert.equal((await t.at()).gates[0].ok, true);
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
