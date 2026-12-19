// A connection left idle between two requests is still there for the second: the app's pause of a few
// seconds used to end just as ah closed it, and what you tapped failed ("Connection reset by peer").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { cleanup, sleep, startAh } from './helpers.ts';

test('an idle connection outlives the pauses between requests', { timeout: 30_000 }, async () => {
  const ah = await startAh({ auth: { mode: 'off' } });
  try {
    const socket = connect(ah.port, '127.0.0.1');
    let said = '';
    let closed = false;
    socket.on('data', (d) => (said += d));
    socket.on('close', () => (closed = true));
    socket.on('error', () => (closed = true));
    const ask = async () => {
      said = '';
      socket.write(`GET /api/auth/status HTTP/1.1\r\nHost: localhost:${ah.port}\r\n\r\n`);
      for (let i = 0; i < 100 && !said && !closed; i++) await sleep(50);
      return said.split('\r\n')[0];
    };
    const first = await ask();
    assert.match(first, /^HTTP\/1\.1 \d/);
    assert.ok(Number(said.match(/keep-alive: timeout=(\d+)/i)?.[1]) > 118, 'longer than any caller keeps one');
    await sleep(7000);
    assert.equal(closed, false, 'still open after a pause');
    assert.equal(await ask(), first, 'and answers on it');
    socket.destroy();
  } finally {
    await cleanup(ah);
  }
});
