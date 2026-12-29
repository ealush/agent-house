// Codex at its usage limit offers a cheaper model in its message box's place, "Switch to …" chosen beforehand. A message typed
// there was dropped and its Enter changed the model (a phone's narrow window, your Send Now); at the reset ah's own "go on"
// waited behind it for ever (2026-12-29).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { codexHost, startCodexAh } from './codexHost.ts';
import { cleanup, http, until } from './helpers.ts';

/** An hour from now, as Codex says it. */
const later = () => {
  const d = new Date(Date.now() + 3_600_000);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
};
const NARROW = 45;

/** A Codex at its limit, its offer up in a narrow window. */
async function offered(t: TestContext, limit = `limit 1 ${later()}`, columns = NARROW) {
  const ah = await startCodexAh({ recovery: { auto: true, backoffSeconds: 1, jitterSeconds: 0, maxAttempts: 3 } });
  t.after(() => cleanup(ah));
  const host = codexHost(ah);
  const { uid, id } = (await http(ah, 'POST', '/api/windows', { body: { preset: 'codex', cwd: join(ah.dir, 'files') } })).json();
  await host.send(uid, 'hello');
  await until(async () => (await host.said(uid)).includes('hello'), 20_000, 'its first turn');
  await host.settled(uid);
  ah.tmux('resize-window', '-t', id, '-x', String(columns), '-y', '40');
  await host.send(uid, limit);
  await until(() => /enter select · esc back/.test(ah.tmux('capture-pane', '-p', '-t', id)), 20_000, 'the offer');
  // A pass or two, for what ah makes of it.
  await new Promise((r) => setTimeout(r, 4000));
  const at = (file: string) => join(ah.dir, 'codex', file);
  const keys = () => (existsSync(at('offer-keys')) ? readFileSync(at('offer-keys'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { ah, host, uid, keys, switched: () => existsSync(at('model-changed')) };
}

test('it’s a card with its three rows; what you write waits, and your answer keeps the model', { timeout: 120_000 }, async (t) => {
  const { ah, host, uid, keys, switched } = await offered(t);
  const w = await until(async () => { const w = await host.win(uid); return w.status === 'waiting' && w; }, 15_000, 'it asks');
  assert.equal(w.ask.text, 'Approaching rate limits\nSwitch to gpt-6-luna for lower credit usage?');
  assert.deepEqual(w.ask.options.map((o: any) => [o.key, o.label]), [['1', 'Switch to gpt-6-luna'], ['2', 'Keep current model'], ['3', 'Keep current model (never show again)']]);
  assert.equal(w.answerable, false, 'no Approve: that would be the switch');
  assert.equal((await host.send(uid, 'my words')).outcome, 'queued');
  assert.equal((await http(ah, 'POST', `/api/sessions/${uid}/choose`, { body: { key: '2', prompt: w.askId } })).status, 200);
  await until(async () => (await host.win(uid)).status !== 'waiting', 15_000, 'answered');
  assert.deepEqual([keys(), switched()], [['2'], false]);
});

test('Send Now closes it and goes into the box: the model stays, the words arrive', { timeout: 120_000 }, async (t) => {
  const { ah, host, uid, keys, switched } = await offered(t);
  const { queueId } = await host.send(uid, 'my words');
  const sent = await http(ah, 'POST', `/api/sessions/${uid}/queue/${queueId}/send-now`);
  assert.equal(sent.status, 200, sent.body);
  await until(async () => (await host.said(uid)).includes('my words'), 15_000, 'said');
  assert.deepEqual([keys(), switched()], [['\x1b'], false]);
});

/** ah's own word to go on, in what says that it's ah's. */
const goesOn = (s: string) => s.includes('Continue where you left off.');

test('ah carries on by itself after a limit: the offer is closed first, then it’s told to, once', { timeout: 120_000 }, async (t) => {
  // No time in its notice: tried again at once.
  const { host, uid, keys, switched } = await offered(t, 'limit 1');
  await until(async () => (await host.said(uid)).some(goesOn), 40_000, 'told to go on');
  assert.deepEqual([keys(), switched()], [['\x1b'], false]);
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal((await host.said(uid)).filter(goesOn).length, 1);
});

for (const columns of [NARROW, 100]) {
  test(`another menu with that foot, ${columns} columns wide: what you write waits, and Send Now closes it first`, { timeout: 120_000 }, async (t) => {
    const { ah, host, uid, keys, switched } = await offered(t, 'menu', columns);
    const { queueId, outcome } = await host.send(uid, 'my words');
    assert.deepEqual([outcome, keys()], ['queued', []]);
    const w = await host.win(uid);
    assert.deepEqual([w.status, w.ask?.options?.map((o: any) => o.key)], ['waiting', ['1', '2', '3']]);
    const sent = await http(ah, 'POST', `/api/sessions/${uid}/queue/${queueId}/send-now`);
    assert.equal(sent.status, 200, sent.body);
    await until(async () => (await host.said(uid)).includes('my words'), 15_000, 'said');
    assert.deepEqual([keys(), switched()], [['\x1b'], false]);
  });
}
