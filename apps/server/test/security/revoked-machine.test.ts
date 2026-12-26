// A machine removed from the House: its credential opens nothing more (test/hosts.test.ts), and what
// was open on it from here ends at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { http, until, type Ah } from '../helpers.ts';
import { startHouse, terminal } from '../hosts-bed.ts';

function stream(ah: Ah, path: string) {
  const at = { said: '', over: false, close: () => req.destroy() };
  const req = get({ host: '127.0.0.1', port: ah.port, path, headers: { host: `localhost:${ah.port}` }, agent: false }, (res) => {
    res.on('data', (d) => (at.said += d)).on('error', () => {}).on('close', () => (at.over = true));
  }).on('error', () => (at.over = true));
  return at;
}

test('a machine removed from the House: what was open on it from here ends, and what’s here goes on', { timeout: 90_000 }, async () => {
  const { hub, farId, farProject, close } = await startHouse();
  try {
    const made = await http(hub, 'POST', '/api/windows', { body: { preset: 'shell', cwd: farProject, label: 'there', placement: { hostId: farId }, requestId: 'removed-there-1' } });
    assert.equal(made.status, 201, made.body);
    const there = made.json();
    const screen = terminal(hub, there.id);
    const talk = stream(hub, `/api/sessions/${there.uid}/feed/stream`);
    const here = stream(hub, '/api/events');
    await until(() => screen.out() && talk.said && here.said, 10_000, 'all three open');
    assert.equal((await http(hub, 'DELETE', `/api/hosts/${farId}`)).status, 200);
    try {
      await until(() => screen.closed() !== null, 2000, 'its terminal over');
      await until(() => talk.over, 2000, 'its conversation over');
      assert.equal(here.over, false);
    } finally {
      for (const s of [talk, here]) s.close();
    }
  } finally {
    await close();
  }
});
