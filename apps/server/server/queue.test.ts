import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { messageBlock } from './sessions.ts';
import { DEFAULT_PRESETS } from './config.ts';
import { Registry } from './registry.ts';
import { ensureMigrated } from './db.ts';
import { QueueManager, boxHolds, boxHoldsOnly, holdWords, type QueueItem, type QueueRuntime, leftStands, showsEnd } from './queue.ts';
import { BoxHeld, PasteError, PromptUp } from './tmux.ts';
import { wrapMessage, type MessageFrom } from './envelope.ts';
import { findLanded, markConversation } from './feed/landed.ts';

/** The runtime's answer from one by text alone: there, or not. */
const each = (there: (text: string) => boolean | Promise<boolean>): QueueRuntime['landed'] => (_uid, sought) => Promise.all(sought.map(async (s) => ({ landed: (await there(s.text)) ? ('yes' as const) : ('no' as const) })));

async function setup(paste: (...args: unknown[]) => Promise<void>, rt: Partial<QueueRuntime> = {}) {
  const path = join(tmpdir(), `ah-queue-test-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
  await ensureMigrated(path);
  const registry = new Registry(path);
  registry.starting('u1', { harness: 'claude', harnessId: 'c1', cwd: '/tmp', title: 't', tmux: { session: 's', windowId: '@1' } });
  const runtime: QueueRuntime = {
    withInput: (_uid, fn) => fn(),
    justSent: () => false,
    markSent: () => {},
    captureTurnStart: async () => {},
    paste,
    applyLaunchChange: () => {},
    transcriptMark: async () => null,
    landed: each(() => false),
    writing: async () => false,
    inputBox: async () => '',
    still: async () => true,
    clearInput: async () => true,
    press: async () => true,
    ...rt,
  };
  // A new QueueManager over the same records: ah after a restart.
  const restart = () => new QueueManager(registry, runtime, { confirmGraceMs: 0 });
  const q = restart();
  const item = (id: string): QueueItem => ({ id, text: `say ${id}`, enter: true, at: 0 });
  q.enqueue('u1', item('a'));
  q.enqueue('u1', item('b'));
  const win = () => ({ uid: 'u1', id: '@1', agent: 'claude', status: 'idle', queued: q.items('u1').length, createdAt: 0 }) as any;
  return { q, win, registry, restart, path };
}

test('a follow-up whose paste typed nothing stays first in line', async () => {
  const { q, win } = await setup(async () => {
    throw new PasteError('tmux went away', false);
  });
  await q.deliverDue([win()]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b']);
});

test('what stands in its way is looked at before a message leaves the queue: nothing of the try is ever seen', async () => {
  const told: string[] = [];
  const way = { asks: true, blocked: false };
  const { q, win } = await setup(async () => void told.push('typed'), {
    asksFirst: async () => (way.asks ? 'terminal' : null),
    clearWay: async () => { if (way.blocked) throw new PromptUp(); },
    captureTurnStart: async () => void told.push('snapshot'),
    markSent: () => void told.push('working'),
    notSent: () => void told.push('not working'),
    moved: () => void told.push('moved'),
  });
  told.length = 0;
  const w = win();
  for (let pass = 0; pass < 3; pass++) await q.deliverDue([w]);
  assert.deepEqual([told, w.queueHeld?.reason, w.status], [[], 'terminal', 'idle'], 'not even begun');
  // It comes up while the turn's snapshot is taken.
  Object.assign(way, { asks: false, blocked: true });
  await q.deliverDue([w]);
  assert.deepEqual([told, q.items('u1').map((i) => i.id)], [['snapshot'], ['a', 'b']]);
  way.blocked = false;
  await q.deliverDue([w]);
  assert.deepEqual(told.filter((t) => t !== 'moved'), ['snapshot', 'snapshot', 'working', 'typed']);
  assert.deepEqual([w.queueHeld?.reason, w.status], ['working', 'busy']);
});

test('after one failed try there is none until its screen has changed; where tmux failed, one a while later', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  for (const [why, later] of [[() => new PromptUp(), false], [() => new BoxHeld(), false], [() => new PasteError('tmux went away', false), true]] as const) {
    let tries = 0;
    let screen = 'one';
    const { q, win } = await setup(async () => { tries++; throw why(); }, { words: async () => screen });
    const pass = () => q.deliverDue([win()]);
    for (let i = 0; i < 4; i++) await pass();
    assert.equal(tries, 1, String(why()));
    screen = 'two';
    for (let i = 0; i < 4; i++) await pass();
    assert.equal(tries, 2, 'another screen, another try');
    t.mock.timers.tick(31_000);
    await pass();
    assert.equal(tries, later ? 3 : 2);
    // Another message is first in line: not known to be refused.
    q.clear('u1', q.items('u1')[0].id);
    await pass();
    assert.equal(tries, later ? 4 : 3);
  }
});

test('a message tmux refused at the last moment leaves its session as it was', async () => {
  const told: string[] = [];
  const { q, win } = await setup(async () => { throw new PasteError('tmux went away', false); }, { markSent: () => void told.push('working'), notSent: () => void told.push('not working') });
  const w = win();
  await q.deliverDue([w]);
  assert.deepEqual([told, w.status], [['working', 'not working'], 'idle']);
});

test('one taken out by hand comes back by Undo: the same message, behind those it stood behind', async () => {
  const { q } = await setup(async () => {});
  const order = () => q.items('u1').map((i) => i.id);
  for (const id of ['c', 'd']) q.enqueue('u1', { id, text: `say ${id}`, enter: true, at: 0 });
  const was = q.items('u1');
  for (const id of ['a', 'b', 'c', 'd']) {
    q.clear('u1', id);
    assert.equal(q.restore('u1', id)?.id, id);
    assert.deepEqual(q.items('u1'), was, `${id}, as it was`);
  }
  // Those before it went in meanwhile, and one came after it: it's still ahead of what it was ahead of.
  q.clear('u1', 'c');
  q.take('u1', 'a');
  q.typed('u1');
  q.enqueue('u1', { id: 'e', text: 'say e', enter: true, at: 1 });
  q.restore('u1', 'c');
  assert.deepEqual(order(), ['b', 'c', 'd', 'e']);
  q.clear('u1', 'b');
  q.restore('u1', 'b');
  assert.deepEqual(order(), ['b', 'c', 'd', 'e']);
  // The last one, the rest gone.
  q.clear('u1', 'e');
  q.clear('u1');
  q.restore('u1', 'e');
  assert.deepEqual(order(), ['e']);
});

test('a message taken out is not typed while it is out, and Undo never makes two of it', async () => {
  const typed: string[] = [];
  const { q, win, restart } = await setup(async (_w, text) => void typed.push(String(text)));
  q.clear('u1', 'a');
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say b']);
  assert.ok(q.restore('u1', 'a'));
  assert.equal(q.restore('u1', 'a'), null, 'asked twice, once');
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a']);
  // Its sender asked again meanwhile, by the same id.
  q.clear('u1', 'a');
  q.enqueue('u1', { id: 'a', text: 'say a', enter: true, at: 2, named: true });
  assert.equal(q.restore('u1', 'a'), null, 'it is in the queue');
  q.clear('u1', 'a');
  q.noteDelivered('u1', 'a');
  assert.equal(q.restore('u1', 'a'), null, 'the agent has it');
  // The agent took it before the delete: nothing was taken out, so there is nothing to undo.
  q.enqueue('u1', { id: 'f', text: 'say f', enter: true, at: 3 });
  q.take('u1', 'f');
  assert.deepEqual(q.clear('u1', 'f'), []);
  assert.equal(q.restore('u1', 'f'), null);
  // A restart keeps the delete.
  q.enqueue('u1', { id: 'g', text: 'say g', enter: true, at: 4 });
  q.clear('u1', 'g');
  assert.equal(restart().restore('u1', 'g'), null);
});

test('a message is on disk as being typed before a word of it is, and out of the queue in that same write', async () => {
  const disk: unknown[] = [];
  const made = setup(
    async () => {
      const { path } = await made;
      // What a restart would read.
      const after = new Registry(path);
      await after.load();
      const meta = after.get('u1')!.meta as any;
      disk.push([meta['ah.delivering']?.item.id, (meta['ah.queue'] ?? []).map((i: QueueItem) => i.id)]);
    },
    { transcriptMark: async () => ({ file: '/t.jsonl', size: 0 }) as any },
  );
  const { q, win, registry } = await made;
  await registry.load();
  const writes: string[] = [];
  const setMetas = registry.setMetas.bind(registry);
  registry.setMetas = (id, values) => (writes.push(Object.keys(values).sort().join(' ')), setMetas(id, values));
  await q.deliverDue([win()]);
  assert.deepEqual(disk, [['a', ['b']]]);
  assert.deepEqual(writes, ['ah.delivering ah.queue']);
});

test('ah stopping takes nothing more out of a queue', async () => {
  const typed: unknown[] = [];
  const { q, win } = await setup(async (_id, text) => void typed.push(text), { stopping: () => true });
  await q.deliverDue([win()]);
  assert.deepEqual([typed, q.items('u1').map((i) => i.id)], [[], ['a', 'b']]);
});

test('once any text landed, the follow-up counts as delivered (never typed twice)', async () => {
  const { q, win } = await setup(async () => {
    throw new PasteError('Enter failed', true);
  });
  await q.deliverDue([win()]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
});

test('a delivered follow-up leaves the queue', async () => {
  const typed: string[] = [];
  const { q, win } = await setup(async () => {
    typed.push('x');
  });
  await q.deliverDue([win()]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
  assert.equal(typed.length, 1);
});

test('a taken item that fails before anything is typed goes back first in line', async () => {
  const { q } = await setup(async () => {});
  // send-now takes the item out before typing; an early failure (the agent
  // would not stop, the window went away, nothing reached it) must put the
  // follow-up back first — never lost, never duplicated.
  const taken = q.take('u1', 'b');
  assert.ok(taken);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a']);
  q.requeue('u1', taken.next);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b', 'a']);
  assert.equal(q.items('u1')[0].text, 'say b');
});

test('a queued item moves to a new position; the rest keep their order', async () => {
  const { q } = await setup(async () => {});
  q.enqueue('u1', { id: 'c', text: 'say c', enter: true, at: 0 });
  assert.deepEqual(q.move('u1', 'c', 0)?.map((i) => i.id), ['c', 'a', 'b']);
  assert.deepEqual(q.move('u1', 'c', 99)?.map((i) => i.id), ['a', 'b', 'c'], 'past the end clamps to last');
  assert.deepEqual(q.move('u1', 'a', 1)?.map((i) => i.id), ['b', 'a', 'c']);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b', 'a', 'c'], 'persisted');
  assert.equal(q.move('u1', 'gone', 0), null, 'an item already sent is not there to move');
});

test('what another session or the host says keeps its place in the queue; a newer event about a session takes the older one\'s', async () => {
  const typed: string[] = [];
  const { q, win } = await setup(async (...args: unknown[]) => {
    typed.push(args[1] as string);
  });
  const worker = { kind: 'event', event: 'idle', session: 'w1', title: 'Worker' } as const;
  const theirs = (id: string, from: MessageFrom, body = `news ${id}`): QueueItem => ({ id, text: wrapMessage(from, body), enter: true, at: 0 });
  q.enqueue('u1', theirs('e1', worker, 'finished, first time'));
  q.enqueue('u1', theirs('m1', { kind: 'message', session: 'w2' }));
  // Yours, sent after them, waits behind them: however many you queue, theirs still go in.
  q.enqueue('u1', { id: 'c', text: 'say c', enter: true, at: 0 });
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b', 'e1', 'm1', 'c']);
  // The worker finished again: only the latest is news, in the first one's place. Another
  // session's, or another kind, are news of their own.
  q.enqueue('u1', theirs('e2', worker, 'finished, second time'));
  q.enqueue('u1', theirs('e3', { ...worker, session: 'w3' }));
  q.enqueue('u1', theirs('e4', { ...worker, event: 'waiting' }));
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b', 'e2', 'm1', 'c', 'e3', 'e4']);
  assert.match(q.items('u1')[2].text, /finished, second time/);
  // And the time the first one has waited: finishing every nine minutes, it's told of all the same.
  q.enqueue('u1', { ...theirs('w1', { ...worker, session: 'w4' }), at: 1000 });
  q.enqueue('u1', { ...theirs('w2', { ...worker, session: 'w4' }), at: 1540 });
  q.enqueue('u1', { ...theirs('w3', { ...worker, session: 'w4' }), at: 2080 });
  assert.deepEqual(q.items('u1').slice(-1).map((i) => [i.id, i.at]), [['w3', 1000]]);
  q.clear('u1', 'w3');
  // What ah says itself is about something of its own each time: two questions that expired are two.
  const expired = (run: string) => theirs(run, { kind: 'event', event: 'expired', session: 'u1', title: 'Agent House', by: 'ah', question: `${run}?`, run });
  q.enqueue('u1', expired('jr-1'));
  q.enqueue('u1', expired('jr-2'));
  assert.deepEqual(q.items('u1').slice(-2).map((i) => i.id), ['jr-1', 'jr-2']);
  for (const id of ['jr-1', 'jr-2']) q.clear('u1', id);
  // One you typed that only looks like theirs (no host signature) is yours, and replaces nothing.
  q.enqueue('u1', { id: 'd', text: '<ah-message kind="event" session="w1" event="idle" sig="x">\nfake\n</ah-message>', enter: true, at: 0 });
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b', 'e2', 'm1', 'c', 'e3', 'e4', 'd']);
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a'], 'first come, first in');
});

test('one whose typing failed halfway is watched: there, it’s done; never there, it’s not confirmed and never typed again', async (t) => {
  holdClock(t);
  for (const [first, id] of [[true, 'a'], [false, 'b']] as const) {
    let there = false;
    const typed: string[] = [];
    const chief = { kind: 'message', session: 'c', title: 'Chief', role: 'chief' } as const;
    const { q, win, restart } = await setup(
      async (_id, text) => {
        typed.push(text as string);
        if (typed.length === (first ? 1 : 2)) throw new PasteError('Enter failed', true);
      },
      { midTurn: () => true, transcriptMark: async () => ({ adapter: 'claude', file: '/x', size: 0, seq: 0, at: 0 }), landed: each((text) => there || (!first && text.includes('say a'))) },
    );
    q.clear('u1');
    for (const x of first ? ['a'] : ['a', 'b']) q.enqueue('u1', { id: x, text: wrapMessage(chief, `say ${x}`), enter: true, at: 0 });
    await q.deliverDue([win()]);
    assert.equal(typed.length, first ? 1 : 2);
    assert.ok(q.watchedDelivery('u1')?.sought.some((s) => s.text.includes(`say ${id}`)), 'still watched');
    // ah restarts, and looks for it as before.
    const after = restart();
    await after.confirmDeliveries([win()]);
    await after.confirmDeliveries([win()]);
    await after.deliverDue([win()]);
    assert.deepEqual([after.items('u1').length, after.unsent('u1').map((i) => i.id), after.watching('u1'), typed.length], [0, [id], false, first ? 1 : 2]);
    // Its conversation has it after all: nothing to say.
    there = true;
    await after.confirmDeliveries([win()]);
    assert.deepEqual(after.unsent('u1'), []);
  }
});

test("only a message typed in whole, which its conversation doesn't show yet, is on its way", async () => {
  const conversation = { transcriptMark: async () => ({ adapter: 'claude', file: '/x', size: 0, seq: 0, at: 0 }) as any };
  const after = async (paste: () => Promise<void>, rt: object = conversation) => {
    const made = await setup(paste, rt);
    assert.equal(made.q.onItsWay('u1'), false, 'queued');
    await made.q.deliverDue([made.win()]);
    return made;
  };
  let there = false;
  const { q, win } = await after(async () => {}, { ...conversation, landed: each(() => there) });
  assert.equal(q.onItsWay('u1'), true, 'typed');
  there = true;
  await q.confirmDeliveries([win()]);
  assert.equal(q.onItsWay('u1'), false, 'in its conversation');
  for (const typed of [false, true])
    assert.equal((await after(async () => { throw new PasteError('tmux went away', typed); })).q.onItsWay('u1'), false, typed ? 'half of it in' : 'none of it in');
  assert.equal((await after(async () => {}, { transcriptMark: async () => ({ adapter: 'claude', file: null, size: 0, seq: 0, at: 0 }) })).q.onItsWay('u1'), false, "a conversation ah can't read");
});

test('the next delivery takes whatever was moved to the front', async () => {
  const typed: string[] = [];
  const { q, win } = await setup(async (...args: unknown[]) => {
    typed.push(args[1] as string);
  });
  q.move('u1', 'b', 0);
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say b']);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a']);
});

// A follow-up typed into an agent that had started a turn of its own waits in the
// agent's input queue, and an interrupt throws it away: ah watches for it in the
// transcript, and puts it back when the agent settles without it.
function watched(rt: Partial<QueueRuntime> = {}) {
  const typed: string[] = [];
  const state = { landed: false, box: '', still: true, writing: false, cleared: 0 };
  const ready = setup(async (...args: unknown[]) => void typed.push(args[1] as string), {
    transcriptMark: async () => ({ adapter: 'claude', file: '/t.jsonl', size: 10, seq: 0, at: Date.now() }),
    landed: each(() => state.landed),
    inputBox: async () => state.box,
    still: async () => state.still,
    writing: async () => state.writing,
    clearInput: async () => {
      state.cleared++;
      state.box = '';
      return true;
    },
    ...rt,
  });
  return { typed, state, ready };
}

test('a delivery the agent never took goes back first in line once it settles', async () => {
  const { typed, ready } = watched();
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a']);
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b']);
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a', 'say a'], 'typed again, in order');
});

test('a delivery never seen is typed again once, then shown as not sent: never a loop', async () => {
  // An agent that couldn't resume its conversation started another; ah reads the old one,
  // where nothing it types ever shows (Muse, on a verification host: typed seven times).
  const { typed, ready } = watched();
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a', 'say a'], 'once more');
  const w = win();
  await q.confirmDeliveries([w]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b'], 'not queued a third time');
  assert.deepEqual(q.unsent('u1').map((i) => i.id), ['a'], 'shown as not sent');
  assert.equal(w.unsent, 1, 'and counted on the window that pass, not the next');
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a', 'say a', 'say b'], 'the next one goes on');
});

test('shown as not sent, it still is after ah restarts; sent again from there, it goes first', async () => {
  const { ready } = watched();
  const { q, win, restart } = await ready;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.unsent('u1').map((i) => i.id), ['a']);
  const after = restart();
  assert.deepEqual(after.unsent('u1').map((i) => i.id), ['a'], 'kept with the session');
  assert.equal(await after.sendAgain('u1', 'a'), 'queued');
  assert.deepEqual(after.items('u1').map((i) => i.id), ['a', 'b']);
  assert.deepEqual(restart().unsent('u1'), [], 'and no longer shown as not sent');
});

test('its retry is counted with it: ah restarting between the two misses still stops at one', async () => {
  const { typed, ready } = watched();
  const { q, win, restart } = await ready;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  assert.equal(q.items('u1')[0].retyped, 1, 'kept on the queued item');
  const after = restart();
  const w = () => ({ ...win(), queued: after.items('u1').length });
  await after.deliverDue([w()]);
  await after.confirmDeliveries([w()]);
  assert.deepEqual(after.unsent('u1').map((i) => i.id), ['a'], 'not typed a third time');
  assert.deepEqual(typed, ['say a', 'say a']);
});

test('Send again twice at once queues it once', async () => {
  const { ready } = watched();
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.unsent('u1').map((i) => i.id), ['a']);
  const [one, two] = await Promise.all([q.sendAgain('u1', 'a'), q.sendAgain('u1', 'a')]);
  assert.deepEqual([one, two].sort(), ['queued', null].sort() as any);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b']);
});

test("one session's retry is its own: another's message with the same id still gets one", async () => {
  const { typed, ready } = watched();
  const { q, win, registry } = await ready;
  registry.starting('u2', { harness: 'claude', harnessId: 'c2', cwd: '/tmp', title: 't', tmux: { session: 's', windowId: '@2' } });
  q.enqueue('u2', { id: 'a', text: 'say a', enter: true, at: 0 });
  const two = () => ({ ...win(), uid: 'u2', id: '@2', queued: q.items('u2').length });
  await q.deliverDue([win(), two()]);
  await q.confirmDeliveries([win(), two()]);
  // Each typed again once: u2's first miss isn't counted as u1's second.
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b']);
  assert.deepEqual(q.items('u2').map((i) => i.id), ['a']);
  assert.equal(typed.length, 2);
});

test('a delivery seen in the transcript is done, and the next one follows', async () => {
  const { typed, state, ready } = watched();
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  // Not confirmed yet: the next waits rather than overtaking it.
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a']);
  state.landed = true;
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a', 'say b']);
});

test('never typed twice: someone else’s text in the box, or an agent still animating, is left alone', async () => {
  const { state, ready } = watched();
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  state.still = false;
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b'], 'a turn its status never showed holds it');
  state.still = true;
  state.box = 'say a, and also what I typed myself';
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b'], 'more than ah typed: not ah’s to clear');
  assert.equal(state.cleared, 0);
  assert.deepEqual(q.unsent('u1').map((i) => i.id), ['a'], 'but said: not sent');
  // And no longer watched: settled for good.
  state.box = '';
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
});

// The owner's report (2026-11-22): a message to Gemini sat typed in its box, unsent, and
// ah, which can't read Antigravity's box, said nothing.
test("that one more Enter waits for a request drawn meanwhile, and isn't spent on it", async () => {
  let asks = true;
  let pressed = 0;
  const { ready } = watched({ inputBox: async () => null, press: async () => !asks && !!++pressed });
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  await q.confirmDeliveries([win()]);
  assert.equal(pressed, 0);
  assert.deepEqual(q.unsent('u1'), [], 'not given up on: nothing was tried yet');
  asks = false;
  await q.confirmDeliveries([win()]);
  assert.equal(pressed, 1, 'once it is answered');
});

test("a screen ah can't read holds a message for a minute in all, whatever comes between; then it goes in, once, and those behind it wait no other minute", async (t) => {
  holdClock(t);
  let block: 'unread' | 'covered' | null = 'unread';
  const held = async () => {
    const typed: string[] = [];
    const { q, win } = await setup(async (_id, text) => void typed.push(text as string), { asksFirst: async () => block });
    /** After how many looks, one a second, it went in. */
    const looks = async (most: number) => {
      for (let i = 0; i < most; i++) {
        const w = win();
        await q.deliverDue([w]);
        if (typed.length) return i;
        assert.equal(w.queueHeld?.reason, block);
        t.mock.timers.tick(1000);
      }
      return null;
    };
    return { typed, looks, next: () => q.deliverDue([win()]) };
  };
  const one = await held();
  assert.equal(await one.looks(200), 60);
  await one.next();
  assert.deepEqual(one.typed, ['say a', 'say b']);
  // Something opens over it, and closes: the minute is up meanwhile.
  const two = await held();
  assert.equal(await two.looks(40), null);
  block = 'covered';
  assert.equal(await two.looks(300), null, 'a view that lies open holds it as long as it does');
  block = 'unread';
  assert.equal(await two.looks(5), 0);
});

test("a program seen over the agent begins the minute anew for a look that can't tell", async (t) => {
  holdClock(t);
  const typed: string[] = [];
  let over: 'unread' | { by: string } = 'unread';
  const { q, win } = await setup(async (_id, text) => void typed.push(text as string), { asksFirst: async () => over });
  const looks = async (n: number, reason: string) => {
    for (let i = 0; i < n; i++) {
      const w = win();
      await q.deliverDue([w]);
      assert.deepEqual([typed, w.queueHeld?.reason], [[], reason], `${reason}, look ${i + 1}`);
      t.mock.timers.tick(1000);
    }
  };
  await looks(1, 'unread');
  over = { by: 'tee' };
  await looks(90, 'covered');
  over = 'unread';
  await looks(60, 'unread');
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a'], 'nor for good');
});

test('an idle Claude with no prompt keeps the queue intact, even across a restart, until its box returns', async () => {
  const block = (text: string, preset: Parameters<typeof messageBlock>[1]) => messageBlock({ text, width: 48 }, preset);
  const claude = DEFAULT_PRESETS.find((p) => p.id === 'claude')!;
  const rule = '─'.repeat(48);
  const prompt = [rule, '❯', rule, '  ? for shortcuts'].join('\n');
  const overlay = '● The list is sorted.\nShowing detailed transcript';
  assert.equal(block(overlay, { feed: 'claude' }), null, 'a line reader with the same transcript format');
  assert.equal(block('', claude), 'unread', 'a failed read');
  assert.equal(block('> orbit\n  atlas', claude), 'list', 'no prompt behind an unfamiliar picker');
  assert.equal(block('> orbit\n  atlas', {}), 'maybe', 'a line reader can still take Send Now');
  assert.equal(block('  ❯ 1. Yes\n    2. No\nEnter to confirm · Esc to cancel', claude), 'list');
  let screen = overlay;
  let presses = 0;
  const { ready, typed, state } = watched({
    asksFirst: async () => block(screen, claude) === 'covered' ? 'covered' : null,
    inputBox: async () => screen === overlay ? null : '',
    press: async () => !!++presses,
  });
  const { q: original, win, restart } = await ready;
  const w = win();
  const q = restart();
  for (const host of [original, q]) {
    for (let i = 0; i < 12; i++) {
      await host.confirmDeliveries([w]);
      await host.deliverDue([w]);
    }
    assert.deepEqual([typed, presses, w.status, w.queueHeld?.reason], [[], 0, 'idle', 'covered']);
    assert.deepEqual(host.items('u1').map((i) => i.id), ['a', 'b']);
    assert.deepEqual(host.unsent('u1'), []);
  }
  screen = prompt;
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a']);
  // The box disappears between the paste and confirmation. Never press Enter into the overlay,
  // and never risk the next message there. A late transcript entry still settles the first.
  screen = overlay;
  await q.confirmDeliveries([win()]);
  await q.deliverDue([win()]);
  assert.deepEqual([presses, q.unsent('u1').map((i) => i.id), typed], [0, ['a'], ['say a']]);
  state.landed = true;
  screen = prompt;
  await q.confirmDeliveries([win()]);
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  assert.deepEqual(typed, ['say a', 'say b']);
  assert.deepEqual([q.unsent('u1'), q.items('u1')], [[], []]);
});

test("a box ah can't read gets one more Enter; still not seen, the message shows as not sent", async () => {
  let pressed = 0;
  const { typed, state, ready } = watched({ inputBox: async () => null, press: async () => !!++pressed });
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  assert.equal(pressed, 1, 'one more Enter');
  assert.deepEqual(q.unsent('u1'), [], 'not given up on yet');
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a'], 'the next waits behind it');
  const w = win();
  await q.confirmDeliveries([w]);
  assert.equal(pressed, 1, 'only once');
  assert.deepEqual(q.unsent('u1').map((i) => [i.id, i.unsent]), [['a', true]]);
  assert.equal(w.unsent, 1);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b'], 'not queued: never typed again on its own');
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a', 'say b'], 'and the queue goes on behind it');
});

// A first message has no conversation to be read from; one an agent never wrote one for (or ah
// can't find) was typed again and shown "not sent" on no evidence (CI's Review page, a stand-in
// agent with no transcript). Only what shows counts.
test('a first message with no conversation to read: typed again only if it shows in the box; else one Enter, then delivered', async () => {
  let pressed = 0;
  // A box ah reads, empty: it went in.
  const empty = watched({ transcriptMark: async () => ({ adapter: 'claude', file: null, size: 0, seq: 0, at: Date.now() }), inputBox: async () => '' });
  const a = await empty.ready;
  await a.q.deliverDue([a.win()]);
  await a.q.confirmDeliveries([a.win()]);
  assert.deepEqual(empty.typed, ['say a'], 'not typed again');
  assert.deepEqual(a.q.unsent('u1'), []);
  await a.q.deliverDue([a.win()]);
  assert.deepEqual(empty.typed, ['say a', 'say b'], 'and the next goes on');

  // A box ah can't read: one more Enter (Grok's start screen took the first), then delivered.
  const unread = watched({ transcriptMark: async () => ({ adapter: 'grok', file: null, size: 0, seq: 0, at: Date.now() }), inputBox: async () => null, press: async () => !!++pressed });
  const b = await unread.ready;
  await b.q.deliverDue([b.win()]);
  await b.q.confirmDeliveries([b.win()]);
  assert.equal(pressed, 1, 'one more Enter');
  // Delivered with that Enter: the next isn't held behind it for another grace.
  await b.q.deliverDue([b.win()]);
  assert.deepEqual(unread.typed, ['say a', 'say b'], 'the next goes at once');
  // (This stub has no conversation for any message: the second is a first message too, its own Enter.)
  await b.q.confirmDeliveries([b.win()]);
  assert.equal(pressed, 2);
  await b.q.confirmDeliveries([b.win()]);
  assert.equal(pressed, 2, 'one each, never more');
  assert.deepEqual(b.q.unsent('u1'), [], 'never "not sent" on no evidence');

  // Still in a box ah reads: taken out and typed again, as any message.
  const stuck = watched({ transcriptMark: async () => ({ adapter: 'claude', file: null, size: 0, seq: 0, at: Date.now() }) });
  stuck.state.box = 'say a';
  const c = await stuck.ready;
  await c.q.deliverDue([c.win()]);
  await c.q.confirmDeliveries([c.win()]);
  assert.equal(stuck.state.cleared, 1);
  assert.deepEqual(c.q.items('u1').map((i) => i.id), ['a', 'b'], 'first in line again');
});

test('the Enter took: the message is seen and nothing shows as not sent', async () => {
  const { state, ready } = watched({ inputBox: async () => null, press: async () => (state.landed = true) });
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.unsent('u1'), []);
  assert.equal(q.watching('u1'), false);
});

test('one shown as not sent: sent by hand it goes; sent again it goes back first in line; removed it’s let go', async () => {
  const { state, ready } = watched({ inputBox: async () => null });
  const { q, win } = await ready;
  const notSent = async () => {
    await q.deliverDue([win()]);
    await q.confirmDeliveries([win()]);
    await q.confirmDeliveries([win()]);
  };
  await notSent();
  assert.deepEqual(q.unsent('u1').map((i) => i.id), ['a']);
  state.landed = true; // Enter pressed in the terminal
  const w = win();
  await q.confirmDeliveries([w]);
  assert.deepEqual(q.unsent('u1'), []);
  assert.equal(w.unsent, 0);
  state.landed = false;
  await notSent();
  assert.deepEqual(q.unsent('u1').map((i) => i.id), ['b']);
  assert.equal(await q.sendAgain('u1', 'b'), 'queued');
  assert.deepEqual([q.unsent('u1'), q.items('u1').map((i) => i.id)], [[], ['b']]);
  assert.equal(await q.sendAgain('u1', 'b'), null, 'only one shown as not sent');
  await notSent();
  q.clear('u1', 'b');
  assert.deepEqual([q.unsent('u1'), q.items('u1')], [[], []]);
});

// The owner's report (2026-11-24): a message Gemini was answering showed as not sent, and
// Send Again typed it in a second time.
// Codex's review of the stack: Send again took the message out of "not sent" (on disk), then
// read the conversation, then queued it. A restart in between lost it from both. (`restart`
// keeps the Registry object; a second one over the same file is what a restart reads.)
test('sent again: kept as not sent (on disk) while its conversation is read; a second Send again meanwhile does nothing', async () => {
  let read!: (landed: boolean) => void;
  const { state, ready } = watched({ inputBox: async () => null });
  const { q, win, path, registry } = await ready;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.unsent('u1').map((i) => i.id), ['a']);
  state.landed = false;
  (q as any).rt.landed = each(() => new Promise<boolean>((r) => (read = r)));
  const again = q.sendAgain('u1', 'a');
  await new Promise((r) => setTimeout(r, 20));
  await registry.written('u1');
  const after = new Registry(path);
  await after.load();
  const disk = after.get('u1')?.meta?.['ah.unsent'] as any[];
  assert.deepEqual(disk?.map((u) => u.item.id), ['a'], 'still on disk as not sent');
  assert.equal(await q.sendAgain('u1', 'a'), null, 'already on its way');
  read(false);
  assert.equal(await again, 'queued');
  assert.deepEqual(q.unsent('u1'), []);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b'], 'once, first in line');
});

// Codex's review of the fixes: Send again wrote "not sent" without it, then the queue with it,
// two writes; and one let go of from another device mid-check came back.
test('sent again: out of not sent and into the queue in one write; let go of meanwhile, it stays gone', async () => {
  const { state, ready } = watched({ inputBox: async () => null });
  const { q, win, registry } = await ready;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  await q.confirmDeliveries([win()]);
  state.landed = false;
  const writes: string[][] = [];
  const setMeta = registry.setMeta.bind(registry);
  const setMetas = registry.setMetas.bind(registry);
  registry.setMeta = (id: string, key: string, v: unknown) => (writes.push([key]), setMeta(id, key, v));
  registry.setMetas = (id: string, vs: Record<string, unknown>) => (writes.push(Object.keys(vs).sort()), setMetas(id, vs));
  assert.equal(await q.sendAgain('u1', 'a'), 'queued');
  assert.deepEqual(writes, [['ah.queue', 'ah.unsent']], 'one write');
  registry.setMeta = setMeta;
  registry.setMetas = setMetas;

  // Not sent again, then let go of while Send again reads the conversation.
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.unsent('u1').map((i) => i.id), ['a']);
  let read!: (landed: boolean) => void;
  (q as any).rt.landed = each(() => new Promise<boolean>((r) => (read = r)));
  const again = q.sendAgain('u1', 'a');
  await new Promise((r) => setTimeout(r, 20));
  q.clear('u1', 'a');
  read(false);
  assert.equal(await again, null);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b'], 'not brought back');
});

test('sent again, one its conversation has by now is let go, not typed twice', async () => {
  const { typed, state, ready } = watched({ inputBox: async () => null });
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([win()]);
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.unsent('u1').map((i) => i.id), ['a']);
  state.landed = true; // it went in after all, and the agent is still answering it
  assert.equal(await q.sendAgain('u1', 'a'), 'landed');
  assert.deepEqual([q.unsent('u1'), q.items('u1').map((i) => i.id)], [[], ['b']], 'gone, not queued again');
  assert.deepEqual(typed, ['say a']);
});

// The owner's report: the queue emptied, and the follow-up sat typed in Claude Code's
// box, waiting for an Enter that never took.
test('a follow-up left in the box unsent is taken back out and queued first again, a few times at most', async () => {
  const { typed, state, ready } = watched();
  const { q, win } = await ready;
  for (let attempt = 1; attempt <= 3; attempt++) {
    await q.deliverDue([win()]);
    assert.equal(typed.length, attempt);
    state.box = 'say a'; // the Enter didn't take
    const w = win();
    await q.confirmDeliveries([w]);
    assert.equal(state.box, '', 'the box is emptied, not left typed-but-unsent');
    assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b'], 'still owed, first in line');
    assert.equal(w.queued, 2, 'the session shows it queued again');
  }
  // A fourth time stuck: left in the box, in plain sight, rather than typed forever.
  await q.deliverDue([win()]);
  state.box = 'say a';
  await q.confirmDeliveries([win()]);
  assert.equal(state.box, 'say a');
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
  assert.equal(state.cleared, 3);
  assert.deepEqual(typed, ['say a', 'say a', 'say a', 'say a']);
});

test('a box that couldn’t be emptied keeps the follow-up where it is, never typed on top of', async () => {
  const { typed, state, ready } = watched({ clearInput: async () => false });
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  state.box = 'say a';
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
  assert.deepEqual(typed, ['say a']);
});

test('the box holds what ah typed however Claude Code shows it', () => {
  assert.ok(boxHolds('say a', 'say a'));
  assert.ok(boxHolds('Why does the session keep resta rting?', 'Why does the session keep restarting?'), 'wrapped mid-word');
  assert.ok(boxHolds('[Pasted text #1 +12 lines]', 'a\nlong\npaste'));
  assert.ok(boxHolds('[Image #1] what is this?', '/home/me/.cache/ah/uploads/x.png what is this?'));
  assert.ok(boxHolds('[Image #1] [Image #2] look', '~/a.png ~/b.jpg look'));
  assert.ok(!boxHolds('say a and more', 'say a'));
  assert.ok(!boxHolds('something else', 'say a'));
  assert.ok(!boxHolds('[Image #1]', ''));
});

test('a busy session is not judged; one whose transcript is being written gets nothing typed', async () => {
  const { typed, state, ready } = watched();
  const { q, win } = await ready;
  state.writing = true;
  await q.deliverDue([win()]);
  assert.deepEqual(typed, [], 'a turn of its own is starting');
  state.writing = false;
  await q.deliverDue([win()]);
  await q.confirmDeliveries([{ ...win(), status: 'busy' }]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
});

test("send now's recovery puts an unseen delivery back first; a seen one stays delivered", async () => {
  const { state, ready } = watched();
  const { q, win } = await ready;
  await q.deliverDue([win()]);
  const back = await q.recover('u1');
  assert.equal(back?.id, 'a');
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b']);
  await q.deliverDue([win()]);
  state.landed = true;
  assert.equal(await q.recover('u1'), null);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
});

test('a message being settled is on its way until it is queued again, shown as not sent, or in the conversation', async () => {
  const seen: string[] = [];
  const at = () => `${q.delivering('u1')?.id === 'a' ? 'on its way' : ''}${q.items('u1').some((i) => i.id === 'a') ? 'queued' : ''}${q.unsent('u1').some((i) => i.id === 'a') ? 'not sent' : ''}`;
  let there = false;
  let ready = false;
  const { q, win } = await setup(async () => {}, {
    transcriptMark: async () => ({ file: '/t', size: 0 }) as any,
    // Reading the conversation takes a while; whoever looks meanwhile is told where it is.
    landed: each(async () => {
      await new Promise((r) => setTimeout(r, 5));
      if (ready) seen.push(at());
      return there;
    }),
    moved: () => void (ready && seen.push(at())),
  });
  ready = true;
  const settle = async () => {
    await q.deliverDue([win()]);
    seen.length = 0;
    await q.recover('u1');
    return seen.map((s) => s || 'nowhere');
  };
  assert.ok(!(await settle()).includes('nowhere'), `typed again: ${JSON.stringify(seen)}`);
  assert.equal(at(), 'queued');
  assert.ok(!(await settle()).includes('nowhere'), `given up on: ${JSON.stringify(seen)}`);
  assert.equal(at(), 'not sent');
  // One that got there is on its way until that's known, then in the conversation.
  await q.sendAgain('u1', 'a');
  there = true;
  assert.equal((await settle())[0], 'on its way');
  assert.equal(at(), '');
});

test('slash commands are not watched (they answer on screen)', async () => {
  const { ready } = watched();
  const { q, win } = await ready;
  q.clear('u1');
  q.enqueue('u1', { id: 'm', text: '/model opus', enter: true, at: 0 });
  q.enqueue('u1', { id: 'b', text: 'say b', enter: true, at: 0 });
  await q.deliverDue([win()]);
  assert.equal(await q.recover('u1'), null);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
});

test('a follow-up stays queued (on disk) through the turn snapshot: a restart then can’t lose it', async () => {
  const during: string[][] = [];
  let registry: Registry | undefined;
  const { q, win } = await setup(async () => {}, {
    captureTurnStart: async () => {
      during.push(q.items('u1').map((i) => i.id));
      during.push(((registry!.get('u1')?.meta['ah.queue'] as QueueItem[]) ?? []).map((i) => i.id));
    },
  });
  registry = (q as unknown as { registry: Registry }).registry;
  await q.deliverDue([win()]);
  assert.deepEqual(during, [['a', 'b'], ['a', 'b']], 'still first in line, in memory and in the record, while the snapshot runs');
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b'], 'then typed and gone');
});

test('the delivered-ids ledger keeps the newest, once each', async () => {
  const { withDelivered, DELIVERED_KEEP } = await import('./queue.ts');
  assert.deepEqual(withDelivered([], 'a'), ['a']);
  assert.deepEqual(withDelivered(['a', 'b'], 'a'), ['b', 'a'], 'asked again: newest, not twice');
  const full = Array.from({ length: DELIVERED_KEEP }, (_, i) => `m${i}`);
  const next = withDelivered(full, 'new');
  assert.equal(next.length, DELIVERED_KEEP);
  assert.equal(next[0], 'm1', 'the oldest goes');
  assert.equal(next.at(-1), 'new');
});

test('a delivered follow-up its sender named is remembered by id, in the record; others aren’t', async () => {
  const { q, win } = await setup(async () => {});
  for (const id of ['a', 'b']) q.take('u1', id);
  q.enqueue('u1', { id: 'job-run-1', text: 'go', enter: true, at: 0, named: true });
  q.enqueue('u1', { id: 'r4nd0m01', text: 'hi', enter: true, at: 0 });
  q.enqueue('u1', { id: 'job-run-2', text: 'more', enter: true, at: 0, named: true });
  assert.equal(q.whereIs('u1', 'job-run-1'), 'queued');
  await q.deliverDue([win()]);
  await q.deliverDue([win()]);
  assert.equal(q.wasDelivered('u1', 'job-run-1'), true);
  assert.equal(q.wasDelivered('u1', 'r4nd0m01'), false, 'an id ah made up takes no room in the ledger');
  assert.equal(q.wasDelivered('u1', 'job-run-2'), false, 'still queued');
  // Whether it's a turn yet: not while it's queued, nor typed in with its conversation not having it.
  assert.deepEqual(['job-run-1', 'job-run-2', 'never'].map((id) => q.waits('u1', id)), [false, true, false]);
  q.delivered('u1', { id: 'job-run-3', text: 'and this', enter: true, at: 0, named: true }, { file: '/c.jsonl', size: 0 } as never);
  assert.deepEqual([q.wasDelivered('u1', 'job-run-3'), q.waits('u1', 'job-run-3')], [true, true]);
  assert.deepEqual(['job-run-1', 'job-run-2', 'nope'].map((id) => q.whereIs('u1', id)), ['delivered', 'queued', null]);
  // In hand, on its way to the agent; and taken out by you.
  q.take('u1', 'job-run-2');
  assert.equal(q.whereIs('u1', 'job-run-2'), 'queued');
  q.typed('u1');
  q.enqueue('u1', { id: 'job-run-4', text: 'no', enter: true, at: 0, named: true });
  q.clear('u1', 'job-run-4');
  assert.equal(q.whereIs('u1', 'job-run-4'), null);
});

test('a queue that isn’t going in says why, and since when its oldest message has waited', async () => {
  const state = { writing: false, gone: false };
  const { q, win } = await setup(async () => {}, { writing: async () => state.writing, agentGone: () => state.gone });
  q.clear('u1');
  q.enqueue('u1', { id: 'a', text: 'say a', enter: true, at: 1000 });
  q.enqueue('u1', { id: 'b', text: 'say b', enter: true, at: 2000 });
  const held = async (w: any) => {
    await q.deliverDue([w]);
    return w.queueHeld;
  };
  assert.deepEqual(await held({ ...win(), status: 'busy' }), { reason: 'working', since: 1000 });
  assert.deepEqual(await held({ ...win(), status: 'waiting', ask: { kind: 'permission' } }), { reason: 'prompt', since: 1000 });
  assert.deepEqual(await held({ ...win(), status: 'waiting', ask: { kind: 'gate', gate: { kind: 'trust' } } }), { reason: 'gate', since: 1000 });
  assert.deepEqual(await held({ ...win(), createdAt: Math.floor(Date.now() / 1000) }), { reason: 'starting', since: 1000 });
  state.gone = true;
  assert.deepEqual(await held(win()), { reason: 'agent-gone', since: 1000 });
  state.gone = false;
  state.writing = true;
  assert.deepEqual(await held(win()), { reason: 'working', since: 1000 }, 'a turn of its own is starting');
  state.writing = false;
  // Idle: the first goes in, and what's left waits for the turn it starts, from when it was queued.
  const w = win();
  await q.deliverDue([w]);
  assert.deepEqual(w.queueHeld, { reason: 'working', since: 2000 });
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
  q.clear('u1');
  assert.equal(await held({ ...win(), queued: 0 }), null, 'nothing queued, nothing held');
});

test('at a usage limit what you say goes in ahead of what waits for the reset, in the order you said it', async () => {
  const typed: string[] = [];
  const { q, win } = await setup(async (_id, text) => void typed.push(text as string), { limited: () => true });
  const order = () => q.items('u1').map((i) => i.id);
  for (const id of ['c', 'd']) q.enqueue('u1', { id, text: `say ${id}`, enter: true, at: 1, past: true });
  q.enqueue('u1', { id: 'e', text: 'say e', enter: true, at: 2 });
  assert.deepEqual(order(), ['c', 'd', 'a', 'b', 'e']);
  let w = win();
  for (let i = 0; i < 4; i++) await q.deliverDue([(w = win())]);
  assert.deepEqual([typed, order(), w.queueHeld?.reason], [['say c', 'say d'], ['a', 'b', 'e'], 'limit']);
});

test('what is put in front of your words goes in right before them, at a usage limit too', async () => {
  const typed: string[] = [];
  const { q, win } = await setup(async (_id, text) => void typed.push(text as string), { limited: () => true });
  const order = () => q.items('u1').map((i) => i.id);
  // As core tells an agent that its checkout's setup failed: the note in front of all, then what you said.
  q.enqueue('u1', { id: 'note', text: 'the setup failed', enter: true, at: 1, past: true }, true);
  q.enqueue('u1', { id: 'yours', text: 'build it', enter: true, at: 1, past: true });
  assert.deepEqual(order(), ['note', 'yours', 'a', 'b']);
  for (let i = 0; i < 4; i++) await q.deliverDue([win()]);
  assert.deepEqual([typed, order()], [['the setup failed', 'build it'], ['a', 'b']]);
});

test('at its agent’s usage limit a queue waits, but for a message that takes it to another model', async () => {
  let limited = true;
  const typed: unknown[] = [];
  const { q, win } = await setup(async (_id, text) => void typed.push(text), { limited: () => limited });
  const at = win();
  await q.deliverDue([at]);
  assert.deepEqual([typed, at.queueHeld?.reason], [[], 'limit']);
  assert.equal(holdWords('limit'), 'Its agent is at its usage limit');
  limited = false;
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a'], 'over');
  limited = true;
  q.clear('u1');
  q.enqueue('u1', { id: 'c', text: 'on Haiku', enter: true, at: 0, launchChange: { model: 'haiku' } });
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a', 'on Haiku'], 'the limit may be the other model’s');
});

test('a message for an agent that is coming up waits for that, though its screen moves as a turn’s does', async () => {
  let up = false;
  const { q, win } = await setup(async () => {
    if (!up) throw new PasteError('not at its prompt', false);
  }, { comingUp: async () => !up });
  const why = async (status: string) => {
    const w = { ...win(), status };
    await q.deliverDue([w]);
    return w.queueHeld?.reason;
  };
  assert.equal(await why('busy'), 'starting', 'its screen moves');
  assert.equal(await why('waiting'), 'prompt', 'a question is still that');
  assert.equal(await why('idle'), 'starting', 'quiet, and not at its prompt');
  up = true;
  assert.equal(await why('busy'), 'working');
  assert.equal(await why('idle'), 'working', 'the first is in, the second waits for its turn');
});

test('a delivery not yet seen in the conversation holds the next one: confirming', async () => {
  const { q, win } = await setup(async () => {}, { transcriptMark: async () => ({ adapter: 'claude', file: '/x', size: 0, seq: 0, at: 0 }) });
  await q.deliverDue([win()]);
  const w = win();
  await q.deliverDue([w]);
  assert.equal(w.queueHeld?.reason, 'confirming');
});

/** Time stands still: a message a second short of `maxWait` stays that, however slow the machine. */
const holdClock = (t: TestContext) => t.mock.timers.enable({ apis: ['Date'], now: Date.now() });

/** A busy session whose agent takes messages mid-turn (Claude Code), its oldest message `age` seconds old. */
async function midTurnSetup(opts: { age: number; block?: () => 'covered' | 'unread' | { by: string } | null; maxWait?: number; box?: string | null; midTurn?: boolean; text?: string; landed?: (text: string) => boolean; holding?: () => Promise<boolean>; said?: { steps: number; held?: boolean } }) {
  let clears = 0;
  let presses = 0;
  const typed: string[] = [];
  const turns: string[] = [];
  const env = { box: opts.box === undefined ? '' : opts.box, asks: false };
  const { q, win, restart } = await setup(async (_id, text) => void typed.push(text as string), {
    asks: async () => env.asks,
    ...(opts.block ? { asksFirst: async () => opts.block!() } : {}),
    midTurn: () => opts.midTurn ?? true,
    ...(opts.holding ? { holding: opts.holding } : {}),
    maxWait: () => opts.maxWait ?? 600,
    inputBox: async () => env.box,
    captureTurnStart: async (_uid, text) => void turns.push(text),
    transcriptMark: async () => ({ adapter: 'claude', file: '/x', size: 0, seq: 0, at: 0 }),
    clearInput: async () => ((clears++, env.box = ''), true),
    press: async () => !!++presses,
    ...(opts.landed ? { landed: each(opts.landed) } : {}),
    ...(opts.said ? { landed: async (_uid, sought) => sought.map(() => ({ landed: 'no' as const, ...opts.said })) } : {}),
  });
  q.clear('u1');
  const at = Math.floor(Date.now() / 1000) - opts.age;
  q.enqueue('u1', { id: 'a', text: opts.text ?? 'look at the failing check', enter: true, at });
  q.enqueue('u1', { id: 'b', text: 'and then the docs', enter: true, at: at + 1 });
  const busy = () => ({ ...win(), status: 'busy' });
  return { q, busy, typed, turns, env, restart, cleared: () => clears, pressed: () => presses };
}

test("mid-turn: a box ah can't read with nothing over it isn't said to be covered: the Esc that advises would stop the turn", async (t) => {
  holdClock(t);
  let block: 'covered' | 'unread' | { by: string } | null = null;
  const { q, busy, typed } = await midTurnSetup({ age: 700, box: null, block: () => block });
  const w = busy();
  await q.deliverDue([w]);
  assert.equal(w.queueHeld?.reason, 'working');
  block = 'unread';
  await q.deliverDue([w]);
  assert.equal(w.queueHeld?.reason, 'working', 'no word of a minute: it goes as the turn ends');
  block = 'covered';
  await q.deliverDue([w]);
  assert.deepEqual([typed, w.queueHeld?.reason], [[], 'covered']);
  block = { by: 'nvim' };
  await q.deliverDue([w]);
  assert.deepEqual([typed, w.queueHeld?.reason, w.queueHeld?.by], [[], 'covered', 'nvim']);
  assert.equal(holdWords('covered', 'nvim'), 'Close nvim in its terminal, then it goes');
});

test("left in the box by an ah that stopped before its Enter: the next one presses it, once; not over text of yours", async (t) => {
  holdClock(t);
  const { q, busy, typed, env, restart, pressed } = await midTurnSetup({ age: 700 });
  await q.deliverDue([busy()]);
  assert.equal(typed.length, 2);
  env.box = 'look at the failing check';
  await q.confirmDeliveries([busy()]);
  assert.equal(pressed(), 0, 'this ah pressed its own');
  for (const yours of ['look at the failing check, no wait', '[Pasted text #1 +2 lines]', '']) {
    env.box = yours;
    await restart().confirmDeliveries([busy()]);
    assert.equal(pressed(), 0, `yours, or nothing: ${yours}`);
  }
  // A request, or a screen over the box, then the box.
  env.asks = true;
  env.box = 'look at the failing check';
  const next = restart();
  await next.confirmDeliveries([busy()]);
  assert.equal(pressed(), 0, 'it would answer the request');
  env.asks = false;
  const looks = async (box: string | null) => {
    env.box = box;
    ((next as any).unconfirmed.get('u1') as any).lookedAt = 0;
    await next.confirmDeliveries([busy()]);
    return pressed();
  };
  assert.equal(await looks(null), 0);
  assert.equal(await looks('look at the failing check'), 1);
  assert.equal(await looks('look at the failing check'), 1, 'once');
  assert.equal(typed.length, 2, 'and not typed again');
});

test('a message that waited past maxWait goes into the running turn, for an agent that takes it there', async (t) => {
  holdClock(t);
  const { q, busy, typed, turns } = await midTurnSetup({ age: 600 });
  const w = busy();
  await q.deliverDue([w]);
  assert.deepEqual(typed, ['look at the failing check']);
  assert.deepEqual(turns, [], 'no new turn: no turn snapshot');
  assert.deepEqual(q.items('u1').map((i) => i.id), ['b']);
  assert.deepEqual(w.queueHeld?.reason, 'working', 'one that hasn’t waited so long waits for the turn');
  assert.equal(w.status, 'busy');
  assert.equal(q.watched('u1')?.id, 'a', 'watched like any delivery');
});

test('mid-turn: each that waited too long goes in, whether or not the conversation has the ones before it', async (t) => {
  holdClock(t);
  const seen = new Set<string>();
  const { q, busy, typed, restart } = await midTurnSetup({ age: 700, landed: (text) => seen.has(text) });
  await q.deliverDue([busy()]);
  assert.deepEqual(typed, ['look at the failing check', 'and then the docs']);
  assert.deepEqual(q.watchedDelivery('u1')?.sought.map((x) => x.text), ['look at the failing check', 'and then the docs'], 'both owed, in order');
  // ah restarts: it still knows both.
  const after = restart();
  assert.equal(after.watchedDelivery('u1')?.sought.length, 2);
  // One is there by now: that one is done while the turn runs on, the other stays watched, and one more joins it.
  seen.add('look at the failing check');
  after.enqueue('u1', { id: 'c', text: 'and the tests', enter: true, at: 1 });
  await after.confirmDeliveries([busy()]);
  assert.deepEqual(after.watchedDelivery('u1')?.sought.map((x) => x.text), ['and then the docs']);
  await after.deliverDue([{ ...busy(), queued: 1 }]);
  assert.deepEqual(typed.slice(2), ['and the tests']);
  // The turn ends without them: both go back in line, in order, once each.
  await after.confirmDeliveries([{ ...busy(), status: 'idle' }]);
  assert.deepEqual(after.items('u1').map((i) => i.id), ['b', 'c']);
  assert.equal(after.watching('u1'), false);
});

test('mid-turn: one the agent went on without for several tool calls goes back in line, out of its box if it sat there', async (t) => {
  holdClock(t);
  const said = { steps: 0, held: false as boolean | undefined };
  const { q, busy, env, cleared } = await midTurnSetup({ age: 700, said });
  const waiting = q.items('u1');
  let cleans = 0;
  for (const { box, steps, held, back } of [
    { box: '', steps: 3, back: ['a', 'b'] },
    { box: '', steps: 2, back: [] },
    { box: 'look at the failing check', steps: 3, back: ['a', 'b'] },
    { box: 'somebody’s own words', steps: 3, back: [] },
    { box: null, steps: 3, back: [] },
    { box: '', steps: 10, held: true, back: [] },
  ]) {
    q.clear('u1');
    q.forget('u1');
    for (const item of waiting) q.enqueue('u1', item);
    Object.assign(said, { steps, held });
    env.box = '';
    await q.deliverDue([{ ...busy(), queued: 2 }]);
    assert.equal(q.items('u1').length, 0, 'typed in');
    env.box = box;
    await q.confirmDeliveries([busy()]);
    assert.deepEqual(q.items('u1').map((i) => i.id), back, JSON.stringify({ box, steps }));
    assert.equal(q.watching('u1'), !back.length, 'in one place');
    assert.equal(cleared(), (cleans += box === 'look at the failing check' ? 1 : 0), 'only ah’s own is taken out');
  }
});

test('mid-turn: what the agent says it still holds is neither typed again nor given up', async (t) => {
  holdClock(t);
  let holding = true;
  const { q, busy, typed } = await midTurnSetup({ age: 700, landed: () => false, holding: async () => holding });
  await q.deliverDue([busy()]);
  for (let i = 0; i < 3; i++) await q.confirmDeliveries([{ ...busy(), status: 'idle' }]);
  assert.deepEqual([q.items('u1').length, q.unsent('u1').length, typed.length], [0, 0, 2]);
  holding = false;
  await q.confirmDeliveries([{ ...busy(), status: 'idle' }]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['a', 'b']);
});

test('mid-turn: other sessions’ messages behind one that waited too long go in with it; yours that hasn’t keeps its turn', async (ctx) => {
  holdClock(ctx);
  const { q, busy, typed, env } = await midTurnSetup({ age: 700 });
  q.clear('u1');
  const t = Math.floor(Date.now() / 1000);
  const from = (id: string, at: number): QueueItem => ({ id, text: wrapMessage({ kind: 'message', session: 'c', title: 'Chief', role: 'chief' }, `report ${id}`), enter: true, at });
  for (const item of [from('c1', t - 700), from('c2', t - 5), { id: 'm', text: 'mine', enter: true, at: t - 4 }, from('c3', t - 3)]) q.enqueue('u1', item);
  // Text left in its box: nothing goes in, and that's why.
  env.box = 'half a thought';
  const w = { ...busy(), queued: 4 };
  await q.deliverDue([w]);
  assert.deepEqual([typed, w.queueHeld], [[], { reason: 'box', since: t - 700 }]);
  env.box = null;
  await q.deliverDue([w]);
  assert.deepEqual([typed, w.queueHeld?.reason], [[], 'covered']);
  env.box = '';
  await q.deliverDue([w]);
  assert.deepEqual(typed.map((x) => x.match(/report \w+/)?.[0]), ['report c1', 'report c2']);
  assert.deepEqual([q.items('u1').map((i) => i.id), w.queueHeld?.reason], [['m', 'c3'], 'working']);
});

test('mid-turn: never before maxWait, never with maxWait 0, never for an agent that can’t take it', async (t) => {
  holdClock(t);
  for (const opts of [{ age: 599 }, { age: 99_999, maxWait: 0 }, { age: 99_999, midTurn: false }]) {
    const { q, busy, typed } = await midTurnSetup(opts);
    await q.deliverDue([busy()]);
    assert.deepEqual(typed, [], JSON.stringify(opts));
    assert.equal(q.items('u1').length, 2);
  }
});

test('mid-turn: never over your own typing in its box, into a dialog with no box, nor a slash command', async () => {
  for (const opts of [{ age: 700, box: 'half a thought' }, { age: 700, box: null }, { age: 700, text: '/compact' }]) {
    const { q, busy, typed } = await midTurnSetup(opts);
    await q.deliverDue([busy()]);
    assert.deepEqual(typed, [], JSON.stringify(opts));
    assert.equal(q.items('u1').length, 2);
  }
});

/** An idle session whose queue starts with other sessions' messages: c1, c2 from a Chief, then yours, then c3. */
async function drainSetup(opts: { midTurn?: boolean; boxes?: Array<string | null>; landed?: (text: string) => boolean; firstMine?: boolean } = {}) {
  const typed: string[] = [];
  const boxes = [...(opts.boxes ?? [])];
  const { q, win } = await setup(async (_id, text) => void typed.push(text as string), {
    midTurn: () => opts.midTurn ?? true,
    inputBox: async () => (boxes.length ? boxes.shift()! : ''),
    transcriptMark: async () => ({ adapter: 'claude', file: '/x', size: 0, seq: 0, at: 0 }),
    landed: each((text) => opts.landed?.(text) ?? true),
  });
  q.clear('u1');
  const chief = { kind: 'message', session: 'c', title: 'Chief', role: 'chief' } as const;
  const from = (id: string): QueueItem => ({ id, text: wrapMessage(chief, `report ${id}`), enter: true, at: 0 });
  if (opts.firstMine) q.enqueue('u1', { id: 'm0', text: 'mine first', enter: true, at: 0 });
  q.enqueue('u1', from('c1'));
  q.enqueue('u1', from('c2'));
  q.enqueue('u1', { id: 'm1', text: 'mine after', enter: true, at: 0 });
  q.enqueue('u1', from('c3'));
  const said = () => typed.map((t) => t.match(/report (\w+)|mine \w+/)![0]);
  return { q, win, said };
}

test('other sessions’ messages waiting together go in together, each as sent; yours and what came after keep their turn', async (t) => {
  holdClock(t);
  const { q, win, said } = await drainSetup();
  const w = win();
  await q.deliverDue([w]);
  assert.deepEqual(said(), ['report c1', 'report c2']);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['m1', 'c3']);
  assert.equal(w.queued, 2);
  assert.equal(q.watched('u1')?.id, 'c1');
});

test('drained together only for an agent that takes messages mid-turn, and only behind one of theirs', async () => {
  const one = await drainSetup({ midTurn: false });
  await one.q.deliverDue([one.win()]);
  assert.deepEqual(one.said(), ['report c1'], 'one a turn, as before');
  const mine = await drainSetup({ firstMine: true });
  await mine.q.deliverDue([mine.win()]);
  assert.deepEqual(mine.said(), ['mine first'], 'your message is its own turn');
});

test('boxHoldsOnly: ah’s messages handed back together are ah’s; with a word of somebody’s among them they aren’t', () => {
  const ours = ['report one:\nall green', 'report two'];
  assert.equal(boxHoldsOnly('report one: all green report two', ours), true);
  assert.equal(boxHoldsOnly('report two', ours), true);
  assert.equal(boxHoldsOnly('report one: all green my own words report two', ours), false);
  assert.equal(boxHoldsOnly('[Pasted text #1 +12 lines] report two', ours), true);
  assert.equal(boxHoldsOnly('[Pasted text #1 +12 lines] report one: all green report two', ours), false, 'a paste that is none of them');
  assert.equal(boxHoldsOnly('my own words', ours), false);
  assert.equal(boxHoldsOnly('my own words', []), false);
});

test('a box that doesn’t empty in time leaves the rest queued', async () => {
  const { q, win, said } = await drainSetup({ boxes: Array(15).fill('typing…') });
  await q.deliverDue([win()]);
  assert.deepEqual(said(), ['report c1']);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['c2', 'm1', 'c3']);
});

test('one typed in behind that the agent never took goes back in line, ahead of what came since', async (t) => {
  holdClock(t);
  const { q, win } = await drainSetup({ landed: (text) => !text.includes('report c2') });
  await q.deliverDue([win()]);
  q.enqueue('u1', { id: 'm2', text: 'mine later', enter: true, at: 0 });
  await q.confirmDeliveries([win()]);
  assert.deepEqual(q.items('u1').map((i) => i.id), ['c2', 'm1', 'c3', 'm2']);
  assert.equal(q.items('u1')[0].retyped, 1);
  assert.equal(q.watching('u1'), false, 'c1 was seen: done');
});

test('send now’s interrupt: what went in behind the watched one and never landed goes back too, in order', async () => {
  const { q, win } = await drainSetup({ landed: () => false });
  await q.deliverDue([win()]);
  const back = await q.recover('u1');
  assert.equal(back?.id, 'c1');
  assert.deepEqual(q.items('u1').map((i) => i.id), ['c1', 'c2', 'm1', 'c3']);
});

test('a delivery is on its way until the conversation has it, and still is after ah restarts', async () => {
  const { typed, state, ready } = watched();
  const { q, win, restart } = await ready;
  assert.equal(q.delivering('u1'), null, 'only queued');
  await q.deliverDue([win()]);
  assert.deepEqual(typed, ['say a']);
  assert.equal(q.delivering('u1')?.text, 'say a');
  const after = restart();
  assert.equal(after.delivering('u1')?.text, 'say a', 'kept in its record');
  // Never there: ah after the restart puts it back first in line, as it would have before.
  await after.confirmDeliveries([win()]);
  assert.deepEqual(after.items('u1').map((i) => i.id), ['a', 'b']);
  assert.equal(after.delivering('u1'), null, 'in one place');
  // Its turn runs on for minutes: seen there, it isn't on its way any more.
  await after.deliverDue([win()]);
  assert.equal(after.delivering('u1')?.text, 'say a');
  state.landed = true;
  await after.confirmDeliveries([{ ...win(), status: 'busy' }]);
  assert.equal(after.delivering('u1'), null);
});

/** A session with a real (Claude Code) conversation: `says` writes your turns to it, `typed` is what ah typed. */
async function talking(rt: Partial<QueueRuntime> = {}) {
  const file = join(tmpdir(), `ah-queue-talk-${process.pid}-${Math.random().toString(36).slice(2)}.jsonl`);
  writeFileSync(file, '');
  const typed: string[] = [];
  const s = await setup(async (_id, text) => void typed.push(text as string), {
    transcriptMark: () => markConversation('claude', file),
    landed: (_uid, sought) => findLanded(file, sought),
    ...rt,
  });
  s.q.clear('u1');
  const says = (...turns: string[]) => {
    for (const content of turns) appendFileSync(file, JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content } }) + '\n');
  };
  const ask = (id: string, text: string) => s.q.enqueue('u1', { id, text, enter: true, at: 0 });
  /** ah's passes, as a tick runs them: settle what went in, type what waits. */
  const ticks = async (n = 1, q = s.q) => {
    for (let i = 0; i < n; i++) {
      await q.confirmDeliveries([{ ...s.win(), queued: q.items('u1').length }]);
      await q.deliverDue([{ ...s.win(), queued: q.items('u1').length }]);
    }
  };
  const ids = (list: QueueItem[]) => list.map((i) => i.id);
  return { ...s, typed, says, ask, ticks, queued: () => ids(s.q.items('u1')), unsent: () => ids(s.q.unsent('u1')) };
}

test('where a message its sender named stands in the conversation is kept: seen at once, written late, or by the next ah', async () => {
  const { q, ask, ticks, says, unsent, restart } = await talking();
  const named = (id: string, text: string) => q.enqueue('u1', { id, text, enter: true, at: 0, named: true });
  says('run the tests');
  named('one', 'run the tests');
  await ticks();
  assert.equal(q.placeOf('u1', 'one'), null, 'the same words from before it are not it');
  says('run the tests');
  await ticks();
  const one = q.placeOf('u1', 'one')!;
  assert.ok(one.turn > 0);
  // Not seen, put back in line, and there after all.
  named('two', 'and the docs');
  await ticks(1);
  await ticks(1);
  says('and the docs');
  await ticks(2);
  assert.deepEqual(unsent(), []);
  assert.ok(q.placeOf('u1', 'two')!.turn > one.turn);
  // One nobody named isn't asked about.
  ask('three', 'and the site');
  await ticks();
  says('and the site');
  await ticks();
  assert.equal(q.placeOf('u1', 'three'), null);
  assert.deepEqual(restart().placeOf('u1', 'one'), one);
});

/** Where its conversation ends now. */
const talkingMark = (q: QueueManager, win: () => any) => q.markFor(win(), { id: 'x', text: 'Plan for the week', enter: true, at: 0 });

test('two that went in as one, a prompt handed back too late in front of the next: both there, neither shown nor typed again, across a restart', async () => {
  const [first, next] = ['Paint the fence green.', 'Then water the plants'];
  for (const again of [false, true]) {
    const { q, win, says, typed, ticks, restart } = await talking();
    const item: QueueItem = { id: 'n', text: next, enter: true, at: 0 };
    const mark = (await talkingMark(q, win))!;
    // As Send Now has it: typed in, the first one possibly in front of it...
    q.delivered('u1', { ...item, since: { mark, beside: first } }, mark);
    // ...and the first back in line, where its turn had only just begun.
    if (again) q.requeue('u1', { id: 'f', text: first, enter: true, at: 0, since: { mark, beside: next } });
    says(first + next);
    const after = restart();
    await ticks(3, after);
    assert.deepEqual([typed, after.items('u1'), after.unsent('u1'), after.watching('u1')], [[], [], [], false]);
  }
});

test("a turn that says more than the message doesn't confirm it: shown as not confirmed, never typed again unasked", async () => {
  const { q, ask, ticks, says, typed, queued, unsent, restart } = await talking();
  ask('m', 'merge PR #801');
  await ticks();
  says('Do not merge PR #801');
  await ticks(4);
  assert.deepEqual([typed, queued(), unsent(), q.watching('u1')], [['merge PR #801'], [], ['m'], false]);
  const after = restart();
  await ticks(3, after);
  assert.deepEqual([typed.length, after.unsent('u1').map((i) => i.id)], [1, ['m']], 'and after ah restarts');
  // Yours to send again; then its own turn is it.
  assert.equal(await q.sendAgain('u1', 'm'), 'queued');
  await ticks();
  assert.deepEqual(typed, ['merge PR #801', 'merge PR #801']);
  says('merge PR #801');
  await ticks();
  assert.deepEqual([queued(), unsent(), q.watching('u1')], [[], [], false]);
});

test('shown as not confirmed, it goes once its own turn is there', async () => {
  const { ask, ticks, says, unsent, typed } = await talking();
  ask('m', 'merge PR #801');
  await ticks();
  says('Do not merge PR #801');
  await ticks(2);
  assert.deepEqual(unsent(), ['m']);
  says('merge PR #801');
  await ticks();
  assert.deepEqual([unsent(), typed.length], [[], 1]);
});

// The owner's, 2026-12-25: shown by an ah that didn't know the rule for characters nobody sees, it
// still stood over the box after its text had arrived twice.
test('one shown before ah knew its turn when it saw it goes by itself: at the start, and while a turn runs', async () => {
  for (const status of ['idle', 'waiting', 'busy']) {
    const { q, registry: reg, says, typed, restart, win } = await talking();
    // As that ah left it: typed a second time, its mark where the conversation was before that.
    const mark = await talkingMark(q, win);
    assert.ok(mark);
    says('Plan for the week', 'something else since');
    reg.setMeta('u1', 'ah.unsent', [{ item: { id: 'old', text: 'Plan for\u2060 the week', enter: true, at: 0, retyped: 1 }, mark }]);
    const after = restart();
    assert.deepEqual(after.unsent('u1').map((i) => i.id), ['old']);
    const w = { ...win(), status } as any;
    await after.confirmDeliveries([w]);
    assert.deepEqual([after.unsent('u1'), w.unsent, after.items('u1'), typed], [[], 0, [], []], status);
    assert.equal(reg.get('u1')?.meta?.['ah.unsent'], undefined, 'and off the record');
  }
});

test('while a turn runs, what’s shown as not confirmed is looked for once a minute, not at every pass', async () => {
  let looked = 0;
  const { q, ask, ticks, says, win, unsent } = await talking();
  ask('m', 'merge PR #801');
  await ticks();
  says('Do not merge PR #801');
  await ticks(2);
  assert.deepEqual(unsent(), ['m']);
  const rt = (q as any).rt;
  const landed = rt.landed;
  rt.landed = (...a: unknown[]) => (looked++, landed(...a));
  (q as any).lookedAgain.clear();
  for (let i = 0; i < 5; i++) await q.confirmDeliveries([{ ...win(), status: 'busy' }]);
  assert.equal(looked, 1);
  says('merge PR #801');
  (q as any).lookedAgain.set('u1', Date.now() - 61_000);
  await q.confirmDeliveries([{ ...win(), status: 'busy' }]);
  assert.deepEqual([looked, unsent()], [2, []]);
});

test('the same words sent twice: the turn of one is no proof of the other, before or after a restart', async () => {
  const { q, ask, ticks, says, typed, queued, unsent, restart } = await talking();
  ask('one', 'run the tests');
  await ticks(4);
  assert.deepEqual([typed.length, unsent()], [2, ['one']], 'typed twice, never seen');
  ask('two', 'run the tests');
  await ticks();
  says('run the tests');
  await ticks(3);
  assert.deepEqual([typed.length, queued(), unsent(), q.watching('u1')], [3, [], ['one'], false]);
  const after = restart();
  await ticks(2, after);
  assert.deepEqual(after.unsent('u1').map((i) => i.id), ['one']);
  says('run the tests');
  await ticks(1, after);
  assert.deepEqual(after.unsent('u1'), []);
});

test('a conversation written late: a message about to be typed again that is there by now is done', async () => {
  const { q, win, ask, ticks, says, typed, queued, unsent } = await talking();
  ask('m', 'run the tests');
  await ticks();
  await q.confirmDeliveries([win()]);
  assert.deepEqual(queued(), ['m'], 'never seen: to be typed again');
  says('run the tests');
  await ticks(2);
  assert.deepEqual([typed.length, queued(), unsent()], [1, [], []]);
  // Written later still, once it was typed again: that turn is this message all the same.
  ask('n', 'and the docs');
  await ticks();
  await q.confirmDeliveries([win()]);
  await q.deliverDue([win()]);
  assert.equal(typed.length, 3);
  says('and the docs');
  await ticks();
  assert.deepEqual([typed.length, queued(), unsent(), q.watching('u1')], [3, [], [], false]);
});

test('identical messages of a session typed in together need a turn each; the one without goes back in line', async (t) => {
  holdClock(t);
  const { q, ticks, says, typed, queued, ask } = await talking({ midTurn: () => true });
  const report = wrapMessage({ kind: 'message', session: 'c', title: 'Chief', role: 'chief' }, 'check the build');
  ask('c1', report);
  ask('c2', report);
  await ticks();
  assert.equal(typed.length, 2);
  says(report);
  await q.confirmDeliveries([{ uid: 'u1', id: '@1', agent: 'claude', status: 'idle', queued: 0, createdAt: 0 } as any]);
  assert.deepEqual([queued(), q.watching('u1')], [['c2'], false]);
  await ticks();
  assert.equal(typed.length, 3, 'the turn there was the first one: typed again');
});

test('messages of a session its agent joined into one turn are all there', async (t) => {
  holdClock(t);
  const { ask, ticks, says, typed, queued, unsent, q } = await talking({ midTurn: () => true });
  const report = (n: number) => wrapMessage({ kind: 'message', session: 'c', title: 'Chief', role: 'chief' }, `report ${n}`);
  ask('c1', report(1));
  ask('c2', report(2));
  await ticks();
  says(`${report(1)}\n${report(2)}`);
  await ticks(2);
  assert.deepEqual([typed.length, queued(), unsent(), q.watching('u1')], [2, [], [], false]);
});

test('a pasted text whose invisible characters the agent left out arrived: confirmed, and typed once', async () => {
  const { q, ask, ticks, says, typed, queued, unsent } = await talking();
  ask('m', 'Shopping\u2060 list\n\ttwo pears\u200b');
  await ticks();
  says('<pasted_content id="1a">\nShopping list\n\ttwo pears\n</pasted_content id="1a">');
  await ticks(3);
  assert.deepEqual([typed.length, queued(), unsent(), q.watching('u1')], [1, [], [], false]);
  // Its box shows it without them too.
  assert.equal(boxHolds('Shopping list two pears', 'Shopping\u2060 list\n\ttwo pears\u200b'), true);
});

test('a turn that could be the message is enough not to type it again, however little is off', async () => {
  const { ask, ticks, says, typed, queued, unsent } = await talking();
  ask('m', 'Say what\u2019s wrong \u2192 then fix it');
  await ticks();
  says("Say what's wrong -> then fix it");
  await ticks(4);
  assert.deepEqual([typed.length, queued(), unsent()], [1, [], ['m']]);
});

test('all sessions share the time one pass types for: what is left goes in with the next', async () => {
  const typed: string[] = [];
  const { q, win, registry } = await setup(async (id, text) => {
    typed.push(`${id} ${(text as string).match(/report (\w+)/)![1]}`);
    await new Promise((r) => setTimeout(r, 1500));
  }, { midTurn: () => true, maxWait: () => 600, transcriptMark: async () => ({ adapter: 'claude', file: '/x', size: 0, seq: 0, at: 0 }) });
  const at = Math.floor(Date.now() / 1000) - 700;
  const uids = ['s1', 's2', 's3'];
  for (const uid of uids) registry.starting(uid, { harness: 'claude', harnessId: uid, cwd: '/tmp', title: uid, tmux: { session: 's', windowId: `@${uid}` } });
  for (const uid of uids) for (let i = 1; i <= 4; i++) q.enqueue(uid, { id: `${uid}${i}`, text: wrapMessage({ kind: 'message', session: 'c', title: 'Chief', role: 'chief' }, `report ${uid}${i}`), enter: true, at });
  const views = () => uids.map((uid) => ({ ...win(), uid, id: `@${uid}`, status: 'busy', queued: q.items(uid).length }));
  const t = Date.now();
  await q.deliverDue(views());
  assert.ok(Date.now() - t < 12_000, `one pass took ${Date.now() - t} ms`);
  assert.deepEqual(uids.map((uid) => typed.some((x) => x.startsWith(`@${uid}`))), [true, true, true], 'each session’s oldest goes in');
  for (let i = 0; i < 4; i++) await q.deliverDue(views());
  assert.equal(typed.length, 12);
});

test('what’s left in a box is told from your own words that only have it in them', () => {
  const rows = (...r: string[]) => r;
  // Long enough to be nobody else's.
  assert.equal(leftStands(rows('well merge the', 'notes but wait'), 'merge the notes'), true);
  assert.equal(leftStands(rows('merge the other notes'), 'merge the notes'), false);
  // Short: at the start or the end, or alone on a line.
  for (const box of [rows('ok but wait'), rows('and then ok'), rows('look at this', 'ok', 'and that')]) assert.equal(leftStands(box, 'ok'), true, box.join('/'));
  for (const box of [rows('look at this'), rows('a token here'), rows('look at the book'), rows('okay then'), rows('')]) assert.equal(leftStands(box, 'ok'), false, box.join('/'));
});

test('a message is seen on a screen by its end, whatever frame it stands in', () => {
  const screen = '╭──────────╮\n│ > merge the │\n│ notes now   │\n╰──────────╯\n  ? for help';
  assert.equal(showsEnd(screen, 'merge the notes now'), true);
  assert.equal(showsEnd(screen, `${'before it\n'.repeat(80)}merge the notes now`), false, 'more of it than shows');
  assert.equal(showsEnd('… rows above\n│ of the forty-two notes to merge by noon │', `${'x'.repeat(9000)} of the forty-two notes to merge by noon`), false);
  assert.equal(showsEnd('│ and all of the forty-two long notes to merge by noon │', `${'x'.repeat(9000)} and all of the forty-two long notes to merge by noon`), true, 'its last forty are there');
  assert.equal(showsEnd(screen, 'and now the tests'), false);
});

test('each message watched for is in hand, not only the first', async () => {
  const { q } = await setup(async () => {});
  const item = (id: string): QueueItem => ({ id, text: `say ${id}`, enter: true, at: 0 });
  const mark = { adapter: 'claude', file: '/tmp/c1.jsonl', size: 0, seq: 0, at: 0 } as Parameters<typeof q.join>[2];
  for (const id of ['a', 'b', 'c']) q.join('u1', item(id), mark);
  assert.deepEqual(['a', 'b', 'c', 'd'].map((id) => q.inHand('u1', id)), [true, true, true, false]);
});

// ---------- whether a message may have gone in, for whoever would say it again (docs/spec/13-conductor.md)

/** One message its sender named, first in line. */
async function named(paste: () => Promise<void>, rt: Partial<QueueRuntime> = {}) {
  const b = await setup(paste, { transcriptMark: async () => ({ adapter: 'claude', file: '/c1.jsonl', size: 7, seq: 0, at: 5, conversation: 'c1' }), ...rt });
  for (const { id } of b.q.items('u1')) b.q.clear('u1', id);
  b.q.enqueue('u1', { id: 'run-1', named: true, text: 'Run the checks', enter: true, at: 0 });
  return { ...b, known: () => [b.q.waits('u1', 'run-1'), b.q.wentIn('u1', 'run-1'), b.q.intoOf('u1', 'run-1')] };
}
const INTO = { conversation: 'c1', at: 5, size: 7 };

test('a message that only waits never went in; typed in, it may have, and into which conversation is kept with the session', async () => {
  const b = await named(async () => {});
  assert.deepEqual(b.known(), [true, false, null]);
  await b.q.deliverDue([b.win()]);
  assert.deepEqual(b.known(), [true, true, INTO]);
  assert.deepEqual(b.restart().intoOf('u1', 'run-1'), INTO, 'after a restart too');
  // Its window closed before the conversation had it.
  b.q.forget('u1');
  assert.deepEqual(b.known(), [false, true, INTO]);
});

test('in a conversation its agent keeps in a store of its own, how long it was is counted in entries, as jobs read it', async () => {
  const b = await named(async () => {}, { transcriptMark: async () => ({ adapter: 'opencode', file: '/store.db', size: 0, seq: 4, at: 5, conversation: 'c1' }) });
  await b.q.deliverDue([b.win()]);
  assert.deepEqual(b.q.intoOf('u1', 'run-1'), { conversation: 'c1', at: 5, size: 5 });
});

test('typing that failed before a letter of it was in: it waits as before; halfway, it may have gone in', async () => {
  for (const [typed, went] of [[false, null], [true, INTO]] as const) {
    const b = await named(async () => {
      throw new PasteError('tmux went away', typed);
    });
    await b.q.deliverDue([b.win()]);
    assert.deepEqual(b.known(), [true, typed, went]);
  }
});

test('its words still in the box, it’s taken back out and never went in; gone from the box and not in its conversation, it may have', async () => {
  let box = 'Run the checks';
  const b = await named(async () => {}, { inputBox: async () => box });
  await b.q.deliverDue([b.win()]);
  await b.q.confirmDeliveries([b.win()]);
  assert.deepEqual([b.q.items('u1').length, ...b.known()], [1, true, false, null]);
  await b.q.deliverDue([b.win()]);
  box = '';
  await b.q.confirmDeliveries([b.win()]);
  assert.deepEqual([b.q.items('u1').map((i) => i.retyped), ...b.known()], [[1], true, true, INTO]);
});

test('its session gone on in another conversation, and in neither: not typed again, unless its words stand in the box', async () => {
  for (const box of ['', 'Run the checks']) {
    const pasted: number[] = [];
    const b = await named(async () => void pasted.push(1), { inputBox: async () => box, landed: async (_uid, sought) => sought.map(() => ({ landed: 'unsure', elsewhere: true })) });
    await b.q.deliverDue([b.win()]);
    await b.q.confirmDeliveries([b.win()]);
    await b.q.deliverDue([b.win()]);
    assert.deepEqual([pasted.length, b.q.unsent('u1').length], box ? [2, 0] : [1, 1], box || 'an empty box');
  }
});

test('typed in before its agent said which conversation it’s in, a message is in the one it says next', async () => {
  const b = await named(async () => {}, { transcriptMark: async () => ({ adapter: 'claude', file: null, size: 0, seq: 0, at: 5 }) });
  const { harnessId } = b.registry.get('u1')!;
  b.registry.get('u1')!.harnessId = undefined;
  await b.q.deliverDue([b.win()]);
  assert.deepEqual(b.q.intoOf('u1', 'run-1'), { conversation: null, at: 5, size: 0 });
  b.registry.get('u1')!.harnessId = harnessId;
  b.q.intoOf('u1', 'run-1');
  b.registry.get('u1')!.harnessId = 'c2';
  assert.deepEqual(b.q.intoOf('u1', 'run-1'), { conversation: harnessId, at: 5, size: 0 }, 'not the one after it');
});

/** Its records can't be written, as with a full disk or a database another program holds; until it's said they can. */
function noSaving(registry: Registry): () => void {
  const real = (registry as any).persist;
  (registry as any).persist = async () => { throw new Error('database is locked'); };
  return () => void ((registry as any).persist = real);
}

test('a message whose leaving the queue could not be saved is not typed: on disk it would still wait, and go in twice after a restart', async () => {
  const typed: string[] = [];
  let [turns, sent] = [0, 0];
  const { q, win, registry } = await setup(async (_id, text) => void typed.push(text as string), {
    captureTurnStart: async () => void turns++,
    markSent: () => void sent++,
    notSent: () => void sent--,
    transcriptMark: async () => ({ adapter: 'claude', file: '/x', size: 0, seq: 0, at: 0 }),
  });
  await registry.written('u1');
  const before = q.items('u1').map((i) => i.id);
  const again = noSaving(registry);
  const w = win();
  for (let pass = 0; pass < 4; pass++) await q.deliverDue([w]);
  assert.deepEqual([typed, q.items('u1').map((i) => i.id), w.queued, w.queueHeld?.reason, q.watched('u1'), q.inHand('u1', before[0])], [[], before, before.length, 'unsaved', null, false]);
  assert.deepEqual([turns, sent], [1, 0], 'looked at once, not begun anew at every pass');
  assert.match(holdWords('unsaved'), /can't save right now/);
  again();
  await q.deliverDue([w]);
  assert.deepEqual([typed.length, q.items('u1').length], [1, before.length - 1]);
});

test('several going in together: the one whose leaving could not be saved stays first in line, and so does what is behind it', async () => {
  const typed: string[] = [];
  let again: (() => void) | undefined;
  const { q, win, registry } = await setup(async (_id, text) => {
    typed.push(text as string);
    again ??= noSaving(registry);
  }, { midTurn: () => true, maxWait: () => 600, transcriptMark: async () => ({ adapter: 'claude', file: '/x', size: 0, seq: 0, at: 0 }) });
  q.clear('u1');
  for (const id of ['r1', 'r2', 'r3']) q.enqueue('u1', { id, text: `report ${id}`, enter: true, at: Math.floor(Date.now() / 1000), from: { kind: 'message', session: id } } as QueueItem);
  const w = win();
  await q.deliverDue([w]);
  assert.deepEqual([typed, q.items('u1').map((i) => i.id)], [['report r1'], ['r2', 'r3']]);
  await q.deliverDue([{ ...win(), status: 'idle' }]);
  assert.equal(typed.length, 1);
  again!();
});

test('a message removed while its leaving is being saved is out for good, saved or not; put back, it goes on; the others are left alone', async (t) => {
  /** The first of two is in hand, its save hanging; `during` happens to the queue; then the save ends as said. */
  const run = async (saves: boolean, during: (q: QueueManager) => void, paste?: () => Promise<void>) => {
    const typed: string[] = [];
    const { q, win, registry } = await setup(async (_id, text) => { await paste?.(); typed.push(text as string); }, { transcriptMark: async () => ({ adapter: 'claude', file: '/x', size: 0, seq: 0, at: 0 }) });
    await registry.written('u1');
    const real = (registry as any).persist.bind(registry);
    let hangs!: () => void;
    const hanging = new Promise<void>((r) => (hangs = r));
    let end!: () => void;
    const ended = new Promise<void>((r) => (end = r));
    (registry as any).persist = async (...args: unknown[]) => {
      hangs();
      await ended;
      if (!saves) throw new Error('database is locked');
      return real(...args);
    };
    const w = win();
    const pass = q.deliverDue([w]);
    await hanging;
    assert.deepEqual([q.items('u1').map((i) => i.id), typed], [['b'], []], 'in hand, not typed');
    during(q);
    end();
    await pass;
    const left = q.items('u1').map((i) => i.id);
    assert.deepEqual([w.queued, q.inHand('u1', 'a') && !typed.length], [left.length, false]);
    (registry as any).persist = real;
    return [typed, left];
  };
  const ids = (list: QueueItem[]) => list.map((i) => i.id);
  for (const saves of [false, true]) await t.test(saves ? 'saved in the end' : 'not saved', async () => {
    assert.deepEqual(await run(saves, (q) => assert.deepEqual([ids(q.clear('u1', 'a')), ids(q.clear('u1', 'a'))], [['a'], []], 'said once')), [[], ['b']]);
    assert.deepEqual(await run(saves, (q) => assert.deepEqual(ids(q.clear('u1')), ['a', 'b'])), [[], []]);
    assert.deepEqual(await run(saves, (q) => { q.clear('u1', 'a'); assert.equal(q.restore('u1', 'a')?.id, 'a'); }), saves ? [['say a'], ['b']] : [[], ['a', 'b']]);
    assert.deepEqual(await run(saves, (q) => assert.deepEqual(ids(q.clear('u1', 'b')), ['b'])), saves ? [['say a'], []] : [[], ['a']]);
  });
  await t.test('put back after all is over', async () => {
    let q!: QueueManager;
    assert.deepEqual(await run(false, (x) => void (q = x).clear('u1', 'a')), [[], ['b']]);
    assert.equal(q.restore('u1', 'a')?.id, 'a');
    assert.deepEqual(ids(q.items('u1')), ['a', 'b']);
  });
  await t.test('removed as it was being typed, and nothing of it went in', async () => {
    let q!: QueueManager;
    const paste = async () => { assert.deepEqual(q.clear('u1', 'a'), [], 'too late to say it is out'); throw new PasteError('tmux went away', false); };
    assert.deepEqual(await run(true, (x) => void (q = x), paste), [[], ['b']]);
  });
});
