// What a layer says of findings sent to an agent follows the message itself: waiting in its queue,
// typed in, the turn that began with it, and that turn's end. Never what the agent did before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layer } from '../test/reviewLayer.ts';
import { pr, putState, withGh } from '../test/reviewWorld.ts';

type World = Awaited<ReturnType<typeof layer>>;
/** A layer in review, and an agent busy (or not) when a finding is sent to it. */
async function sent(status: string, run: (t: World & { watch: () => Promise<void>; id: string; says: () => Promise<unknown[]>; deliver: () => void; finding: () => Promise<string> }) => Promise<void>) {
  const t = await layer(null, 'limit = 1\n');
  await withGh(t.w, async () => {
    const id = await t.open();
    Object.assign(t.agent.is, { status, turnSince: status === 'idle' ? null : 100 });
    const f = await t.svc.addFinding(id, { by: 'device:Mac', ownerPr: 1, title: 'Check the owner', severity: 'blocking' });
    const { dispatch } = await t.svc.dispatch(id, 1, { by: 'device:Mac', findingIds: [f.id], text: '', targetUid: 'u-agent' });
    const watch = () => (t.svc as unknown as { watch(): Promise<void> }).watch();
    const says = async () => {
      const d = (await t.at()).dispatch!;
      return [d.state, d.phase, ...(d.asks ? ['asks you'] : [])];
    };
    const finding = async () => (await t.db.reviewFinding.findUniqueOrThrow({ where: { id: f.id } })).state;
    await run({ ...t, id, watch, says, finding, deliver: () => void t.agent.messages.set(`rd-${dispatch.id}`, 'delivered') });
  });
}

test('review: a finding queued behind a permission says it is queued, and that the agent asks you', () =>
  sent('waiting', async (t) => {
    assert.deepEqual(await t.says(), ['sent', 'queued', 'asks you']);
    await t.watch();
    await t.watch();
    assert.deepEqual(await t.says(), ['sent', 'queued', 'asks you']);
    // You answered: it goes on with what it was doing, and the finding still waits.
    t.agent.is.status = 'busy';
    await t.watch();
    assert.deepEqual(await t.says(), ['sent', 'queued']);
    assert.deepEqual(t.svc.state().fixing.map((x) => x.phase), ['queued'], 'pages are told when it changes');
  }));

test('review: the end of the turn a finding waited behind is not the end of its fix', () =>
  sent('busy', async (t) => {
    await t.watch();
    assert.deepEqual(await t.says(), ['sent', 'queued']);
    // That turn ends, and the message isn't typed in yet.
    Object.assign(t.agent.is, { status: 'idle', turnSince: null });
    await t.watch();
    assert.deepEqual(await t.says(), ['sent', 'queued']);
    assert.equal((await t.at()).status, 'fixing');
    // Typed in: its own turn, which asks you something, then ends without a push.
    t.deliver();
    await t.watch();
    assert.deepEqual(await t.says(), ['sent', 'delivered']);
    Object.assign(t.agent.is, { status: 'busy', turnSince: 200 });
    await t.watch();
    assert.deepEqual(await t.says(), ['working', 'working']);
    t.agent.is.status = 'waiting';
    assert.deepEqual(await t.says(), ['working', 'working', 'asks you']);
    Object.assign(t.agent.is, { status: 'idle', turnSince: null });
    await t.watch();
    assert.equal((await t.at()).dispatch!.state, 'no-push');
  }));

test('review: what an earlier turn pushed while a finding waited is not its fix', () =>
  sent('busy', async (t) => {
    await t.w.commit('close.py', 'limit = 2\n', 'something else it was asked for');
    await t.push();
    assert.deepEqual(await t.says(), ['sent', 'queued']);
    // Nothing came back yet: the layer still waits for its fix, and no one is told it's there.
    assert.equal((await t.at()).status, 'fixing');
    assert.deepEqual(t.svc.state().alerts, []);
    assert.equal(await t.finding(), 'sent');
    t.deliver();
    Object.assign(t.agent.is, { status: 'busy', turnSince: 200 });
    await t.watch();
    Object.assign(t.agent.is, { status: 'idle', turnSince: null });
    await t.watch();
    assert.equal((await t.at()).dispatch!.state, 'no-push', 'its own turn pushed nothing');
    assert.equal(await t.finding(), 'sent');
  }));

test('review: a push read only once the finding was typed in is still the earlier turn’s', () =>
  sent('busy', async (t) => {
    await t.w.commit('close.py', 'limit = 2\n', 'something else it was asked for');
    putState(t.w.stateFile, { prs: [pr(1, 'close', 'main', t.w.publish('close', 1))], threads: [], remote: t.w.remote });
    t.deliver();
    await t.svc.sync(t.id, true);
    assert.deepEqual(await t.says(), ['sent', 'delivered']);
    Object.assign(t.agent.is, { status: 'busy', turnSince: 200 });
    await t.watch();
    assert.deepEqual(await t.says(), ['working', 'working']);
    // Its own push is its fix.
    await t.w.commit('close.py', 'limit = 3\n', 'check the owner');
    await t.push();
    assert.equal((await t.at()).dispatch!.state, 'done');
  }));

test('review: typed in and finished between two looks, it is over, by what the agent answered', () =>
  sent('idle', async (t) => {
    assert.deepEqual(await t.says(), ['sent', 'delivered']);
    const text = (await t.at()).dispatch!.text;
    const at = Date.now();
    t.agent.said = { prompts: [{ at, text }], entries: [{ role: 'user', at, text }] };
    await t.watch();
    assert.deepEqual(await t.says(), ['sent', 'delivered'], 'read, and not answered yet');
    t.agent.said.entries.push({ role: 'assistant', at: at + 900, text: 'That check is already there.' });
    await t.watch();
    assert.deepEqual(await t.says(), ['sent', 'delivered'], 'it may only be beginning to answer');
    await t.watch();
    assert.equal((await t.at()).dispatch!.state, 'no-push');
  }));

test('review: a finding’s turn is over when the next message’s begins, though the agent never looked idle', () =>
  sent('busy', async (t) => {
    t.deliver();
    Object.assign(t.agent.is, { turnSince: 200 });
    await t.watch();
    assert.deepEqual(await t.says(), ['working', 'working']);
    Object.assign(t.agent.is, { turnSince: 300 });
    await t.watch();
    assert.equal((await t.at()).dispatch!.state, 'no-push');
  }));

test('review: a finding you took out of the queue is yours to send again', () =>
  sent('busy', async (t) => {
    t.agent.messages.clear();
    await t.watch();
    assert.deepEqual(await t.says(), ['sent', 'queued'], 'an Undo can still put it back');
    await t.db.reviewDispatch.updateMany({ data: { sentAt: 1 } });
    await t.watch();
    assert.equal((await t.at()).dispatch!.state, 'unsent');
    assert.equal((await t.at()).status, 'changes');
    assert.equal(await t.finding(), 'open');
  }));
