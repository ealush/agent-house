// "Queued", "moved", "removed": a device lets go of its own copy on that answer, so what it was told
// must be on the host's disk by then. The host is killed the moment it has answered, and started again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, http, startAh, until, type Ah } from './helpers.ts';

const fixture = fileURLToPath(new URL('./fixtures/holding-agent.js', import.meta.url));
const config = {
  auth: { mode: 'off' },
  idleAfter: 1,
  presets: [{ id: 'claude', name: 'Fixture', command: `exec ${process.execPath} ${fixture} --step=4000`, match: '^node$', feed: 'claude' }],
};
const view = async (ah: Ah, uid: string) => (await http(ah, 'GET', '/api/state')).json().windows.find((w: { uid: string }) => w.uid === uid);
const say = (ah: Ah, uid: string, text: string, id: string) => http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text, id } });
const queue = async (ah: Ah, uid: string): Promise<string[]> => (await http(ah, 'GET', `/api/sessions/${uid}/queue`)).json().map((q: { id: string }) => q.id);
const told = (ah: Ah, word: string) => {
  const root = join(ah.dir, 'claude', 'projects');
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl'))
    .flatMap((f) => readFileSync(join(root, f), 'utf8').split('\n')).filter((l) => l.includes('"type":"user"') && l.includes(word)).length;
};
/** Killed with no time to finish anything, then started again on the same files. */
const killed = async (ah: Ah): Promise<Ah> => {
  const died = once(ah.proc, 'exit');
  ah.proc.kill('SIGKILL');
  await died;
  return startAh(config, ah.dir);
};
async function agent(ah: Ah): Promise<string> {
  const made = await http(ah, 'POST', '/api/windows', { body: { preset: 'claude', cwd: `${ah.dir}/files` } });
  assert.equal(made.status, 201, made.body);
  const { uid } = made.json();
  await until(async () => { const w = await view(ah, uid); return w?.harnessId && ['idle', 'attention'].includes(w.status); }, 20_000, 'its conversation known, idle');
  return uid;
}

test('the host killed right after it answered has what it answered: queued, moved, removed, put back', { timeout: 120_000 }, async () => {
  let ah = await startAh(config);
  try {
    const uid = await agent(ah);
    assert.equal((await say(ah, uid, 'work for hours', 'w0')).json().outcome, 'delivered');
    await until(async () => (await view(ah, uid))?.status === 'busy', 10_000, 'busy');

    assert.equal((await say(ah, uid, 'the first', 'q1')).json().outcome, 'queued');
    ah = await killed(ah);
    assert.deepEqual(await queue(ah, uid), ['q1'], 'queued');

    // Three at once, each told so.
    const all = await Promise.all(['q2', 'q3', 'q4'].map((id) => say(ah, uid, `the ${id}`, id)));
    assert.deepEqual(all.map((r) => r.json().outcome), ['queued', 'queued', 'queued']);
    ah = await killed(ah);
    const order = await queue(ah, uid);
    assert.deepEqual([...order].sort(), ['q1', 'q2', 'q3', 'q4'], 'a burst');

    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/queue/${order[3]}/move`, { body: { to: 0 } })).status, 200);
    ah = await killed(ah);
    const moved = [order[3], ...order.slice(0, 3)];
    assert.deepEqual(await queue(ah, uid), moved, 'moved');

    assert.equal((await http(ah, 'DELETE', `/api/sessions/${uid}/queue/${moved[1]}`)).json().removed, 1);
    ah = await killed(ah);
    assert.deepEqual(await queue(ah, uid), moved.filter((_, i) => i !== 1), 'removed: it never goes in after all');

    assert.equal((await http(ah, 'DELETE', `/api/sessions/${uid}/queue/${moved[2]}`)).json().removed, 1);
    assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/queue/${moved[2]}/restore`)).status, 200);
    ah = await killed(ah);
    assert.deepEqual(await queue(ah, uid), moved.filter((_, i) => i !== 1), 'put back');
  } finally {
    await cleanup(ah);
  }
});

test('the host killed right after it said a message is in knows it when its device asks again', { timeout: 60_000 }, async () => {
  let ah = await startAh(config);
  try {
    const uid = await agent(ah);
    assert.equal((await say(ah, uid, 'work on the harbor', 'h1')).json().outcome, 'delivered');
    ah = await killed(ah);
    assert.equal((await say(ah, uid, 'work on the harbor', 'h1')).json().outcome, 'delivered');
    await until(() => told(ah, 'on the harbor') > 0, 10_000, 'in the conversation');
    assert.deepEqual(await queue(ah, uid), []);
    assert.equal(told(ah, 'on the harbor'), 1);
  } finally {
    await cleanup(ah);
  }
});

test("a message taken out is out of the agent's box too, when the disk refuses to say so", async () => {
  const { Core } = await import('../server/core.ts');
  const did: string[] = [];
  const core = {
    queues: { unsent: () => [{ id: 'a', text: 'left in the box' }], clear: () => [] },
    registry: { get: () => ({ id: 'u1' }), isLocal: () => true, written: async () => { throw new Error('disk full'); } },
    state: { windows: [{ uid: 'u1', id: '@1', agent: 'claude', status: 'idle' }] },
    withInput: (_uid: string, fn: () => Promise<void>) => fn(),
    inputBox: async () => 'left in the box',
    emptyOf: async (_w: unknown, text: string) => void did.push(text),
  };
  await assert.rejects(Core.prototype.clearQueue.call(core as never, 'u1', 'a'), /couldn't be saved/);
  assert.deepEqual(did, ['left in the box']);
});
