import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Peers } from './peers.ts';

test("a machine that misses one hello is asked again in seconds, not left offline for half a minute", async () => {
  let asked = 0;
  const server = createServer((_req, res) => {
    asked++;
    if (asked === 1) return void req503(res);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ah: true }));
  });
  const req503 = (res: import('node:http').ServerResponse) => ((res.statusCode = 503), res.end());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const peers = new Peers([{ name: 'desk', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }], 1);
    peers.start();
    const end = Date.now() + 8000;
    while (!peers.get('desk') && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    assert.equal(peers.get('desk')?.online, true);
    assert.equal(asked, 2);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
