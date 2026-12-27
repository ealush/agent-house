// GET /api/sessions/:uid/sent/:id: what became of a message, by the id its sender gave it. Fake agents, disposable host.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { cleanup, http, until } from './helpers.ts';
import { launch, say, startBed, transcriptOf, windows } from './fake-agents.ts';

let ah: Awaited<ReturnType<typeof startBed>>;
before(async () => void (ah = await startBed({})));
after(() => cleanup(ah));

test('waiting, taken out, typed in, never arrived; the same words are another message', { timeout: 90_000 }, async () => {
  const { uid } = await launch(ah, 'claude', ah.project);
  await say(ah, uid, 'hello');
  const send = (text: string, id: string) => http(ah, 'POST', `/api/sessions/${uid}/send`, { body: { text, id } });
  const state = async (id: string) => {
    const r = await http(ah, 'GET', `/api/sessions/${uid}/sent/${id}`);
    assert.equal(r.status, 200, r.body);
    return r.json().state;
  };
  await send('SLOW 4000', 'out-1');
  await until(async () => (await windows(ah)).find((w) => w.uid === uid)?.status === 'busy', 15_000, 'working');
  await send('carry on', 'out-2');
  await send('carry on', 'out-3');
  assert.deepEqual([await state('out-2'), await state('out-3'), await state('out-4')], ['queued', 'queued', null]);
  const seen = new Set<string>();
  await http(ah, 'DELETE', `/api/sessions/${uid}/queue/out-3`);
  assert.equal(await state('out-3'), null);
  await until(async () => (seen.add(await state('out-2')), seen.has('delivered')), 40_000, 'in the conversation');
  assert.deepEqual([...seen], ['queued', 'delivering', 'delivered'], 'never in no place on its way');
  assert.ok((await transcriptOf(ah, uid))?.includes('carry on'));
  assert.deepEqual([await state('out-1'), await state('out-3')], ['delivered', null]);
  // Not "never arrived": a session ah doesn't know, it can't speak for.
  const nobody = await http(ah, 'GET', '/api/sessions/nobody/sent/out-1');
  assert.deepEqual([nobody.status, nobody.json().code], [404, 'session_not_found']);
});

test('relaunched, a message is the same asked about under either id, all its way', { timeout: 90_000 }, async () => {
  const { uid: old } = await launch(ah, 'claude', ah.project);
  await say(ah, old, 'hello');
  const again = await until(async () => {
    const r = await http(ah, 'POST', `/api/sessions/${old}/relaunch`, { body: {} });
    return r.status < 300 && r.json().uid;
  }, 20_000, 'idle, and started again');
  assert.notEqual(again, old);
  await until(async () => (await windows(ah)).find((w) => w.uid === again)?.status === 'idle', 20_000, 'up');
  const send = (text: string, id: string) => http(ah, 'POST', `/api/sessions/${again}/send`, { body: { text, id } });
  await send('SLOW 3000', 'out-5');
  await until(async () => (await windows(ah)).find((w) => w.uid === again)?.status === 'busy', 15_000, 'working');
  await send('carry on', 'out-6');
  const seen = new Set<string>();
  const state = async () => (await http(ah, 'GET', `/api/sessions/${old}/sent/out-6`)).json().state;
  await until(async () => (seen.add(await state()), seen.has('delivered')), 40_000, 'in the conversation');
  assert.deepEqual([...seen], ['queued', 'delivering', 'delivered'], 'never in no place on its way');
});
