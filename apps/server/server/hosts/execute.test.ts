import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { operations, type ExecuteDeps } from './execute.ts';

const frame = (op: number, text: string) => Buffer.concat([Buffer.from([0x80 | op, text.length]), Buffer.from(text)]);

test('what a hub says in the same breath as it opens a stream is heard', async () => {
  const hub = createServer();
  let opened: { destroy: () => void } | undefined;
  hub.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    const head = `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`;
    // One packet: the opening, the file's only bytes, and its end.
    socket.write(Buffer.concat([Buffer.from(head), frame(2, 'the whole file'), frame(1, 'end')]));
    socket.on('error', () => {});
    opened = socket;
  });
  await new Promise<void>((r) => hub.listen(0, '127.0.0.1', r));
  try {
    const got = new Promise<string>((resolve, reject) => {
      const stage = async (_id: string, _f: unknown, body: AsyncIterable<Buffer>) => {
        let text = '';
        for await (const c of body) text += c;
        resolve(text);
      };
      const ops = operations({ roots: [], move: { stage } as unknown as ExecuteDeps['move'], open: () => new WebSocket(`ws://127.0.0.1:${(hub.address() as AddressInfo).port}`) } as unknown as ExecuteDeps);
      ops.open({ kind: 'move', stream: 's', dir: 'in', id: 'm', file: 'f', sha256: 'x' }).catch(reject);
      setTimeout(() => reject(new Error('it never ended')), 3000).unref();
    });
    assert.equal(await got, 'the whole file');
  } finally {
    opened?.destroy();
    hub.close();
  }
});

test('the latest of a long conversation is what fits in one answer', async () => {
  const entry = (i: number) => ({ role: 'assistant', at: i, text: `${i} `.padEnd(100_000, 'x') });
  const ops = operations({ roots: [], registry: { get: (id: string) => (id === 'a1' ? { id } : undefined), isLocal: () => true }, transcript: async () => ({ prompts: [{ at: 1, text: 'go' }], entries: Array.from({ length: 20 }, (_, i) => entry(i)) }) } as unknown as ExecuteDeps);
  const { body } = (await ops.transcript({ uid: 'a1' })) as { body: { prompts: unknown[]; entries: { at: number }[] } };
  assert.equal(body.prompts.length, 1);
  assert.deepEqual(body.entries.map((e) => e.at), [15, 16, 17, 18, 19]);
});
