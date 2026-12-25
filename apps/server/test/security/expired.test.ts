// A sign-in that runs out by itself ends what it has open then, though its page asks for nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import WebSocket from 'ws';
import { cleanup, http, signIn, startAh, until } from '../helpers.ts';

const SECONDS = 4;
for (const [what, auth] of [
  ['left unused', { mode: 'passkey', idleHours: SECONDS / 3600 }],
  ['past its last day', { mode: 'passkey', maxDays: SECONDS / 86400 }],
] as const) {
  test(`a sign-in ${what}: its streams and terminals end with it`, { timeout: 60_000 }, async () => {
    const ah = await startAh({ auth });
    try {
      const made = await http(ah, 'POST', '/api/windows', { token: ah.localToken(), body: { preset: 'shell', cwd: `${ah.dir}/files`, label: 'left open' } });
      assert.equal(made.status, 201, made.body);
      const cookie = await signIn(ah);
      const since = Date.now();
      const headers = { host: `localhost:${ah.port}`, cookie };
      let said = '';
      let over = 0;
      get({ host: '127.0.0.1', port: ah.port, path: '/api/events', headers, agent: false }, (res) => {
        res.on('data', (d) => (said += d)).on('error', () => {}).on('close', () => (over = Date.now()));
      }).on('error', () => {});
      const ws = new WebSocket(`ws://127.0.0.1:${ah.port}/ws/${encodeURIComponent(made.json().id)}?cols=80&rows=24`, { headers, origin: `http://localhost:${ah.port}` });
      let code = 0;
      ws.on('close', (c) => (code = c)).on('error', () => {});
      await until(() => said && ws.readyState === ws.OPEN, 3000, 'both open');
      await until(() => over && code, (SECONDS + 3) * 1000, 'both over');
      assert.equal(code, 4401);
      assert.ok(over - since > (SECONDS - 1) * 1000, 'and not before');
    } finally {
      await cleanup(ah);
    }
  });
}
