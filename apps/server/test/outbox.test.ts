// A send whose answer was lost, settled before its words come back to the box (web/outbox.ts):
// on a host that takes the send's id, by asking again under it; on one that doesn't, by what its
// queue and conversation show, where only proof counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, type HostApi } from '../web/api.ts';
import { landed, sendAgain, adopt, allOutgoing, isDelivering, misplaced } from '../web/outbox.ts';

const SENT = 1_800_000_000_000;
const turn = (text: string, at: number, from?: unknown) => ({ seq: 1, id: '1', role: 'user', step: 'message', at, parts: [{ type: 'text', text }], ...(from ? { from } : {}) });
const host = (o: { queue?: Array<{ id: string; text: string; at: number }>; feed?: unknown[] }) =>
  ({ queue: async () => o.queue ?? [], feedPage: async () => ({ entries: o.feed ?? [], hasOlder: false }) }) as unknown as HostApi;
const ask = (h: HostApi) => landed(h, 'u1', { text: 'yes, go ahead', at: SENT }, 1, 0);

test('without sendId: a turn written after the send with these words is proof', async () => {
  assert.equal(await ask(host({ feed: [turn('yes,  go ahead', SENT + 900)] })), 'sent');
});

test('without sendId: an earlier turn with the same words, or one without a time (grok), proves nothing', async () => {
  assert.equal(await ask(host({ feed: [turn('yes, go ahead', SENT - 4000)] })), null, 'said before, within seconds');
  assert.equal(await ask(host({ feed: [turn('yes, go ahead', 0)] })), null, 'grok writes at: 0 on every entry');
  assert.equal(await ask(host({ feed: [turn('yes, go ahead', SENT + 900, { kind: 'message', session: 'x' })] })), null, "another session's message");
});

test("without sendId: the host's own queue row with these words, queued since the send", async () => {
  // Its own id (not ours), its seconds.
  assert.equal(await ask(host({ queue: [{ id: 'a1b2c3d4', text: 'yes, go ahead', at: SENT / 1000 + 1 }] })), 'queued');
  assert.equal(await ask(host({ queue: [{ id: 'a1b2c3d4', text: 'yes, go ahead', at: SENT / 1000 - 600 }] })), null, 'queued long before');
  assert.equal(await ask(host({ queue: [{ id: 'a1b2c3d4', text: 'something else', at: SENT / 1000 + 1 }] })), null);
});

test('with sendId: asked again under the same id until the host answers; a refusal is thrown', async () => {
  const asked: Array<string | undefined> = [];
  let failures = 2;
  const flaky = { send: async (_uid: string, _text: string, _enter: boolean, id?: string) => {
    asked.push(id);
    if (failures-- > 0) throw new TypeError('Failed to fetch');
    return { outcome: 'delivered', windowId: '@1', resumed: false, queued: 0 };
  } } as unknown as HostApi;
  assert.equal((await sendAgain(flaky, 'u1', 'hi', 'out-1', 3, 0))?.outcome, 'delivered');
  assert.deepEqual(asked, ['out-1', 'out-1', 'out-1']);
  const down = { send: async () => { throw new TypeError('Failed to fetch'); } } as unknown as HostApi;
  assert.equal(await sendAgain(down, 'u1', 'hi', 'out-1', 3, 0), null);
  const refuses = { send: async () => { throw new ApiError("its agent isn't running", 409, 'agent_gone'); } } as unknown as HostApi;
  await assert.rejects(sendAgain(refuses, 'u1', 'hi', 'out-1', 3, 0), /agent isn't running/);
});

test("one message, one place: a bubble here, the host's word that it's on its way, or a row in the tray", () => {
  const at = 1_760_000_000;
  const sent = { id: 'out-1', uid: 'u', text: 'ship it', at: at * 1000, state: 'sent' as const };
  const listed = [{ id: 'q', text: 'ship  it', at }];
  assert.equal(isDelivering(sent, { id: 'other', text: 'ship it' }), true, 'a host that names it its own way');
  assert.deepEqual(misplaced([sent], listed), ['out-1'], 'the tray has it');
  assert.deepEqual(misplaced([sent], [{ id: 'q', text: 'ship it', at: at - 600 }]), [], 'an older one with the same words');
  assert.deepEqual(misplaced([{ ...sent, state: 'sending' }], listed), [], 'not answered for yet');
  // After a reload the page knows of it only from the host: once, and not when the conversation has it.
  const mine = () => misplaced(allOutgoing(), listed);
  adopt('u', { id: 'h1', text: 'ship it', at }, [{ at: at * 1000 + 900, text: 'ship it' }]);
  assert.deepEqual(mine(), [], 'in the conversation by now');
  adopt('u', { id: 'h1', text: 'ship it', at }, [{ at: (at - 600) * 1000, text: 'ship it' }]);
  adopt('u', { id: 'h1', text: 'ship it', at }, []);
  assert.deepEqual(mine(), ['h1'], 'the same words ten minutes ago are another message');
  assert.ok(allOutgoing().find((o) => o.id === 'h1')?.adopted, 'not one just sent from here: the view stays where you read');
});
