// "Send a test" for a browser's alerts (POST /api/push/test). No push service is asked: these browsers'
// keys are none, so an alert to them ends as it's sealed, before anything leaves the machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, http, signIn, startAh } from './helpers.ts';

test('a test alert is for a signed-in browser, and only for the one it names', async () => {
  const ah = await startAh();
  try {
    const cookie = await signIn(ah);
    const post = (path: string, body: object, as: object = { cookie }) => http(ah, 'POST', `/api/push/${path}`, { ...as, body });
    const [mine, other] = ['mine', 'other'].map((n) => `https://push.example/${n}`);
    for (const endpoint of [mine, other]) assert.equal((await post('subscribe', { subscription: { endpoint, keys: { p256dh: 'p', auth: 'a' } }, events: { waiting: true, done: false }, label: 'Mac' })).status, 200);
    assert.deepEqual((await post('status', { endpoint: mine })).json(), { events: { waiting: true, done: false }, preview: 'full' }, 'nothing failed yet');
    // Not from the command line or a script: they have no screen for it to show on.
    const cli = await post('test', { endpoint: mine }, { token: ah.localToken() });
    assert.equal(cli.status, 403, cli.body);
    assert.equal((await post('status', { endpoint: mine })).json().failed, undefined, 'and none was tried');
    const r = await post('test', { endpoint: mine });
    assert.deepEqual([r.status, r.json().sent], [200, false], r.body);
    const { failed } = (await post('status', { endpoint: mine })).json();
    assert.ok(Math.abs(Date.now() - failed.at) < 60_000 && failed.status === null, JSON.stringify(failed));
    assert.equal((await post('status', { endpoint: other })).json().failed, undefined, 'the other browser was sent nothing');
    const none = await post('test', { endpoint: 'https://push.example/nobody' });
    assert.deepEqual([none.status, none.json().code], [404, 'push_off'], none.body);
    assert.equal((await post('test', {})).status, 400);
  } finally {
    await cleanup(ah);
  }
});
